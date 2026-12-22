/**
 * Seasonal surface temperature from insolation: annual mean from the annual-mean insolation of the
 * latitude, a seasonal anomaly proportional to the (lagged) daily-mean insolation anomaly with a
 * gain and lag that grow with continentality, minus an altitude lapse rate.
 * See docs/ARCHITECTURE.md, "Climate".
 */

import { lerp } from '../../../shared/math';
import { elevationToMetres } from '../../../shared/scale';
import {
  SEASON_CENTRE_YEAR_FRACTIONS,
  dailyMeanInsolation,
  declinationAt,
} from '../../../shared/solar';
import type { ClimateParams } from './params';

/** Number of seasons (Spring, Summer, Autumn, Winter; `sim/clock` Season order). */
export const SEASON_COUNT = 4;

/** Samples per year when averaging insolation. */
const YEAR_SAMPLES = 96;

/** Latitude rows of the annual-insolation lookup (0..90 degrees). */
const LAT_ROWS = 181;

let annualTable: Float64Array | null = null;

/** Annual-mean daily insolation (W/m^2) at latitude `lat` (radians); symmetric in lat. */
export function annualMeanInsolation(lat: number): number {
  if (!annualTable) {
    annualTable = new Float64Array(LAT_ROWS);
    for (let r = 0; r < LAT_ROWS; r++) {
      const phi = (r / (LAT_ROWS - 1)) * (Math.PI / 2);
      let sum = 0;
      for (let k = 0; k < YEAR_SAMPLES; k++) {
        sum += dailyMeanInsolation(phi, declinationAt((k + 0.5) / YEAR_SAMPLES));
      }
      annualTable[r] = sum / YEAR_SAMPLES;
    }
  }
  const x = Math.min(1, Math.abs(lat) / (Math.PI / 2)) * (LAT_ROWS - 1);
  const i = Math.min(LAT_ROWS - 2, Math.floor(x));
  const t = x - i;
  return (annualTable[i] as number) * (1 - t) + (annualTable[i + 1] as number) * t;
}

/**
 * Annual-mean insolation knots (W/m^2, ascending; Earth values at 90, 80, ..., 0 degrees) and the
 * sea-level annual-mean temperature (C) they map to: Earth's zonal-mean surface temperature. The
 * piecewise-linear map stands in for the radiative balance plus atmosphere/ocean heat transport
 * and the ice-albedo feedback (steeper at low insolation).
 */
const Q_KNOTS: readonly number[] = [172, 178, 197, 236, 284, 328, 365, 393, 410, 416];
const T_KNOTS: readonly number[] = [-24, -19, -11, -1, 6, 13, 20, 25, 26.3, 26.5];

/** Sea-level annual-mean temperature (C) for an annual-mean insolation (W/m^2). */
export function annualTemperatureFromInsolation(q: number): number {
  const last = Q_KNOTS.length - 1;
  if (q <= (Q_KNOTS[0] as number)) return T_KNOTS[0] as number;
  if (q >= (Q_KNOTS[last] as number)) return T_KNOTS[last] as number;
  let i = 0;
  while (q > (Q_KNOTS[i + 1] as number)) i++;
  const q0 = Q_KNOTS[i] as number;
  const t = (q - q0) / ((Q_KNOTS[i + 1] as number) - q0);
  return lerp(T_KNOTS[i] as number, T_KNOTS[i + 1] as number, t);
}

/** Climate altitude in km of a cell: 0 at and below sea level (the ocean surface). */
export function climateAltitudeKm(elevation: number, params: ClimateParams): number {
  return elevation > 0 ? (elevationToMetres(elevation) * params.altitudeScale) / 1000 : 0;
}

/** Rows of the seasonal-insolation table over signed latitude (-90..90, 0.25 degree steps). */
const SEASON_LAT_ROWS = 721;

/**
 * Seasonal temperatures (C) at every cell. `seasons[s][c]` for the 4 season centres and `mean[c]`
 * (their average = the annual mean). Inputs: cell latitude (radians), elevation (normalized; < 0
 * is ocean at altitude 0) and continentality in [0, 1].
 *
 * `T_s = T_annual(Q_annual(lat)) - lapse * altitude + gain * (Q_s - mean_s Q_s)`, where `Q_s` is the
 * daily-mean insolation at the season centre minus the thermal lag; gain and lag are interpolated
 * between their ocean and deep-inland values by continentality. `Q_s` is tabulated per latitude
 * (0.25 degrees) for the ocean and the land lag and interpolated linearly in latitude and lag.
 * `anomaly` (M3-03, optional, C per cell) is added to every season: the ocean-current air
 * temperature anomaly.
 *
 * M3-15: `continentality` and `anomaly` may be given per season (4 arrays, `Season` order): each
 * season then uses the continentality of its own winds (an east coast under offshore winter
 * winds is continental in winter, maritime in summer), so the 4-season mean is no longer exactly
 * the sea-level annual temperature there.
 */
export function computeTemperatures(
  lat: Float64Array,
  elevation: Float32Array,
  continentality: Float32Array | readonly Float32Array[],
  params: ClimateParams,
  seasons: readonly Float32Array[],
  mean: Float32Array,
  anomaly: Float32Array | readonly Float32Array[] | null = null,
): void {
  const kOf = (s: number): Float32Array =>
    continentality instanceof Float32Array ? continentality : (continentality[s] as Float32Array);
  const aOf = (s: number): Float32Array | null =>
    anomaly === null || anomaly instanceof Float32Array ? anomaly : (anomaly[s] as Float32Array);
  const k0 = kOf(0);
  const k1 = kOf(1);
  const k2 = kOf(2);
  const k3 = kOf(3);
  const a0 = aOf(0);
  const a1 = aOf(1);
  const a2 = aOf(2);
  const a3 = aOf(3);
  // table[(row * 2 + lagIndex) * 4 + s]: insolation anomaly (Q_s minus the 4-season mean).
  // annual[row]: sea-level annual-mean temperature.
  const rows = SEASON_LAT_ROWS;
  const table = new Float64Array(rows * 2 * SEASON_COUNT);
  const annual = new Float64Array(rows);
  for (let r = 0; r < rows; r++) {
    const phi = (r / (rows - 1) - 0.5) * Math.PI;
    annual[r] = annualTemperatureFromInsolation(annualMeanInsolation(phi));
    for (let l = 0; l < 2; l++) {
      const lag = l === 0 ? params.lagOcean : params.lagLand;
      const base = (r * 2 + l) * SEASON_COUNT;
      let qMean = 0;
      for (let s = 0; s < SEASON_COUNT; s++) {
        const q = dailyMeanInsolation(
          phi,
          declinationAt((SEASON_CENTRE_YEAR_FRACTIONS[s] as number) - lag),
        );
        table[base + s] = q;
        qMean += q;
      }
      qMean /= SEASON_COUNT;
      for (let s = 0; s < SEASON_COUNT; s++) table[base + s] = (table[base + s] as number) - qMean;
    }
  }

  for (let c = 0; c < lat.length; c++) {
    const x = ((lat[c] as number) / Math.PI + 0.5) * (rows - 1);
    const r = Math.max(0, Math.min(rows - 2, Math.floor(x)));
    const t = x - r;
    const base =
      lerp(annual[r] as number, annual[r + 1] as number, t) -
      params.lapseRate * climateAltitudeKm(elevation[c] as number, params);
    const i0 = r * 2 * SEASON_COUNT;
    const i1 = i0 + 2 * SEASON_COUNT;
    let sum = 0;
    for (let s = 0; s < SEASON_COUNT; s++) {
      const k = (s === 0 ? k0 : s === 1 ? k1 : s === 2 ? k2 : k3)[c] as number;
      const a = s === 0 ? a0 : s === 1 ? a1 : s === 2 ? a2 : a3;
      const gain = lerp(params.seasonalGainOcean, params.seasonalGainLand, k);
      const ocean = lerp(table[i0 + s] as number, table[i1 + s] as number, t);
      const land = lerp(
        table[i0 + SEASON_COUNT + s] as number,
        table[i1 + SEASON_COUNT + s] as number,
        t,
      );
      const v = Math.fround(base + (a ? (a[c] as number) : 0) + gain * lerp(ocean, land, k));
      (seasons[s] as Float32Array)[c] = v;
      sum += v;
    }
    mean[c] = sum / SEASON_COUNT;
  }
}
