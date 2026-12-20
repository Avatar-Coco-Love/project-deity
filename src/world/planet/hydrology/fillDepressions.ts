/**
 * Depression filling by priority-flood (Barnes, Lehman & Mulla 2014), seeded from the coast.
 *
 * Every land cell gets its **spill level** `filled[c]`: the lowest water surface at which water
 * standing on the cell can escape to the ocean (the minimax of elevation over all paths to the
 * ocean). `filled[c] > elevation[c]` means the cell lies in a closed depression (a lake or pit);
 * adjacent submerged cells always share one level, so each depression fills flat. Ocean cells
 * (`elevation < 0`) have `filled = 0` (sea level).
 *
 * The flood also records, per land cell, the cell that reached it (`parent`): following parents
 * never climbs in `filled` and ends at the ocean, which routes water across flats and through
 * lakes to their outlet. `order` lists land cells in pop order, i.e. non-decreasing `filled` with
 * every parent before its children.
 */

import type { PlanetGrid } from '../../planetGrid';
import { CellMinHeap } from './minHeap';

export interface FloodResult {
  /** Spill level per cell (normalized elevation); 0 for ocean cells. */
  readonly filled: Float64Array;
  /** Cell that flooded each land cell; -1 for ocean cells and the sink of an ocean-less planet. */
  readonly parent: Int32Array;
  /** Land cells in flood (pop) order: downstream before upstream along `parent`. */
  readonly order: Int32Array;
}

/** True for ocean cells: normalized elevation below sea level 0. */
export function isOcean(elevation: ArrayLike<number>, cell: number): boolean {
  return (elevation[cell] as number) < 0;
}

/**
 * Priority-flood over `elevation` (normalized, sea level 0). Seeds: every ocean cell next to land,
 * at level 0. A planet with no ocean cell uses its lowest cell as the single sink. O(N log N),
 * no per-cell allocation.
 */
export function floodFromOcean(grid: PlanetGrid, elevation: ArrayLike<number>): FloodResult {
  const { cellCount, neighbours } = grid;
  const filled = new Float64Array(cellCount);
  const parent = new Int32Array(cellCount).fill(-1);
  const closed = new Uint8Array(cellCount);
  const heap = new CellMinHeap(cellCount);
  let landCount = 0;

  let anyOcean = false;
  for (let c = 0; c < cellCount; c++) {
    if ((elevation[c] as number) < 0) {
      anyOcean = true;
      closed[c] = 1;
    } else landCount++;
  }
  if (anyOcean) {
    for (let c = 0; c < cellCount; c++) {
      if (!closed[c]) continue;
      for (let k = 0; k < 8; k++) {
        const nb = neighbours[c * 8 + k] as number;
        if (nb >= 0 && (elevation[nb] as number) >= 0) {
          heap.push(c, 0);
          break;
        }
      }
    }
  } else {
    let low = 0;
    for (let c = 1; c < cellCount; c++) {
      if ((elevation[c] as number) < (elevation[low] as number)) low = c;
    }
    closed[low] = 1;
    filled[low] = elevation[low] as number;
    heap.push(low, filled[low] as number);
  }

  const order = new Int32Array(landCount);
  let o = 0;
  while (heap.size > 0) {
    const c = heap.pop();
    const level = filled[c] as number;
    if ((elevation[c] as number) >= 0) order[o++] = c;
    for (let k = 0; k < 8; k++) {
      const nb = neighbours[c * 8 + k] as number;
      if (nb < 0 || closed[nb]) continue;
      closed[nb] = 1;
      const e = elevation[nb] as number;
      const f = e > level ? e : level;
      filled[nb] = f;
      parent[nb] = c;
      heap.push(nb, f);
    }
  }
  if (o !== landCount) throw new Error(`priority-flood reached ${o} of ${landCount} land cells`);
  return { filled, parent, order };
}
