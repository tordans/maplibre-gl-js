import Point from '@mapbox/point-geometry';
import {type FeatureTable, decodeTile, GEOMETRY_TYPE} from '@maplibre/mlt';

import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '../data/vector_tile_like.ts';

/** Returns a property value with its 64-bit integers, nested ones included, as numbers, which expressions work with. */
function toNumbers(value: unknown): unknown {
    if (typeof value === 'bigint') return Number(value);
    if (Array.isArray(value)) return value.map(toNumbers);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toNumbers(entry)]));
}

/** A property column, and the slot in which a feature keeps the value it read from it. */
type PropertyColumn = {
    vector: ReturnType<FeatureTable['getPropertyVector']>;
    slot: number;
};

/**
 * The prototype of objects that hold the properties of a feature. It is empty, so that a feature seems to have no
 * property called `constructor` or `toString`. Engines build and read such objects faster than ones without a prototype.
 */
const PROPERTIES_PROTOTYPE = Object.freeze(Object.create(null));

/** The property columns of a layer, each looked up in the tile when a feature is first asked for its property. */
class PropertyColumns {
    /**
     * Whether all properties of a feature were asked for, as a style with a `properties` expression or a copy for a
     * query result does.
     */
    listed: boolean = false;
    private readonly featureTable: FeatureTable;
    private readonly columns: Map<string, PropertyColumn> = new Map();

    constructor(featureTable: FeatureTable) {
        this.featureTable = featureTable;
    }

    /** Returns the column called `name`, without a vector if the layer has none. */
    get(name: string): PropertyColumn {
        let column = this.columns.get(name);
        if (!column) {
            column = {vector: this.featureTable.getPropertyVector(name), slot: this.columns.size};
            this.columns.set(name, column);
        }
        return column;
    }

    /** Returns all properties the feature at `index` has a value for. */
    readAll(index: number): Record<string, any> {
        const properties = Object.create(PROPERTIES_PROTOTYPE);
        for (const vector of this.featureTable.propertyVectors) {
            const value = vector.getValue(index);
            if (value !== null) properties[vector.name] = toNumbers(value);
        }
        return properties;
    }
}

/**
 * Presents one row of the property columns as the properties of a feature, read-only. A column is read when its property
 * is asked for, so a column nobody asks for costs nothing. A property the feature has no value for is absent.
 */
class PropertiesHandler implements ProxyHandler<Record<string, any>> {
    private columns: PropertyColumns | undefined;
    private readonly index: number;
    /** All properties, once they were listed. The columns are let go then, so that a kept feature does not keep its tile. */
    private all: Record<string, any> | undefined;
    /**
     * The values read so far by the slot of their column, `null` for a column without a value. An array takes less time
     * to fill than an object keyed by name, which counts when a style reads most columns.
     */
    private readonly values: unknown[] = [];

    constructor(columns: PropertyColumns, index: number) {
        this.columns = columns;
        this.index = index;
    }

    get(_target: Record<string, any>, name: string): any {
        if (this.all) return this.all[name];
        const {vector, slot} = this.columns.get(name);
        if (this.values[slot] === undefined) this.values[slot] = toNumbers(vector?.getValue(this.index) ?? null);
        return this.values[slot] ?? undefined;
    }

    has(target: Record<string, any>, name: string): boolean {
        return this.get(target, name) !== undefined;
    }

    getOwnPropertyDescriptor(target: Record<string, any>, name: string): PropertyDescriptor | undefined {
        const value = this.get(target, name);
        return value === undefined ? undefined : {value, writable: false, enumerable: true, configurable: true};
    }

    ownKeys(): Array<string | symbol> {
        if (!this.all) {
            this.columns.listed = true;
            this.all = this.columns.readAll(this.index);
            this.columns = undefined;
        }
        return Reflect.ownKeys(this.all);
    }
}

class MLTVectorTileFeature implements VectorTileFeatureLike {
    /** The columns until the properties are asked for. A feature whose properties were listed does not keep its tile. */
    #columns: PropertyColumns | undefined;
    readonly #index: number;
    #properties: Record<string, any>;
    _coordinates: Point[][];
    type: VectorTileFeatureLike['type'];
    extent: VectorTileFeatureLike['extent'];
    id: VectorTileFeatureLike['id'];

    constructor(featureTable: FeatureTable, columns: PropertyColumns, index: number) {
        this.#columns = columns;
        this.#index = index;
        this._coordinates = featureTable.geometryVector.getGeometry(index);
        switch (featureTable.geometryVector.geometryType(index)) {
            case GEOMETRY_TYPE.POINT:
            case GEOMETRY_TYPE.MULTIPOINT:
                this.type = 1;
                break;
            case GEOMETRY_TYPE.LINESTRING:
            case GEOMETRY_TYPE.MULTILINESTRING:
                this.type = 2;
                break;
            case GEOMETRY_TYPE.POLYGON:
            case GEOMETRY_TYPE.MULTIPOLYGON:
                this.type = 3;
                break;
            default:
                this.type = 0;
        };
        this.extent = featureTable.extent;
        const id = featureTable.idVector?.getValue(index) ?? undefined;
        this.id = id === undefined ? undefined : Number(id);
    }

    /**
     * The properties, decoded one by one as they are read. Once all properties of a feature of the layer were asked for,
     * they are likely to be asked for of the others too, which a plain object answers faster.
     */
    get properties(): Record<string, any> {
        if (!this.#columns) return this.#properties;

        if (this.#columns.listed) {
            this.#properties = this.#columns.readAll(this.#index);
        } else {
            this.#properties = new Proxy({}, new PropertiesHandler(this.#columns, this.#index));
        }
        this.#columns = undefined;
        return this.#properties;
    }

    loadGeometry(): Point[][] {
        const points: Point[][] = [];
        for (const ring of this._coordinates) {
            const pointRing: Point[] = [];
            for (const coord of ring) {
                pointRing.push(new Point(coord.x, coord.y));
            }
            points.push(pointRing);
        }
        return points;
    }
}

class MLTVectorTileLayer implements VectorTileLayerLike {
    featureTable: FeatureTable;
    name: string;
    length: number;
    version: number;
    extent: number;
    private readonly columns: PropertyColumns;

    constructor(featureTable: FeatureTable) {
        this.featureTable = featureTable;
        this.columns = new PropertyColumns(featureTable);
        this.name = featureTable.name;
        this.extent = featureTable.extent;
        this.version = 2;
        this.length = featureTable.numFeatures;
    }

    /** Returns the feature at index `i`, whose properties are decoded one by one as they are read. */
    feature(i: number): VectorTileFeatureLike {
        return new MLTVectorTileFeature(this.featureTable, this.columns, i);
    }
}

export class MLTVectorTile implements VectorTileLike {
    layers: Record<string, VectorTileLayerLike> = {};

    constructor(buffer: ArrayBuffer) {
        const features = decodeTile(new Uint8Array(buffer), undefined, true, true);
        this.layers = features.reduce((acc, f) => ({...acc, [f.name]: new MLTVectorTileLayer(f)}), {});
    }
}
