import { beforeAll, describe, expect, it } from 'vitest';
import { type PlanetData } from '../../src/world/planet';
import { DEFAULT_CLIMATE_PARAMS } from '../../src/world/planet/climate/params';
import { climateAltitudeKm } from '../../src/world/planet/climate/temperature';
import { PlanetGrid } from '../../src/world/planetGrid';
import { planetDetailDataFor } from '../../src/world/planetTerrain';
import {
  SEASON_TEMPERATURE_STEP_C,
  createTemperatureFn,
  decodeSeaLevelTemperatures,
  encodeSeaLevelTemperatures,
} from '../../src/world/seasonalTemperature';
import { createTerrain, type Terrain } from '../../src/world/terrain';
import { sharedPlanet } from '../support/sharedPlanet';

let data: PlanetData;
let grid: PlanetGrid;
const seasons = (): Float32Array[] => [
  data.fields.temperatureSpring,
  data.fields.temperatureSummer,
  data.fields.temperatureAutumn,
  data.fields.temperatureWinter,
];

beforeAll(() => {
  data = sharedPlanet('deity', 32);
  grid = PlanetGrid.fromBuffers(data.grid);
});

describe('seasonal vertex temperatures (M2-08)', () => {
  it('encodes sea-level temperatures to half a degree, season-planar, 1 byte per value', () => {
    const q = encodeSeaLevelTemperatures(data.fields.elevation, seasons());
    expect(q).toBeInstanceOf(Int8Array);
    expect(q.length).toBe(4 * data.cellCount);
    const dec = decodeSeaLevelTemperatures(q);
    expect(decodeSeaLevelTemperatures(q)).toBe(dec); // memoized
    const lapse = DEFAULT_CLIMATE_PARAMS.lapseRate;
    for (let c = 0; c < data.cellCount; c += 7) {
      const up =
        lapse * climateAltitudeKm(data.fields.elevation[c] as number, DEFAULT_CLIMATE_PARAMS);
      seasons().forEach((t, s) => {
        const expected = (t[c] as number) + up;
        expect(Math.abs(((dec[s] as Float32Array)[c] as number) - expected)).toBeLessThanOrEqual(
          SEASON_TEMPERATURE_STEP_C / 2 + 1e-6,
        );
      });
    }
    // Clamped to the Int8 range; mismatched input is rejected.
    const hot = encodeSeaLevelTemperatures(
      new Float32Array(1),
      [0, 0, 0, 0].map(() => new Float32Array([500])),
    );
    expect(Array.from(hot)).toEqual([127, 127, 127, 127]);
    expect(() => encodeSeaLevelTemperatures(new Float32Array(2), [new Float32Array(2)])).toThrow(
      RangeError,
    );
  });

  it('gives each vertex the cell temperature shifted by the lapse rate to its own altitude', () => {
    const terrain: Terrain = createTerrain('deity');
    const q = encodeSeaLevelTemperatures(data.fields.elevation, seasons());
    const fn = createTemperatureFn(grid, q, terrain);
    const out = new Float32Array(4);
    const lapse = DEFAULT_CLIMATE_PARAMS.lapseRate;
    let high = 0;
    for (let c = 0; c < grid.cellCount; c += 5) {
      const x = grid.centers[3 * c] as number;
      const y = grid.centers[3 * c + 1] as number;
      const z = grid.centers[3 * c + 2] as number;
      fn(x, y, z, out, 0);
      const e = terrain.elevationAt(x, y, z);
      const cellE = data.fields.elevation[c] as number;
      const shift =
        lapse *
        (climateAltitudeKm(cellE, DEFAULT_CLIMATE_PARAMS) -
          climateAltitudeKm(e, DEFAULT_CLIMATE_PARAMS));
      seasons().forEach((t, s) => {
        expect(Math.abs((out[s] as number) - ((t[c] as number) + shift))).toBeLessThanOrEqual(
          SEASON_TEMPERATURE_STEP_C / 2 + 1e-4,
        );
      });
      if (e > cellE + 0.05) high++;
    }
    expect(high).toBeGreaterThan(10); // some points are well above their cell: colder there
    expect(() => createTemperatureFn(grid, new Int8Array(4), terrain)).toThrow(RangeError);
  });

  it('is what the planet worker derives with the detail', () => {
    const detail = planetDetailDataFor(data);
    expect(detail?.seasonTemperature).toEqual(
      encodeSeaLevelTemperatures(data.fields.elevation, seasons()),
    );
  });
});
