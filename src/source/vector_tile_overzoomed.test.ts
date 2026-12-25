import {describe, expect, test} from 'vitest';
import {encodeTile} from '@maplibre/mlt';
import {sliceVectorTileLayer} from './vector_tile_overzoomed.ts';
import {MLTVectorTile} from './vector_tile_mlt.ts';
import {CanonicalTileID} from '../tile/tile_id.ts';

describe('sliceVectorTileLayer', () => {
    test('copies the properties out of an MLT tile, so that a slice does not keep the tile in memory', () => {
        const tile = encodeTile([{
            name: 'rivers',
            features: [{geometry: {type: 'Point', coordinates: [10, 10]}, properties: {name: 'Alster', rank: 3}}]
        }]);
        const rivers = new MLTVectorTile(tile.buffer as ArrayBuffer).layers.rivers;

        const slice = sliceVectorTileLayer(rivers, new CanonicalTileID(0, 0, 0), new CanonicalTileID(1, 0, 0));

        expect(structuredClone(slice.feature(0).properties)).toEqual({name: 'Alster', rank: 3});
    });
});
