/**
 * Moisture transport and precipitation for one season. Air picks up moisture over the ocean
 * (toward `oceanHumidity` times a Clausius-Clapeyron saturation that grows with temperature),
 * is carried along the upwind graph, and rains out at a rate per km that combines background,
 * ITCZ convergence and storm-track terms (suppressed under the subtropical high) with orographic
 * uplift (climbing along the wind) and lee-side drying (descending). Over land the rain leaves
 * the air (minus recycling), so rain decreases with distance inland and behind mountains.
 * See docs/ARCHITECTURE.md, "Climate".
 */

import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
import type { ClimateParams } from './params';
import {
  type TransportScratch,
  type UpwindStencil,
  createTransportScratch,
  solveTransport,
  upwindValue,
} from './transport';

/** Inputs for {@link computeSeasonPrecipitation}; all arrays are per cell. */
export interface SeasonPrecipitationInput {
  /** Cell latitude (radians). */
  readonly lat: Float64Array;
  /** 1 for ocean cells. */
  readonly isOcean: Uint8Array;
  /** Climate altitude (km, 0 over the ocean). */
  readonly altitudeKm: Float64Array;
  /** Season temperature (C). */
  readonly temperature: Float32Array;
  /**
   * Upwind stencil of the season's wind (M3-12; the two neighbours bracketing the upwind
   * direction and the distance to the upwind point, m = km of climate distance).
   */
  readonly stencil: UpwindStencil;
  /** Thermal-equator shift for the season (radians). */
  readonly shiftRad: number;
  /** Optional rain-out factor per cell (M3-03: air stability over cold / warm currents). */
  readonly rainFactor?: Float32Array | null;
}

function gauss(x: number): number {
  return Math.exp(-0.5 * x * x);
}

/**
 * Rain-out rate per km of travel for a cell (before orography), from its latitude relative to the
 * thermal equator in degrees.
 */
export function latitudeRainRate(latDeg: number, params: ClimateParams): number {
  const a = Math.abs(latDeg);
  const conv =
    1 / params.backgroundRainKm +
    gauss(latDeg / params.itczWidthDeg) / params.itczRainKm +
    gauss((a - params.stormLatDeg) / params.stormWidthDeg) / params.stormRainKm;
  const sub =
    1 -
    params.subtropicalSuppression *
      gauss((a - params.subtropicalLatDeg) / params.subtropicalWidthDeg);
  return conv * sub;
}

/** Rows of the per-season rain-rate table over signed latitude (-90..90 degrees, 0.25 steps). */
const RATE_ROWS = 721;

/** Allocates scratch buffers for `cellCount` cells. */
export function createPrecipScratch(
  cellCount: number,
  transport?: TransportScratch,
): PrecipScratch {
  return {
    a: new Float64Array(cellCount),
    b: new Float64Array(cellCount),
    moisture: new Float64Array(cellCount),
    rate: new Float64Array(cellCount),
    rateTable: new Float64Array(RATE_ROWS),
    transport: transport ?? createTransportScratch(cellCount),
  };
}

/** Scratch buffers for {@link computeSeasonPrecipitation}. */
export interface PrecipScratch {
  readonly a: Float64Array;
  readonly b: Float64Array;
  readonly moisture: Float64Array;
  readonly rate: Float64Array;
  /** {@link latitudeRainRate} table (length 721). */
  readonly rateTable: Float64Array;
  readonly transport: TransportScratch;
}

/**
 * Writes the season's precipitation (mm/season) to `out` (unsmoothed). Optionally writes the
 * transported moisture (relative units, 1 = saturated air at 25 C) to `scratch.moisture`.
 */
export function computeSeasonPrecipitation(
  input: SeasonPrecipitationInput,
  params: ClimateParams,
  scratch: PrecipScratch,
  out: Float32Array,
): void {
  const { lat, isOcean, altitudeKm, temperature, stencil, shiftRad } = input;
  const { up0, stepM } = stencil;
  const rainFactor = input.rainFactor ?? null;
  const { a, b, rate, moisture, rateTable } = scratch;
  const n = lat.length;
  const toDeg = 180 / Math.PI;
  const shiftDeg = shiftRad * toDeg;
  const rows = RATE_ROWS;
  for (let r = 0; r < rows; r++) {
    rateTable[r] = latitudeRainRate((r / (rows - 1)) * 180 - 90 - shiftDeg, params);
  }
  for (let c = 0; c < n; c++) {
    const step = stepM[c] as number;
    const calm = (up0[c] as number) === c && step === 0;
    const rise = (altitudeKm[c] as number) - upwindValue(stencil, altitudeKm, c);
    const x = ((lat[c] as number) / Math.PI + 0.5) * (rows - 1);
    const row = Math.max(0, Math.min(rows - 2, Math.floor(x)));
    const t = x - row;
    let r = (rateTable[row] as number) * (1 - t) + (rateTable[row + 1] as number) * t;
    if (rise > 0 && step > 0) r += (params.orographicPerKm * rise) / step;
    else if (rise < 0) r *= Math.exp(params.leePerKm * rise);
    if (rainFactor) r *= rainFactor[c] as number;
    rate[c] = r;
    if (calm) {
      a[c] = 0;
      b[c] = isOcean[c]
        ? params.oceanHumidity * Math.exp(params.ccRate * ((temperature[c] as number) - 25))
        : 0;
    } else if (isOcean[c]) {
      const e = Math.exp(-step / params.evaporationKm);
      a[c] = e;
      b[c] =
        (1 - e) *
        params.oceanHumidity *
        Math.exp(params.ccRate * ((temperature[c] as number) - 25));
    } else {
      a[c] = Math.exp(-r * step * (1 - params.recycling));
      b[c] = 0;
    }
  }
  solveTransport(stencil, a, b, moisture, scratch.transport);
  const scale = params.precipScale * 1000;
  for (let c = 0; c < n; c++) {
    out[c] = scale * upwindValue(stencil, moisture, c) * (rate[c] as number);
  }
}

/**
 * `passes` rounds of neighbour averaging: `v = (v + mean(neighbours)) / 2` (models eddy mixing
 * across the prevailing wind).
 */
export function smoothField(
  grid: PlanetGrid,
  field: Float32Array,
  passes: number,
  scratch: Float32Array,
): void {
  const { neighbours, cellCount } = grid;
  for (let p = 0; p < passes; p++) {
    for (let c = 0; c < cellCount; c++) {
      let sum = 0;
      let count = 0;
      for (let k = 0; k < 8; k++) {
        const m = neighbours[c * 8 + k] as number;
        if (m === NO_NEIGHBOUR) continue;
        sum += field[m] as number;
        count++;
      }
      scratch[c] = 0.5 * ((field[c] as number) + sum / count);
    }
    field.set(scratch);
  }
}
