/**
 * Seasonal sea-level pressure and surface winds on a coarse latitude-longitude grid (M3-15).
 * Pure and deterministic (no randomness at all), typed arrays only.
 *
 * - **Pressure anomaly** (hPa, zonal mean 0 in every row): land-sea thermal contrast (the season's
 *   land-minus-ocean temperature anomaly times the land fraction smoothed over a continental
 *   scale: hot summer continents make lows, cold winter continents highs) plus year-round
 *   subtropical highs over the oceans, both shifted with the thermal equator. Removing each row's
 *   mean keeps the zonal mean of the wind close to the M2-06 bands (friction and the cap vary along
 *   a row, so it drifts by up to ~0.6 m/s).
 * - **Winds**: the M2-06 bands plus the frictional geostrophic wind of the anomaly,
 *   `r u + f k x u = -grad p / rho`, i.e. `u = (r G - f k x G) / (r^2 + f^2)` with `G = -grad p /
 *   rho`: geostrophic at mid latitudes, turned toward low pressure by friction (more over land),
 *   down the gradient at the equator (cross-equatorial monsoon flow). Capped, and faded out toward
 *   the polar rows.
 * See docs/ARCHITECTURE.md, "Winds".
 */

import { smoothstep } from '../../../shared/math';
import {
  SEASON_CENTRE_YEAR_FRACTIONS,
  dailyMeanInsolation,
  declinationAt,
} from '../../../shared/solar';
import type { PlanetGrid } from '../../planetGrid';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from '../climate/params';
import { prevailingWind, seasonBandShift } from '../climate/wind';
import { EARTH_OMEGA, EARTH_RADIUS_M } from '../currents/params';
import { type LatLonGridShape, columnLongitude, latLonGridShape, rowLatitude } from '../latLonGrid';
import { DEFAULT_WINDS_PARAMS, type WindsParams } from './params';

/** Number of seasons (Spring, Summer, Autumn, Winter; `sim/clock` Season order). */
const SEASONS = 4;

type Quad<T> = [T, T, T, T];

/** The coarse grid shape of `params`. */
export function windsGridShape(params: WindsParams = DEFAULT_WINDS_PARAMS): LatLonGridShape {
  return latLonGridShape(params.lonCells, params.latCells, params.maxLatDeg);
}

/** Result of {@link solvePressureWinds}; arrays per coarse cell (`j * lonCells + i`). */
export interface CoarseWinds {
  readonly shape: LatLonGridShape;
  /** Land fraction smoothed over the continental scale, [0, 1]. */
  readonly land: Float32Array;
  /** Sea-level pressure anomaly per season (hPa; every row's mean is 0). */
  readonly pressureAnomaly: Quad<Float32Array>;
  /** Pressure-driven part of the wind per season (m/s toward east / north). */
  readonly anomalyEast: Quad<Float32Array>;
  readonly anomalyNorth: Quad<Float32Array>;
  /** Total surface wind per season (M2-06 bands + the pressure-driven part), m/s. */
  readonly east: Quad<Float32Array>;
  readonly north: Quad<Float32Array>;
}

/**
 * Zonal-mean sea-level pressure (hPa above 1013) at |latitude| 0, 5, ..., 90 degrees from the
 * thermal equator (Earth-like, both hemispheres alike): equatorial trough, subtropical highs at
 * ~30, subpolar lows at ~60, polar highs. Display only (the anomaly drives the winds; the bands'
 * winds are the M2-06 tables).
 */
const ZONAL_PRESSURE: readonly number[] = [
  -3, -2.5, -1.5, 0.5, 2.5, 4, 4.5, 3, 0, -4, -7.5, -9.5, -9, -6, -2, 1, 2.5, 3, 3,
];

/** Zonal-mean sea-level pressure (hPa, absolute) at a latitude (degrees) from the thermal equator. */
export function zonalPressure(latDeg: number): number {
  const x = Math.min(90, Math.abs(latDeg)) / 5;
  const i = Math.min(ZONAL_PRESSURE.length - 2, Math.floor(x));
  const t = x - i;
  return 1013 + (ZONAL_PRESSURE[i] as number) * (1 - t) + (ZONAL_PRESSURE[i + 1] as number) * t;
}

/**
 * Land fraction of every coarse cell: the share of planet cells whose centres fall in it with
 * `elevation >= 0`; a coarse cell with no planet cell centre (small planet grids) takes the
 * planet cell under its own centre.
 */
export function coarseLandFraction(
  grid: PlanetGrid,
  elevation: Float32Array,
  shape: LatLonGridShape,
  latLon: Float64Array,
): Float32Array {
  const { lonCells: ni, latCells: nj, dLon, dLat, maxLat } = shape;
  const total = new Uint16Array(ni * nj);
  const dry = new Uint16Array(ni * nj);
  for (let c = 0; c < grid.cellCount; c++) {
    const j = Math.floor(((latLon[2 * c] as number) + maxLat) / dLat);
    if (j < 0 || j >= nj) continue;
    const i = Math.min(ni - 1, Math.floor(((latLon[2 * c + 1] as number) + Math.PI) / dLon));
    const k = j * ni + i;
    total[k] = (total[k] as number) + 1;
    if ((elevation[c] as number) >= 0) dry[k] = (dry[k] as number) + 1;
  }
  const out = new Float32Array(ni * nj);
  for (let j = 0; j < nj; j++) {
    const lat = rowLatitude(shape, j);
    for (let i = 0; i < ni; i++) {
      const k = j * ni + i;
      const t = total[k] as number;
      if (t > 0) {
        out[k] = (dry[k] as number) / t;
      } else {
        const lon = columnLongitude(shape, i);
        const cl = Math.cos(lat);
        const cell = grid.cellOf(cl * Math.sin(lon), Math.sin(lat), cl * Math.cos(lon));
        out[k] = (elevation[cell] as number) >= 0 ? 1 : 0;
      }
    }
  }
  return out;
}

/**
 * Gaussian smoothing of a coarse field over `sigmaKm` of Earth distance (separable: along each
 * row with the row's own cell width, periodic; then along columns, truncated at the polar limit
 * with renormalized weights). Kernels are cut at 3 sigma (at most half the row).
 */
export function smoothLatLon(
  values: Float32Array,
  shape: LatLonGridShape,
  sigmaKm: number,
): Float32Array {
  const { lonCells: ni, latCells: nj, dLon, dLat } = shape;
  const R = EARTH_RADIUS_M / 1000;
  const tmp = new Float64Array(ni * nj);
  const kernel = new Float64Array(ni + 1);
  for (let j = 0; j < nj; j++) {
    const cellKm = R * Math.cos(rowLatitude(shape, j)) * dLon;
    const s = sigmaKm / cellKm;
    const half = Math.min(Math.floor(ni / 2), Math.ceil(3 * s));
    let norm = 0;
    for (let d = 0; d <= half; d++) {
      const w = Math.exp((-0.5 * d * d) / (s * s));
      kernel[d] = w;
      norm += d === 0 ? w : 2 * w;
    }
    for (let i = 0; i < ni; i++) {
      let sum = (kernel[0] as number) * (values[j * ni + i] as number);
      for (let d = 1; d <= half; d++) {
        const w = kernel[d] as number;
        sum +=
          w *
          ((values[j * ni + ((i + d) % ni)] as number) +
            (values[j * ni + ((i - d + ni) % ni)] as number));
      }
      tmp[j * ni + i] = sum / norm;
    }
  }
  const out = new Float32Array(ni * nj);
  const s = sigmaKm / (R * dLat);
  const half = Math.ceil(3 * s);
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      let sum = 0;
      let norm = 0;
      for (let d = -half; d <= half; d++) {
        const jj = j + d;
        if (jj < 0 || jj >= nj) continue;
        const w = Math.exp((-0.5 * d * d) / (s * s));
        sum += w * (tmp[jj * ni + i] as number);
        norm += w;
      }
      out[j * ni + i] = sum / norm;
    }
  }
  return out;
}

/**
 * Seasonal land-minus-ocean temperature anomaly (C) at latitude `lat` (radians) in season `s`:
 * the climate's seasonal response of a deep interior (`seasonalGainLand`, `lagLand`) minus that
 * of the open ocean (`seasonalGainOcean`, `lagOcean`), each against its own 4-season mean.
 */
export function landSeaContrast(lat: number, s: number, climate: ClimateParams): number {
  const anomaly = (lag: number): number => {
    let mean = 0;
    let own = 0;
    for (let k = 0; k < SEASONS; k++) {
      const q = dailyMeanInsolation(
        lat,
        declinationAt((SEASON_CENTRE_YEAR_FRACTIONS[k] as number) - lag),
      );
      mean += q / SEASONS;
      if (k === s) own = q;
    }
    return own - mean;
  };
  return (
    climate.seasonalGainLand * anomaly(climate.lagLand) -
    climate.seasonalGainOcean * anomaly(climate.lagOcean)
  );
}

function quad(n: number): Quad<Float32Array> {
  return [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
}

/**
 * Solves the seasonal pressure anomaly and winds over the coarse `landFraction` (per coarse cell,
 * [0, 1], length `lonCells x latCells` of `params`; e.g. {@link coarseLandFraction}). An all-ocean
 * planet gets exactly the M2-06 bands.
 */
export function solvePressureWinds(
  landFraction: Float32Array,
  params: WindsParams = DEFAULT_WINDS_PARAMS,
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): CoarseWinds {
  const shape = windsGridShape(params);
  const { lonCells: ni, latCells: nj, dLon, dLat } = shape;
  const count = ni * nj;
  if (landFraction.length !== count) throw new Error('land fraction length does not match');
  const land = smoothLatLon(landFraction, shape, params.continentalScaleKm);
  const R = EARTH_RADIUS_M;
  const toDeg = 180 / Math.PI;
  const pressureAnomaly = quad(count);
  const anomalyEast = quad(count);
  const anomalyNorth = quad(count);
  const east = quad(count);
  const north = quad(count);
  const band = [0, 0];
  const p = new Float64Array(count);
  for (let s = 0; s < SEASONS; s++) {
    const shift = seasonBandShift(s, climate);
    const pa = pressureAnomaly[s] as Float32Array;
    // Pressure anomaly: thermal contrast + subtropical ocean highs, minus each row's mean.
    for (let j = 0; j < nj; j++) {
      const phi = rowLatitude(shape, j);
      const thermal = -params.thermalHpaPerC * landSeaContrast(phi, s, climate);
      const g =
        (Math.abs((phi - shift) * toDeg) - params.subtropicalHighLatDeg) /
        params.subtropicalHighWidthDeg;
      const sub = -params.subtropicalHighHpa * Math.exp(-0.5 * g * g);
      let mean = 0;
      for (let i = 0; i < ni; i++) {
        const k = j * ni + i;
        const v = (thermal + sub) * (land[k] as number);
        p[k] = v;
        mean += v;
      }
      mean /= ni;
      for (let i = 0; i < ni; i++) {
        const k = j * ni + i;
        p[k] = (p[k] as number) - mean;
        pa[k] = p[k] as number;
      }
    }
    // Frictional geostrophic wind of the anomaly, plus the bands.
    const ae = anomalyEast[s] as Float32Array;
    const an = anomalyNorth[s] as Float32Array;
    const te = east[s] as Float32Array;
    const tn = north[s] as Float32Array;
    for (let j = 0; j < nj; j++) {
      const phi = rowLatitude(shape, j);
      const f = 2 * EARTH_OMEGA * Math.sin(phi);
      const dx = 2 * R * Math.cos(phi) * dLon;
      const jn = Math.min(nj - 1, j + 1);
      const js = Math.max(0, j - 1);
      const dy = (jn - js) * R * dLat;
      const fade = 1 - smoothstep(params.fadeStartDeg, params.fadeEndDeg, Math.abs(phi * toDeg));
      prevailingWind((phi - shift) * toDeg, band);
      const bandE = band[0] as number;
      const bandN = band[1] as number;
      for (let i = 0; i < ni; i++) {
        const k = j * ni + i;
        // G = -grad p / rho (p in hPa -> Pa).
        const gx =
          (-100 *
            ((p[j * ni + ((i + 1) % ni)] as number) -
              (p[j * ni + ((i - 1 + ni) % ni)] as number))) /
          (dx * params.airDensity);
        const gy =
          (-100 * ((p[jn * ni + i] as number) - (p[js * ni + i] as number))) /
          (dy * params.airDensity);
        const r =
          params.frictionOcean + (params.frictionLand - params.frictionOcean) * (land[k] as number);
        const den = r * r + f * f;
        let u = (r * gx + f * gy) / den;
        let v = (r * gy - f * gx) / den;
        const sp = Math.sqrt(u * u + v * v);
        const cap = params.maxAnomalyWindMs;
        const scale = (sp > cap ? cap / sp : 1) * fade;
        u *= scale;
        v *= scale;
        ae[k] = u;
        an[k] = v;
        te[k] = bandE + u;
        tn[k] = bandN + v;
      }
    }
  }
  return { shape, land, pressureAnomaly, anomalyEast, anomalyNorth, east, north };
}
