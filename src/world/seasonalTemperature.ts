/**
 * Seasonal temperatures for chunk vertices (M2-08): the snow line, sea ice and vegetation tint
 * read the 4 season-centre temperatures (M2-06 climate) at every vertex, at the vertex's own
 * altitude. Pure, typed arrays only, no three.js, no DOM.
 *
 * Wire format (planet worker -> main thread -> chunk workers, sent once per planet): the
 * temperatures reduced to sea level, `T_s + lapseRate * climateAltitudeKm(elevation)` per cell,
 * quantized to {@link SEASON_TEMPERATURE_STEP_C} in an `Int8Array` of `4 * cellCount` values,
 * season-planar (Spring cells, then Summer, Autumn, Winter): 384 KiB at n = 128, a quarter of the
 * 4 Float32 fields, which keeps the main thread's per-worker copy at planet arrival small. At a
 * vertex: bilinear `sampleField` of each decoded season minus the lapse rate at the vertex's
 * elevation, so peaks are colder than their cell and get snow first. See docs/ARCHITECTURE.md,
 * "Day/night and seasons".
 */

import type { TemperatureFn } from './faceMesh';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from './planet/climate/params';
import { climateAltitudeKm } from './planet/climate/temperature';
import type { PlanetGrid } from './planetGrid';
import type { Terrain } from './terrain';

/** Quantization step (C) of the sea-level temperatures: Int8 covers -64 .. +63.5 C. */
export const SEASON_TEMPERATURE_STEP_C = 0.5;

/** The four seasonal fields as decoded Float32 arrays (Spring, Summer, Autumn, Winter). */
export type SeasonFields = readonly [Float32Array, Float32Array, Float32Array, Float32Array];

/**
 * Encodes the 4 seasonal temperature fields (C, per cell) at sea level: adds the lapse rate times
 * the cell's climate altitude, quantizes to {@link SEASON_TEMPERATURE_STEP_C} (rounded, clamped).
 */
export function encodeSeaLevelTemperatures(
  elevation: Float32Array,
  seasons: readonly Float32Array[],
  params: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): Int8Array {
  const n = elevation.length;
  if (seasons.length !== 4 || seasons.some((s) => s.length !== n)) {
    throw new RangeError('encodeSeaLevelTemperatures needs 4 fields of the elevation length');
  }
  const out = new Int8Array(4 * n);
  const k = 1 / SEASON_TEMPERATURE_STEP_C;
  for (let c = 0; c < n; c++) {
    const up = params.lapseRate * climateAltitudeKm(elevation[c] as number, params);
    for (let s = 0; s < 4; s++) {
      const q = Math.round((((seasons[s] as Float32Array)[c] as number) + up) * k);
      out[s * n + c] = q > 127 ? 127 : q < -128 ? -128 : q === q ? q : 0;
    }
  }
  return out;
}

const decoded = new WeakMap<Int8Array, SeasonFields>();

/** The 4 sea-level temperature fields (C) of an encoded array (memoized per array). */
export function decodeSeaLevelTemperatures(encoded: Int8Array): SeasonFields {
  const hit = decoded.get(encoded);
  if (hit) return hit;
  const n = encoded.length / 4;
  if (!Number.isInteger(n)) throw new RangeError('encoded temperatures must hold 4 seasons');
  const fields = [0, 1, 2, 3].map((s) => {
    const f = new Float32Array(n);
    for (let c = 0; c < n; c++) f[c] = (encoded[s * n + c] as number) * SEASON_TEMPERATURE_STEP_C;
    return f;
  }) as unknown as SeasonFields;
  decoded.set(encoded, fields);
  return fields;
}

/**
 * Per-vertex seasonal temperatures (C) at the terrain's own elevation (a `TemperatureFn`):
 * sampled sea-level temperature minus the lapse rate at `terrain.elevationAt(dir)` (0 at and below
 * sea level: the ocean surface). Throws if `encoded` does not match the grid.
 */
export function createTemperatureFn(
  grid: PlanetGrid,
  encoded: Int8Array,
  terrain: Terrain,
  params: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): TemperatureFn {
  if (encoded.length !== 4 * grid.cellCount) {
    throw new RangeError('encoded temperatures do not match the grid');
  }
  const [spring, summer, autumn, winter] = decodeSeaLevelTemperatures(encoded);
  const lapse = params.lapseRate;
  return (x, y, z, out, offset) => {
    const down = lapse * climateAltitudeKm(terrain.elevationAt(x, y, z), params);
    out[offset] = grid.sampleField(spring, x, y, z) - down;
    out[offset + 1] = grid.sampleField(summer, x, y, z) - down;
    out[offset + 2] = grid.sampleField(autumn, x, y, z) - down;
    out[offset + 3] = grid.sampleField(winter, x, y, z) - down;
  };
}
