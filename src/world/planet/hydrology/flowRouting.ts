/**
 * Flow direction (D8 steepest descent with true slopes) and a topological order of the drainage
 * graph.
 */

import type { PlanetGrid } from '../../planetGrid';
import type { FloodResult } from './fillDepressions';
import { neighbourDistancesM } from './geometry';
import { NO_LAKE } from './lakes';

/** `flowTo` value of cells that do not drain anywhere: ocean cells (and an ocean-less sink). */
export const NO_FLOW = -1;

/**
 * Receiver of every cell. Land outside lakes drains to the neighbour of steepest descent on the
 * spill surface `flood.filled` (ocean = sea level 0), slope = height drop / great-circle distance
 * between cell centers (both in metres, so the ratio is exact; the elevation-to-metres factor
 * does not change the choice). Cells with no strictly lower neighbour (flats, filled pits) and
 * lake cells follow their flood parent, which leads through the lake to its outlet. Ocean cells
 * get {@link NO_FLOW}; coastal land points at an ocean cell (its river mouth).
 *
 * Every edge goes to a cell earlier in `flood.order` (strictly lower spill level, or the parent),
 * so the graph has no cycles and every chain ends at the ocean.
 *
 * `distances` (from `neighbourDistancesM(grid)`) may be passed to reuse it across calls.
 */
export function computeFlowTo(
  grid: PlanetGrid,
  elevation: ArrayLike<number>,
  flood: FloodResult,
  lakeId: Int32Array,
  distances: Float64Array = neighbourDistancesM(grid),
): Int32Array {
  const { cellCount, neighbours } = grid;
  const { filled, parent } = flood;
  const flowTo = new Int32Array(cellCount).fill(NO_FLOW);
  for (let c = 0; c < cellCount; c++) {
    if ((elevation[c] as number) < 0) continue;
    if (lakeId[c] !== NO_LAKE) {
      flowTo[c] = parent[c] as number;
      continue;
    }
    const h = filled[c] as number;
    let best = -1;
    let bestSlope = 0;
    for (let k = 0; k < 8; k++) {
      const nb = neighbours[c * 8 + k] as number;
      if (nb < 0) continue;
      const drop = h - (filled[nb] as number);
      if (!(drop > 0)) continue;
      const slope = drop / (distances[c * 8 + k] as number);
      if (slope > bestSlope) {
        bestSlope = slope;
        best = nb;
      }
    }
    flowTo[c] = best >= 0 ? best : (parent[c] as number);
  }
  return flowTo;
}

/**
 * All cells ordered upstream-first along `flowTo` (every cell before its receiver), by Kahn's
 * algorithm on in-degrees. O(N). Throws if `flowTo` has a cycle.
 */
export function upstreamOrder(flowTo: Int32Array): Int32Array {
  const n = flowTo.length;
  const indeg = new Int32Array(n);
  for (let c = 0; c < n; c++) {
    const r = flowTo[c] as number;
    if (r >= 0) indeg[r] = (indeg[r] as number) + 1;
  }
  const order = new Int32Array(n);
  let tail = 0;
  for (let c = 0; c < n; c++) if (indeg[c] === 0) order[tail++] = c;
  for (let head = 0; head < tail; head++) {
    const r = flowTo[order[head] as number] as number;
    if (r >= 0) {
      const d = (indeg[r] as number) - 1;
      indeg[r] = d;
      if (d === 0) order[tail++] = r;
    }
  }
  if (tail !== n) throw new Error(`flowTo has a cycle (${n - tail} cells never drain)`);
  return order;
}
