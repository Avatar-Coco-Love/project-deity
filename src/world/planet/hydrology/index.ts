/**
 * Hydrology: lakes, flow routing, discharge, rivers and erosion on the planet grid. Pure, no
 * allocation per cell, deterministic (no randomness at all). See docs/ARCHITECTURE.md,
 * "Hydrology".
 */

import type { PlanetGrid } from '../../planetGrid';
import { RIVER_MIN_DISCHARGE, classifyRivers, computeDischarge } from './accumulation';
import { diffuseLand, streamPowerErode } from './erosion';
import { floodFromOcean } from './fillDepressions';
import { computeFlowTo } from './flowRouting';
import { neighbourDistancesM } from './geometry';
import { DEFAULT_LAKE_THRESHOLDS, type LakeThresholds, identifyLakes } from './lakes';

export { RIVER_MIN_DISCHARGE, classifyRivers, computeDischarge } from './accumulation';
export { diffuseLand, streamPowerErode, type StreamPowerParams } from './erosion';
export { type FloodResult, floodFromOcean, isOcean } from './fillDepressions';
export { NO_FLOW, computeFlowTo, upstreamOrder } from './flowRouting';
export { KM2_PER_SR, M2_PER_SR, cellDistanceM, neighbourDistancesM } from './geometry';
export {
  DEFAULT_LAKE_THRESHOLDS,
  LAKE_MIN_AREA_M2,
  LAKE_MIN_DEPTH_M,
  NO_LAKE,
  identifyLakes,
  type LakeResult,
  type LakeThresholds,
} from './lakes';
export { CellMinHeap } from './minHeap';

export interface HydrologyParams {
  /** Erosion passes (each: fill, route, accumulate, stream power, diffusion). */
  readonly erosionPasses: number;
  /** Stream-power erodibility x time step per pass (see `StreamPowerParams.k`). */
  readonly erosionK: number;
  /** Stream-power discharge exponent m (n = 1). */
  readonly erosionM: number;
  /** Channel threshold (km^2): smaller catchments are hillslopes, shaped by diffusion only. */
  readonly erosionMinDischarge: number;
  /** Hillslope diffusion rate per iteration (<= 1/8). */
  readonly diffusionRate: number;
  /** Diffusion iterations per pass. */
  readonly diffusionIterations: number;
  readonly lakes: LakeThresholds;
  /** Discharge threshold for `river` (km^2 at uniform precipitation 1). */
  readonly riverMinDischarge: number;
}

export const DEFAULT_HYDROLOGY_PARAMS: HydrologyParams = {
  erosionPasses: 4,
  erosionK: 120,
  erosionM: 0.5,
  erosionMinDischarge: 0.1,
  diffusionRate: 0.05,
  diffusionIterations: 1,
  lakes: DEFAULT_LAKE_THRESHOLDS,
  riverMinDischarge: RIVER_MIN_DISCHARGE,
};

export interface HydrologyResult {
  /** Elevation before hydrology (copy of the input). */
  readonly elevationBase: Float32Array;
  readonly lakeId: Int32Array;
  readonly lakeLevel: Float32Array;
  readonly lakeCount: number;
  /** Per lake: its spill (outlet) cell. */
  readonly lakeOutlet: Int32Array;
  readonly flowTo: Int32Array;
  readonly discharge: Float32Array;
  readonly river: Uint8Array;
}

/**
 * Runs hydrology on `elevation` (normalized, sea level 0) **in place**: `erosionPasses` rounds of
 * (priority-flood, small-pit filling, flow routing, accumulation, stream-power erosion,
 * diffusion), then a final fill / route / accumulate on the eroded surface so every returned
 * field is consistent with the final `elevation`. `report(fraction)` is called after each round.
 */
export function runHydrology(
  grid: PlanetGrid,
  elevation: Float32Array,
  params: HydrologyParams = DEFAULT_HYDROLOGY_PARAMS,
  report?: (fraction: number) => void,
): HydrologyResult {
  const elevationBase = Float32Array.from(elevation);
  const rounds = params.erosionPasses + 1;
  const distances = neighbourDistancesM(grid);
  for (let pass = 0; ; pass++) {
    const flood = floodFromOcean(grid, elevation);
    const lakes = identifyLakes(grid, elevation, flood, params.lakes);
    const flowTo = computeFlowTo(grid, elevation, flood, lakes.lakeId, distances);
    const discharge = computeDischarge(grid, flowTo, elevation, 1);
    if (pass >= params.erosionPasses) {
      report?.(1);
      return {
        elevationBase,
        lakeId: lakes.lakeId,
        lakeLevel: lakes.lakeLevel,
        lakeCount: lakes.lakeCount,
        lakeOutlet: lakes.lakeOutlet,
        flowTo,
        discharge,
        river: classifyRivers(discharge, elevation, lakes.lakeId, params.riverMinDischarge),
      };
    }
    streamPowerErode(
      grid,
      elevation,
      flowTo,
      discharge,
      lakes.lakeId,
      lakes.lakeLevel,
      flood.order,
      { k: params.erosionK, m: params.erosionM, minDischarge: params.erosionMinDischarge },
    );
    diffuseLand(grid, elevation, params.diffusionRate, params.diffusionIterations);
    report?.((pass + 1) / rounds);
  }
}
