/**
 * Flow accumulation (discharge) and river classification.
 *
 * **Discharge seam:** {@link computeDischarge} is standalone and reads only `flowTo`,
 * `elevation` and a precipitation weight, so a later stage (after M2-06 climate) can recompute
 * `discharge` and `river` from real precipitation without re-running hydrology:
 * `discharge = computeDischarge(grid, flowTo, elevation, precipitation)`, then
 * `river = classifyRivers(discharge, elevation, lakeId)`.
 */

import type { PlanetGrid } from '../../planetGrid';
import { upstreamOrder } from './flowRouting';
import { KM2_PER_SR } from './geometry';
import { NO_LAKE } from './lakes';

/**
 * Discharge (km^2 of precipitation-weighted catchment) at or above which a land cell outside a
 * lake is a river. With uniform precipitation 1, discharge is the drainage area in km^2.
 */
export const RIVER_MIN_DISCHARGE = 0.25;

/**
 * Precipitation-weighted drainage area per cell: `sum over all cells draining through c
 * (including c) of precipitation * area_km2`. Units: km^2 x precipitation units (with uniform
 * precipitation 1, the upstream area in km^2; with precipitation in m/yr, units of
 * 10^6 m^3/yr, i.e. mean flow). Ocean cells (`elevation < 0`) get 0 and absorb inflow.
 * `precipitation` is per cell (any `ArrayLike<number>`), or a single number for uniform rain.
 * Non-decreasing downstream along `flowTo` (float32 rounding is monotonic).
 */
export function computeDischarge(
  grid: PlanetGrid,
  flowTo: Int32Array,
  elevation: ArrayLike<number>,
  precipitation: ArrayLike<number> | number = 1,
  order: Int32Array = upstreamOrder(flowTo),
): Float32Array {
  const { cellCount, areas } = grid;
  const acc = new Float64Array(cellCount);
  const uniform = typeof precipitation === 'number' ? precipitation : -1;
  const precip = typeof precipitation === 'number' ? null : precipitation;
  for (let c = 0; c < cellCount; c++) {
    if ((elevation[c] as number) < 0) continue;
    const p = precip ? (precip[c] as number) : uniform;
    acc[c] = p * (areas[c] as number) * KM2_PER_SR;
  }
  const out = new Float32Array(cellCount);
  for (let o = 0; o < order.length; o++) {
    const c = order[o] as number;
    if ((elevation[c] as number) < 0) continue;
    const q = acc[c] as number;
    out[c] = q;
    const r = flowTo[c] as number;
    if (r >= 0 && (elevation[r] as number) >= 0) acc[r] = (acc[r] as number) + q;
  }
  return out;
}

/**
 * River mask: 1 for land cells outside lakes with `discharge >= threshold`
 * ({@link RIVER_MIN_DISCHARGE} by default), else 0.
 */
export function classifyRivers(
  discharge: Float32Array,
  elevation: ArrayLike<number>,
  lakeId: Int32Array,
  threshold = RIVER_MIN_DISCHARGE,
): Uint8Array {
  const river = new Uint8Array(discharge.length);
  for (let c = 0; c < discharge.length; c++) {
    if (
      (elevation[c] as number) >= 0 &&
      lakeId[c] === NO_LAKE &&
      (discharge[c] as number) >= threshold
    ) {
      river[c] = 1;
    }
  }
  return river;
}
