/**
 * `computeWinds(grid, elevation)`: the M3-15 seasonal pressure and surface winds on the planet
 * grid. Bins the land fraction onto the coarse latitude-longitude grid, solves the pressure
 * anomaly and its winds there ({@link solvePressureWinds}), and gives every planet cell the
 * M2-06 band wind of its latitude plus the interpolated pressure-driven part. Pure and
 * deterministic (no randomness), typed arrays only. See docs/ARCHITECTURE.md, "Winds".
 */

import type { PlanetGrid } from '../../planetGrid';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from '../climate/params';
import { prevailingWind, seasonBandShift } from '../climate/wind';
import { cellLatLons } from '../latLonGrid';
import { DEFAULT_WINDS_PARAMS, type WindsParams } from './params';
import {
  type CoarseWinds,
  coarseLandFraction,
  solvePressureWinds,
  windsGridShape,
  zonalPressure,
} from './pressureWinds';

type Quad<T> = [T, T, T, T];

/** Output of {@link computeWinds}; per planet cell unless noted. */
export interface WindsResult {
  /** Surface wind per season (`Season` order), m/s toward the east / north. */
  readonly east: Quad<Float32Array>;
  readonly north: Quad<Float32Array>;
  /** Annual mean of the four seasons' wind (m/s). */
  readonly meanEast: Float32Array;
  readonly meanNorth: Float32Array;
  /** The pressure-driven part of `east` / `north` per season (m/s; 0 on an all-ocean planet). */
  readonly anomalyEast: Quad<Float32Array>;
  readonly anomalyNorth: Quad<Float32Array>;
  /** Sea-level pressure per season (hPa): zonal mean of the latitude plus the anomaly. */
  readonly pressure: Quad<Float32Array>;
  /** Pressure anomaly per season (hPa; zonal mean 0): what the climate's rain reads. */
  readonly pressureAnomaly: Quad<Float32Array>;
  /** The coarse solution (the ocean currents read its winds; tests). */
  readonly coarse: CoarseWinds;
}

function quad(n: number): Quad<Float32Array> {
  return [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
}

/**
 * Computes the seasonal winds of `grid` with normalized `elevation` (< 0 = ocean).
 * `report(fraction)` is called as work proceeds.
 */
export function computeWinds(
  grid: PlanetGrid,
  elevation: Float32Array,
  params: WindsParams = DEFAULT_WINDS_PARAMS,
  report: (fraction: number) => void = () => {},
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): WindsResult {
  const n = grid.cellCount;
  if (elevation.length !== n) throw new Error('elevation length does not match the grid');
  const shape = windsGridShape(params);
  const latLon = cellLatLons(grid);
  const coarse = solvePressureWinds(
    coarseLandFraction(grid, elevation, shape, latLon),
    params,
    climate,
  );
  report(0.4);
  // Bilinear stencil of every cell on the coarse grid (periodic in longitude; rows beyond the
  // polar limit weigh 0), shared by all fields and seasons.
  const { lonCells: ni, latCells: nj, dLon, dLat, maxLat } = shape;
  const idx = new Int32Array(4 * n);
  const wt = new Float32Array(4 * n);
  for (let c = 0; c < n; c++) {
    const y = ((latLon[2 * c] as number) + maxLat) / dLat - 0.5;
    const x = ((latLon[2 * c + 1] as number) + Math.PI) / dLon - 0.5;
    const j0 = Math.floor(y);
    const i0f = Math.floor(x);
    const ty = y - j0;
    const tx = x - i0f;
    const i0 = ((i0f % ni) + ni) % ni;
    const i1 = i0 === ni - 1 ? 0 : i0 + 1;
    for (let dj = 0; dj < 2; dj++) {
      const j = j0 + dj;
      const inside = j >= 0 && j < nj;
      const jj = inside ? j : 0;
      const wy = inside ? (dj === 0 ? 1 - ty : ty) : 0;
      const o = 4 * c + 2 * dj;
      idx[o] = jj * ni + i0;
      idx[o + 1] = jj * ni + i1;
      wt[o] = wy * (1 - tx);
      wt[o + 1] = wy * tx;
    }
  }
  const sample = (values: Float32Array, c: number): number => {
    const o = 4 * c;
    return (
      (wt[o] as number) * (values[idx[o] as number] as number) +
      (wt[o + 1] as number) * (values[idx[o + 1] as number] as number) +
      (wt[o + 2] as number) * (values[idx[o + 2] as number] as number) +
      (wt[o + 3] as number) * (values[idx[o + 3] as number] as number)
    );
  };
  const east = quad(n);
  const north = quad(n);
  const anomalyEast = quad(n);
  const anomalyNorth = quad(n);
  const pressure = quad(n);
  const pressureAnomaly = quad(n);
  const meanEast = new Float32Array(n);
  const meanNorth = new Float32Array(n);
  const band = [0, 0];
  const toDeg = 180 / Math.PI;
  for (let s = 0; s < 4; s++) {
    const shift = seasonBandShift(s, climate);
    const e = east[s] as Float32Array;
    const no = north[s] as Float32Array;
    const pr = pressure[s] as Float32Array;
    const pa = pressureAnomaly[s] as Float32Array;
    const xe = anomalyEast[s] as Float32Array;
    const xn = anomalyNorth[s] as Float32Array;
    const ae = coarse.anomalyEast[s] as Float32Array;
    const an = coarse.anomalyNorth[s] as Float32Array;
    const cp = coarse.pressureAnomaly[s] as Float32Array;
    for (let c = 0; c < n; c++) {
      const latDeg = ((latLon[2 * c] as number) - shift) * toDeg;
      prevailingWind(latDeg, band);
      const ue = sample(ae, c);
      const un = sample(an, c);
      const ve = (band[0] as number) + ue;
      const vn = (band[1] as number) + un;
      const anomaly = sample(cp, c);
      xe[c] = ue;
      xn[c] = un;
      e[c] = ve;
      no[c] = vn;
      pa[c] = anomaly;
      pr[c] = zonalPressure(latDeg) + anomaly;
      meanEast[c] = (meanEast[c] as number) + ve / 4;
      meanNorth[c] = (meanNorth[c] as number) + vn / 4;
    }
    report(0.4 + 0.15 * (s + 1));
  }
  return {
    east,
    north,
    meanEast,
    meanNorth,
    anomalyEast,
    anomalyNorth,
    pressure,
    pressureAnomaly,
    coarse,
  };
}
