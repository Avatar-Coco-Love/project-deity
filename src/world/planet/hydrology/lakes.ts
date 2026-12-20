/**
 * Lakes from the priority-flood spill levels: connected groups of submerged land cells
 * (`filled > elevation`), each with one flat water level and an outlet. Depressions that are too
 * small or too shallow to read as lakes are filled as land instead (their elevation is raised to
 * the spill level, leaving a flat that drains along the flood parents).
 */

import { elevationToMetres } from '../../../shared/scale';
import type { PlanetGrid } from '../../planetGrid';
import type { FloodResult } from './fillDepressions';
import { M2_PER_SR } from './geometry';

/** Smallest lake surface kept, in m^2 (~4 cells at n = 128); smaller pits are filled as land. */
export const LAKE_MIN_AREA_M2 = 20_000;
/** Smallest maximum depth kept, in metres; shallower depressions are filled as land. */
export const LAKE_MIN_DEPTH_M = 2;

/** `lakeId` value of cells that are not lake. */
export const NO_LAKE = -1;

export interface LakeThresholds {
  readonly minAreaM2: number;
  readonly minDepthM: number;
}

export const DEFAULT_LAKE_THRESHOLDS: LakeThresholds = {
  minAreaM2: LAKE_MIN_AREA_M2,
  minDepthM: LAKE_MIN_DEPTH_M,
};

export interface LakeResult {
  /** Lake index per cell (0..lakeCount-1, numbered in flood order), {@link NO_LAKE} elsewhere. */
  readonly lakeId: Int32Array;
  /** Water surface (normalized elevation) of lake cells; NaN elsewhere. */
  readonly lakeLevel: Float32Array;
  readonly lakeCount: number;
  /** Per lake: the spill cell the lake drains through (a land cell at the lake level, or ocean). */
  readonly lakeOutlet: Int32Array;
  /** Cells raised to their spill level because their depression was below the thresholds. */
  readonly pitCellsFilled: number;
}

/**
 * Labels lakes and fills small depressions **in place** in `elevation` (raised to `filled`).
 * `flood` must have been computed from this `elevation`. Lakes are numbered by the flood order of
 * their first cell, so ids are deterministic.
 */
export function identifyLakes(
  grid: PlanetGrid,
  elevation: Float32Array,
  flood: FloodResult,
  thresholds: LakeThresholds = DEFAULT_LAKE_THRESHOLDS,
): LakeResult {
  const { cellCount, neighbours, areas } = grid;
  const { filled, parent, order } = flood;
  const lakeId = new Int32Array(cellCount).fill(NO_LAKE);
  const lakeLevel = new Float32Array(cellCount).fill(Number.NaN);
  const visited = new Uint8Array(cellCount);
  const stack = new Int32Array(cellCount);
  const members = new Int32Array(cellCount);
  const outlets: number[] = [];
  let lakeCount = 0;
  let pitCellsFilled = 0;

  for (let o = 0; o < order.length; o++) {
    const start = order[o] as number;
    if (visited[start] || !((filled[start] as number) > (elevation[start] as number))) continue;
    // Flood-fill the connected submerged region (all at one level, see fillDepressions.ts).
    const level = filled[start] as number;
    let sp = 0;
    let count = 0;
    let areaSr = 0;
    let maxDepth = 0;
    stack[sp++] = start;
    visited[start] = 1;
    while (sp > 0) {
      const c = stack[--sp] as number;
      members[count++] = c;
      areaSr += areas[c] as number;
      const d = level - (elevation[c] as number);
      if (d > maxDepth) maxDepth = d;
      for (let k = 0; k < 8; k++) {
        const nb = neighbours[c * 8 + k] as number;
        if (nb < 0 || visited[nb]) continue;
        if ((filled[nb] as number) > (elevation[nb] as number)) {
          visited[nb] = 1;
          stack[sp++] = nb;
        }
      }
    }
    const keep =
      areaSr * M2_PER_SR >= thresholds.minAreaM2 &&
      elevationToMetres(maxDepth) >= thresholds.minDepthM;
    if (keep) {
      const id = lakeCount++;
      for (let m = 0; m < count; m++) {
        const c = members[m] as number;
        lakeId[c] = id;
        lakeLevel[c] = level;
      }
      // `start` is the lake's first cell in flood order, so its parent is the spill cell.
      outlets.push(parent[start] as number);
    } else {
      for (let m = 0; m < count; m++) elevation[members[m] as number] = level;
      pitCellsFilled += count;
    }
  }
  return { lakeId, lakeLevel, lakeCount, lakeOutlet: Int32Array.from(outlets), pitCellsFilled };
}
