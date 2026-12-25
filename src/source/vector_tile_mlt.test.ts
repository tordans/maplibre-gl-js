import {afterEach, describe, expect, test, vi} from 'vitest';
import {encodeTile, encodeVectorTile} from '@maplibre/mlt';
import {toVectorTile} from '@maplibre/geojson-vt';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {MLTVectorTile} from './vector_tile_mlt.ts';

import type {EncodeOptions, FeatureInput} from '@maplibre/mlt';
import type {VectorTileLayerLike} from '../data/vector_tile_like.ts';

function featuresOf(layer: VectorTileLayerLike) {
    return Array.from({length: layer.length}, (_, i) => {
        const {type, id, properties} = layer.feature(i);
        return {type, id, properties, geometry: layer.feature(i).loadGeometry()};
    });
}

/** Decodes a tile of one layer whose features are points with the given properties. */
function createPointLayer(properties: Array<FeatureInput['properties']>, options?: EncodeOptions): VectorTileLayerLike {
    const features = properties.map((properties): FeatureInput => ({geometry: {type: 'Point', coordinates: [0, 0]}, properties}));
    const buffer = encodeTile([{name: 'points', features}], options);
    return new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.points;
}

describe('MLTVectorTile', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('reads the type, id, properties and geometry of every feature as a decoded vector tile does', () => {
        const tile = toVectorTile({shapes: {features: [
            {type: 1, id: 1, geometry: [[10, 20]], tags: {name: 'point', rank: 3}},
            {type: 2, id: 2, geometry: [[[0, 0], [100, 100]]], tags: {name: 'line'}},
            {type: 2, id: 3, geometry: [[[0, 0], [100, 100]], [[200, 200], [300, 300]]], tags: {name: 'lines'}},
            {type: 3, id: 4, geometry: [
                [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
                [[200, 200], [200, 800], [800, 800], [800, 200], [200, 200]],
                [[2000, 2000], [3000, 2000], [3000, 3000], [2000, 2000]]
            ], tags: {name: 'polygons'}}
        ]}});

        const decoded = new MLTVectorTile(encodeVectorTile(tile).buffer as ArrayBuffer);

        expect(featuresOf(decoded.layers.shapes)).toEqual(featuresOf(tile.layers.shapes));
    });

    test('returns int64 and uint64 properties as numbers, which numeric filters accept', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{
                geometry: {type: 'LineString', coordinates: [[0, 0], [10, 10]]},
                properties: {z_index: -1, lanes: 3, name: 'Market St'}
            }]
        }], {propertyTypes: {z_index: 'int64', lanes: 'uint64'}});

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);
        const filter = featureFilter(['<=', ['get', 'z_index'], -1], 'layers[0].filter');

        expect(feature.properties).toEqual({z_index: -1, lanes: 3, name: 'Market St'});
        expect(filter.filter({zoom: 14}, feature)).toBe(true);
    });

    test('gives a feature encoded without an id no id', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}]
        }]);

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);

        expect(feature.id).toBeUndefined();
    });

    test('decodes a property when it is read, once, and leaves the others encoded', () => {
        const {properties} = createPointLayer([{name: 'Alster in Hamburg', class: 'navigable river', wikipedia: 'de:Alster (Elbe)'}]).feature(0);
        const decode = vi.spyOn(TextDecoder.prototype, 'decode');

        expect(properties.class).toBe('navigable river');
        expect(properties.class).toBe('navigable river');

        expect(decode.mock.results.map(({value}) => value)).toEqual(['navigable river']);
    });

    test('has no property where the feature has no value', () => {
        const {properties} = createPointLayer([{name: 'Alster', rank: null}, {name: null, rank: 0}]).feature(0);

        expect(properties.rank).toBeUndefined();
        expect('rank' in properties).toBe(false);
        expect(Object.hasOwn(properties, 'rank')).toBe(false);
        expect('name' in properties).toBe(true);
        expect(Object.hasOwn(properties, 'name')).toBe(true);
    });

    test('has no property that the layer has no column for, not even one every object has', () => {
        const {properties} = createPointLayer([{name: 'Alster'}]).feature(0);

        expect(properties.constructor).toBeUndefined();
        expect('constructor' in properties).toBe(false);
        expect('__proto__' in properties).toBe(false);
    });

    test('reads a property named like one every object has', () => {
        const {properties} = createPointLayer([JSON.parse('{"__proto__": "a", "constructor": "b"}')]).feature(0);

        expect(properties['__proto__']).toBe('a');
        expect(properties.constructor).toBe('b');
        expect(Object.keys(properties)).toEqual(['__proto__', 'constructor']);
    });

    test('lists the properties in the order of the columns, whichever was read first', () => {
        const {properties} = createPointLayer([{name: 'Alster', class: null, rank: 3}, {name: null, class: 'river', rank: null}]).feature(0);

        expect(properties.rank).toBe(3);

        expect(Object.keys(properties)).toEqual(['name', 'rank']);
        expect(JSON.stringify(properties)).toBe('{"name":"Alster","rank":3}');
        expect({...properties}).toEqual({name: 'Alster', rank: 3});
    });

    test('reads no column of the tile for a feature whose properties were listed', () => {
        const feature = createPointLayer([{name: 'Alster in Hamburg', class: 'navigable river', rank: null}]).feature(0);
        const {properties} = feature;
        expect(Object.keys(properties)).toEqual(['name', 'class']);
        const decode = vi.spyOn(TextDecoder.prototype, 'decode');

        expect(properties.name).toBe('Alster in Hamburg');
        expect(feature.properties.class).toBe('navigable river');
        expect({...feature.properties}).toEqual({name: 'Alster in Hamburg', class: 'navigable river'});
        expect(properties.rank).toBeUndefined();
        expect(properties.missing).toBeUndefined();
        expect(properties.constructor).toBeUndefined();
        expect('constructor' in properties).toBe(false);

        expect(decode).not.toHaveBeenCalled();
    });

    test('gives the features read after a listing the same properties as the ones before', () => {
        const layer = createPointLayer([{name: 'Alster', rank: 3}, {name: null, rank: 0}]);
        const before = layer.feature(1);
        expect(before.properties.rank).toBe(0);

        expect(Object.keys(layer.feature(0).properties)).toEqual(['name', 'rank']);

        for (const {properties} of [before, layer.feature(1)]) {
            expect({...properties}).toEqual({rank: 0});
            expect('name' in properties).toBe(false);
            expect('constructor' in properties).toBe(false);
        }
    });

    test('returns 64-bit integers nested in maps and lists as numbers', () => {
        const nested = {depth: {min: 1, all: [1, 2]}, open: true};

        const {properties} = createPointLayer([{nested}]).feature(0);

        expect(properties.nested).toEqual(nested);
    });

    test('takes the last of several columns of the same name, which a malformed tile can have', () => {
        const tile = encodeTile([{name: 'points', features: [{geometry: {type: 'Point', coordinates: [0, 0]}, properties: {n1: 'a', n2: 'b'}}]}]);
        tile[new TextDecoder('latin1').decode(tile).indexOf('n2') + 1] = '1'.charCodeAt(0);

        const {properties} = new MLTVectorTile(tile.buffer as ArrayBuffer).layers.points.feature(0);

        expect(properties.n1).toBe('b');
        expect({...properties}).toEqual({n1: 'b'});
    });

    test('evaluates expressions that name their property dynamically or read all of them', () => {
        const layer = createPointLayer([{key: 'name', name: 'Alster'}]);
        const dynamic = featureFilter(['==', ['get', ['get', 'key']], 'Alster'], 'layers[0].filter');
        const all = featureFilter(['==', ['to-string', ['properties']], '{"key":"name","name":"Alster"}'], 'layers[0].filter');

        expect(dynamic.filter({zoom: 14}, layer.feature(0))).toBe(true);
        expect(all.filter({zoom: 14}, layer.feature(0))).toBe(true);
    });
});
