/**
 * Climate inputs of the weather model (M2-10): the M2-06 climate fields of the planet grid
 * (n = 128) resampled to the weather grid (n = 32) by area-weighted averaging of the nested
 * cells, plus what the river response needs on the planet grid. Pure, typed arrays only.
 * See docs/ARCHITECTURE.md, "Weather".
 */

import { DEFAULT_CLIMATE_PARAMS } from '../../world/planet/climate/params';
import { climateAltitudeKm } from '../../world/planet/climate/temperature';
import { CLIMATE_DAYS_PER_YEAR } from './params';

/** The planet-grid fields the weather reads (copies of `PlanetData.fields` entries). */
export interface WeatherPlanetInputs {
  /** Planet grid cells per face side. */
  readonly gridN: number;
  /** Planet-grid cell areas (steradians), `PlanetGrid.areas`. */
  readonly areas: Float64Array;
  readonly elevation: Float32Array;
  /** Seasonal temperatures (C) in `Season` order. */
  readonly temperature: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Seasonal precipitation (mm per season) in `Season` order. */
  readonly precipitation: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  readonly precipitationAnnual: Float32Array;
  readonly flowTo: Int32Array;
  readonly river: Uint8Array;
  /**
   * Seasonal surface winds (m/s toward east / north, `Season` order; M3-15 `windEastSpring` ...).
   * Optional: without them the weather blows the M2-06 zonal bands.
   */
  readonly wind?: {
    readonly east: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
    readonly north: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  };
}

/** Climate on the weather grid. */
export interface WeatherClimate {
  readonly n: number;
  readonly cellCount: number;
  /** Seasonal mean temperature (C) at the cell's mean climate altitude. */
  readonly temperature: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Seasonal mean precipitation rate (mm/day, Earth-equivalent: mm per season / 91.3 days). */
  readonly precipRate: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** Annual mean precipitation rate (mm/day). */
  readonly precipAnnualRate: Float32Array;
  /** Land fraction of the cell (area share with elevation >= 0), 0..1. */
  readonly land: Float32Array;
  /** Mean climate altitude (km) of the cell (0 over the sea), for lapse-rate corrections. */
  readonly altitudeKm: Float32Array;
  /**
   * Seasonal surface wind (m/s; area-weighted mean of the tangent components) when the inputs
   * have it (M3-15), else null.
   */
  readonly windEast: readonly [Float32Array, Float32Array, Float32Array, Float32Array] | null;
  readonly windNorth: readonly [Float32Array, Float32Array, Float32Array, Float32Array] | null;
}

const DAYS_PER_SEASON = CLIMATE_DAYS_PER_YEAR / 4;

/** Coarse cell of a fine planet-grid cell when the fine n is `ratio` times the coarse n. */
export function parentCell(fineN: number, ratio: number, cell: number): number {
  const nn = fineN * fineN;
  const face = Math.floor(cell / nn);
  const r = cell - face * nn;
  const j = Math.floor(r / fineN);
  const i = r - j * fineN;
  const cn = fineN / ratio;
  return face * cn * cn + Math.floor(j / ratio) * cn + Math.floor(i / ratio);
}

/** Parent (weather-grid) cell of every planet-grid cell. */
export function parentCells(fineN: number, n: number): Int32Array {
  if (fineN % n !== 0) throw new RangeError(`planet grid n ${fineN} is not a multiple of ${n}`);
  const ratio = fineN / n;
  const out = new Int32Array(6 * fineN * fineN);
  for (let c = 0; c < out.length; c++) out[c] = parentCell(fineN, ratio, c);
  return out;
}

/** Resamples the planet climate to the weather grid (`n` must divide the planet grid's n). */
export function resampleClimate(inputs: WeatherPlanetInputs, n: number): WeatherClimate {
  const parents = parentCells(inputs.gridN, n);
  const cellCount = 6 * n * n;
  const area = new Float64Array(cellCount);
  const wind = inputs.wind;
  const acc = Array.from({ length: wind ? 19 : 11 }, () => new Float64Array(cellCount));
  const { areas, elevation } = inputs;
  const add = (k: number, p: number, v: number): void => {
    const a = acc[k] as Float64Array;
    a[p] = (a[p] as number) + v;
  };
  for (let c = 0; c < parents.length; c++) {
    const p = parents[c] as number;
    const a = areas[c] as number;
    area[p] = (area[p] as number) + a;
    const e = elevation[c] as number;
    for (let s = 0; s < 4; s++) {
      add(s, p, a * ((inputs.temperature[s] as Float32Array)[c] as number));
      add(4 + s, p, a * ((inputs.precipitation[s] as Float32Array)[c] as number));
    }
    add(8, p, a * (inputs.precipitationAnnual[c] as number));
    add(9, p, e >= 0 ? a : 0);
    add(10, p, a * climateAltitudeKm(e, DEFAULT_CLIMATE_PARAMS));
    if (wind) {
      for (let s = 0; s < 4; s++) {
        add(11 + s, p, a * ((wind.east[s] as Float32Array)[c] as number));
        add(15 + s, p, a * ((wind.north[s] as Float32Array)[c] as number));
      }
    }
  }
  const f32 = (k: number, scale: number): Float32Array => {
    const out = new Float32Array(cellCount);
    const src = acc[k] as Float64Array;
    for (let p = 0; p < cellCount; p++) out[p] = ((src[p] as number) / (area[p] as number)) * scale;
    return out;
  };
  return {
    n,
    cellCount,
    temperature: [f32(0, 1), f32(1, 1), f32(2, 1), f32(3, 1)],
    precipRate: [
      f32(4, 1 / DAYS_PER_SEASON),
      f32(5, 1 / DAYS_PER_SEASON),
      f32(6, 1 / DAYS_PER_SEASON),
      f32(7, 1 / DAYS_PER_SEASON),
    ],
    precipAnnualRate: f32(8, 1 / CLIMATE_DAYS_PER_YEAR),
    land: f32(9, 1),
    altitudeKm: f32(10, 1),
    windEast: wind ? [f32(11, 1), f32(12, 1), f32(13, 1), f32(14, 1)] : null,
    windNorth: wind ? [f32(15, 1), f32(16, 1), f32(17, 1), f32(18, 1)] : null,
  };
}
