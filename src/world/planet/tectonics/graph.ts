/**
 * Grid helpers for the tectonics stage (M3-01, rewritten in M3-01a): nearest-source distance
 * fields over the planet grid's 8-neighbour graph, and low-frequency noise evaluated on a coarse
 * face lattice. Typed arrays only, deterministic (same inputs, same operations).
 *
 * Distances are **great-circle distances to the nearest source cell** (radians), found by vector
 * propagation: every cell inherits the nearest source of a neighbour, and its distance is the true
 * angle between the two cell centres (not a path length over the 8-neighbour graph). So distance
 * contours are round instead of octagonal, and the work per cell is a few dot products (no
 * priority queue). Propagation only passes through cells of the same `region` (e.g. one plate),
 * so the nearest source is one reachable inside the region.
 */

import { cubeToSphere, faceUvToCube, type Face } from '../../../shared/cubeSphere';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';

/** Reusable scratch buffers for {@link nearestSourceDistance} (one per grid). */
export class DistanceScratch {
  /** Cell centres as Float32 (half the memory traffic; chord error ~1e-7, far below a cell). */
  readonly centers: Float32Array;
  /** Squared chord to the current nearest source. */
  readonly d2: Float64Array;
  /** FIFO ring of cells to (re)visit. */
  readonly queue: Int32Array;
  readonly inQueue: Uint8Array;

  constructor(grid: PlanetGrid) {
    const cellCount = grid.cellCount;
    this.centers = Float32Array.from(grid.centers);
    this.d2 = new Float64Array(cellCount);
    this.queue = new Int32Array(cellCount);
    this.inQueue = new Uint8Array(cellCount);
  }
}

/** Options of {@link nearestSourceDistance}. */
export interface DistanceOptions {
  /** Propagation only joins cells with equal `region` values (e.g. the same plate). */
  readonly region?: Uint8Array | null;
  /** Cells farther than this (radians) from every source stay at Infinity / -1. */
  readonly maxDistance?: number;
}

/**
 * Angle (radians) of a chord of the unit sphere, `2 asin(chord / 2)`; below 0.6 by its series
 * `chord (1 + chord^2 / 24 + 3 chord^4 / 640)` (relative error < 2e-6, no `asin`).
 */
export function chordToAngle(chord: number): number {
  if (chord < 0.6) {
    const c2 = chord * chord;
    return chord * (1 + c2 / 24 + (3 * c2 * c2) / 640);
  }
  return 2 * Math.asin(chord < 2 ? chord / 2 : 1);
}

/**
 * Distance field: `dist[c]` = great-circle angle from cell `c` to its nearest source cell
 * `source[c]` (sources: `isSource[c] !== 0`), Infinity / -1 where no source is reachable within
 * `maxDistance` through cells of the same region. Vector propagation in FIFO order (a cell is
 * revisited whenever its distance improved), so the result is deterministic; it equals the exact
 * nearest source in almost every cell and is within a fraction of a cell elsewhere (tested
 * against brute force).
 */
export function nearestSourceDistance(
  grid: PlanetGrid,
  isSource: Uint8Array,
  scratch: DistanceScratch,
  dist: Float32Array,
  source: Int32Array,
  options: DistanceOptions = {},
): void {
  const { cellCount, neighbours } = grid;
  const centers = scratch.centers;
  const region = options.region ?? null;
  const maxDistance = options.maxDistance ?? Infinity;
  const maxChord = maxDistance >= Math.PI ? Infinity : 2 * Math.sin(maxDistance / 2);
  const max2 = maxChord * maxChord;
  const { d2, queue, inQueue } = scratch;
  d2.fill(Infinity);
  source.fill(-1);
  inQueue.fill(0);
  let head = 0;
  let size = 0;
  for (let c = 0; c < cellCount; c++) {
    if (isSource[c] === 0) continue;
    d2[c] = 0;
    source[c] = c;
    queue[size++] = c;
    inQueue[c] = 1;
  }
  while (size > 0) {
    const c = queue[head] as number;
    head = head + 1 === cellCount ? 0 : head + 1;
    size--;
    inQueue[c] = 0;
    const s = source[c] as number;
    const sx = centers[3 * s] as number;
    const sy = centers[3 * s + 1] as number;
    const sz = centers[3 * s + 2] as number;
    const reg = region ? (region[c] as number) : 0;
    const base = c * 8;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[base + k] as number;
      if (d === NO_NEIGHBOUR || source[d] === s) continue;
      if (region && (region[d] as number) !== reg) continue;
      const dx = (centers[3 * d] as number) - sx;
      const dy = (centers[3 * d + 1] as number) - sy;
      const dz = (centers[3 * d + 2] as number) - sz;
      const q = dx * dx + dy * dy + dz * dz;
      if (q < (d2[d] as number) && q <= max2) {
        d2[d] = q;
        source[d] = s;
        if (inQueue[d] === 0) {
          inQueue[d] = 1;
          let tail = head + size;
          if (tail >= cellCount) tail -= cellCount;
          queue[tail] = d;
          size++;
        }
      }
    }
  }
  for (let c = 0; c < cellCount; c++) {
    const q = d2[c] as number;
    dist[c] = q === Infinity ? Infinity : chordToAngle(Math.sqrt(q));
  }
}

/**
 * Evaluates `fn` (a smooth, low-frequency function of the unit direction) on a coarse lattice of
 * `m + 1` x `m + 1` points per cube face (spherified-cube images of uv = -1 + 2a/m) and
 * interpolates it bilinearly at every cell centre of `grid` into `out[c * channels + k]`. Face
 * edge lattice points are the same 3D points on both faces, so the result is continuous across
 * faces. About (m/n)^2 of the cost of evaluating `fn` per cell; good for features several lattice
 * steps wide.
 */
export function latticeField(
  grid: PlanetGrid,
  m: number,
  channels: number,
  fn: (x: number, y: number, z: number, out: Float64Array) => void,
  out: Float32Array,
): void {
  const { n } = grid;
  const side = m + 1;
  const values = new Float64Array(side * side * channels);
  const tmp = new Float64Array(channels);
  for (let face = 0; face < 6; face++) {
    for (let b = 0; b <= m; b++) {
      for (let a = 0; a <= m; a++) {
        const p = cubeToSphere(faceUvToCube(face as Face, -1 + (2 * a) / m, -1 + (2 * b) / m));
        const l = Math.hypot(p.x, p.y, p.z);
        fn(p.x / l, p.y / l, p.z / l, tmp);
        const o = (b * side + a) * channels;
        for (let k = 0; k < channels; k++) values[o + k] = tmp[k] as number;
      }
    }
    const faceBase = face * n * n;
    for (let j = 0; j < n; j++) {
      const t = ((j + 0.5) / n) * m;
      const b0 = Math.min(m - 1, Math.floor(t));
      const ft = t - b0;
      for (let i = 0; i < n; i++) {
        const s = ((i + 0.5) / n) * m;
        const a0 = Math.min(m - 1, Math.floor(s));
        const fs = s - a0;
        const o00 = (b0 * side + a0) * channels;
        const o10 = o00 + channels;
        const o01 = o00 + side * channels;
        const o11 = o01 + channels;
        const w00 = (1 - fs) * (1 - ft);
        const w10 = fs * (1 - ft);
        const w01 = (1 - fs) * ft;
        const w11 = fs * ft;
        const dst = (faceBase + j * n + i) * channels;
        for (let k = 0; k < channels; k++) {
          out[dst + k] =
            w00 * (values[o00 + k] as number) +
            w10 * (values[o10 + k] as number) +
            w01 * (values[o01 + k] as number) +
            w11 * (values[o11 + k] as number);
        }
      }
    }
  }
}
