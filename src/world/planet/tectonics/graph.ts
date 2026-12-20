/**
 * Graph helpers for the tectonics stage: neighbour angles and shortest-path region growth over
 * the planet grid's 8-neighbour graph (edge length = great-circle angle between cell centres, in
 * radians, so distances are resolution independent). Typed arrays only, deterministic (same
 * inputs, same operations).
 *
 * Shortest paths use Dial's bucket queue instead of a binary heap: with bucket width <= the
 * smallest edge weight, relaxing an edge always lands in a later bucket, so every cell popped
 * from the current bucket is final (exact Dijkstra), at O(1) per push.
 */

import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';

/** Neighbour angles and the smallest one. */
export interface NeighbourAngles {
  /** Great-circle angle (radians) per neighbour slot (`[cell * 8 + k]`, 0 for no neighbour). */
  readonly angles: Float64Array;
  /** Smallest angle over all slots. */
  readonly min: number;
}

/**
 * Angles between neighbouring cell centres: `2 asin(chord / 2)` from the chord, to < 1e-9 relative
 * for the grid's sub-0.1 rad steps via its series `chord (1 + chord^2 / 24 + 3 chord^4 / 640)`.
 */
export function neighbourAngles(grid: PlanetGrid): NeighbourAngles {
  const { cellCount, centers, neighbours } = grid;
  const angles = new Float64Array(cellCount * 8);
  let min = Infinity;
  for (let c = 0; c < cellCount; c++) {
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d === NO_NEIGHBOUR) continue;
      const dx = x - (centers[3 * d] as number);
      const dy = y - (centers[3 * d + 1] as number);
      const dz = z - (centers[3 * d + 2] as number);
      const ch = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const a =
        ch < 0.1
          ? ch * (1 + (ch * ch) / 24 + (3 * ch * ch * ch * ch) / 640)
          : 2 * Math.asin(ch / 2);
      angles[c * 8 + k] = a;
      if (a < min) min = a;
    }
  }
  return { angles, min };
}

/** Reusable bucket-queue storage (grows on demand). */
export class BucketQueue {
  heads = new Int32Array(1024);
  next: Int32Array;
  cells: Int32Array;
  keys: Float64Array;

  constructor(capacity: number) {
    const cap = Math.max(16, capacity);
    this.next = new Int32Array(cap);
    this.cells = new Int32Array(cap);
    this.keys = new Float64Array(cap);
  }

  growEntries(): void {
    const cap = this.cells.length * 2;
    const n = new Int32Array(cap);
    n.set(this.next);
    this.next = n;
    const c = new Int32Array(cap);
    c.set(this.cells);
    this.cells = c;
    const k = new Float64Array(cap);
    k.set(this.keys);
    this.keys = k;
  }

  growHeads(min: number): void {
    let cap = this.heads.length;
    while (cap <= min) cap *= 2;
    const h = new Int32Array(cap).fill(-1);
    h.set(this.heads);
    this.heads = h;
  }
}

/** Options of {@link growRegions}. */
export interface GrowOptions {
  /** Per-target-cell cost multiplier (> 0); default 1. */
  readonly cellCost?: Float32Array | null;
  /** Per-label cost multiplier (> 0), indexed by label; default 1. */
  readonly labelCost?: Float64Array | null;
  /** Edges only join cells with equal `region` values (e.g. the same plate). */
  readonly region?: Uint8Array | null;
  /** Stop expanding beyond this distance (cells farther stay at Infinity / -1). */
  readonly maxDistance?: number;
}

/**
 * Shortest-path growth from labelled sources: `dist[c]` = least path cost from any source,
 * `label[c]` = the label of that source (labels propagate along the path), Infinity / -1 where
 * unreachable. Sources are the cells with `sourceLabel[c] >= 0`. Edge cost =
 * `angle x cellCost[target] x labelCost[label]`. Every labelled region is connected through
 * cells of the same label (each cell is reached from a finished cell with its label).
 */
export function growRegions(
  grid: PlanetGrid,
  na: NeighbourAngles,
  sourceLabel: Int32Array,
  queue: BucketQueue,
  dist: Float64Array,
  label: Int32Array,
  options: GrowOptions = {},
): void {
  const { cellCount, neighbours } = grid;
  const { angles } = na;
  const cellCost = options.cellCost ?? null;
  const labelCost = options.labelCost ?? null;
  const region = options.region ?? null;
  const maxDistance = options.maxDistance ?? Infinity;
  let minCost = 1;
  if (cellCost)
    for (let c = 0; c < cellCount; c++) minCost = Math.min(minCost, cellCost[c] as number);
  let minLabel = 1;
  if (labelCost)
    for (let i = 0; i < labelCost.length; i++)
      minLabel = Math.min(minLabel, labelCost[i] as number);
  // Slightly below the smallest possible edge weight, so rounding never puts a relaxed cell in
  // the current bucket.
  const width = na.min * minCost * minLabel * (1 - 1e-9);
  const inv = 1 / width;
  dist.fill(Infinity);
  label.fill(-1);
  queue.heads.fill(-1);
  let size = 0;
  let maxBucket = 0;
  const push = (cell: number, key: number): void => {
    if (size === queue.cells.length) queue.growEntries();
    const b = Math.floor(key * inv);
    if (b >= queue.heads.length) queue.growHeads(b);
    if (b > maxBucket) maxBucket = b;
    queue.cells[size] = cell;
    queue.keys[size] = key;
    queue.next[size] = queue.heads[b] as number;
    queue.heads[b] = size;
    size++;
  };
  for (let c = 0; c < cellCount; c++) {
    const l = sourceLabel[c] as number;
    if (l < 0) continue;
    dist[c] = 0;
    label[c] = l;
    push(c, 0);
  }
  for (let b = 0; b <= maxBucket; b++) {
    // Entries pushed while draining always land in later buckets.
    let e = queue.heads[b] as number;
    while (e >= 0) {
      const c = queue.cells[e] as number;
      const key = queue.keys[e] as number;
      e = queue.next[e] as number;
      if (key !== (dist[c] as number)) continue;
      const l = label[c] as number;
      const lc = labelCost ? (labelCost[l] as number) : 1;
      const reg = region ? (region[c] as number) : 0;
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d === NO_NEIGHBOUR) continue;
        if (region && (region[d] as number) !== reg) continue;
        let w = (angles[c * 8 + k] as number) * lc;
        if (cellCost) w *= cellCost[d] as number;
        const nd = key + w;
        if (nd < (dist[d] as number) && nd <= maxDistance) {
          dist[d] = nd;
          label[d] = l;
          push(d, nd);
        }
      }
    }
  }
}

/**
 * Multi-source distance (radians): sources are the cells with `isSource[c] !== 0`, and
 * `source[c]` is the nearest source cell. With `region`, paths stay within one region.
 */
export function multiSourceDistance(
  grid: PlanetGrid,
  na: NeighbourAngles,
  isSource: Uint8Array,
  queue: BucketQueue,
  dist: Float64Array,
  source: Int32Array,
  options: Omit<GrowOptions, 'cellCost' | 'labelCost'> = {},
): void {
  const labels = source;
  for (let c = 0; c < grid.cellCount; c++) labels[c] = isSource[c] !== 0 ? c : -1;
  // growRegions resets `label` before reading sources: pass a copy of the source labels.
  growRegions(grid, na, labels.slice(), queue, dist, source, options);
}
