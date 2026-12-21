/**
 * Steady-state transport of a quantity along the wind (M3-12: semi-Lagrangian upwind stencil).
 * Each cell's value is an affine function of the value at its **upwind point**, the point where
 * the ray against the wind crosses the segment between the two neighbours that bracket the
 * upwind direction, interpolated linearly between them:
 * `m[c] = a[c] * (w0[c] m[up0[c]] + (1 - w0[c]) m[up1[c]]) + b[c]` (decay / rain-out in `a`,
 * sources such as ocean evaporation in `b`).
 *
 * Until M3-12 every cell pointed at its single most-upwind neighbour (8 directions in the cell's
 * own face frame), so moisture travelled in lanes along the face's grid lines, up to 22.5 degrees
 * off the wind, and the lanes of two faces met at a face edge: a straight desert / grassland
 * boundary along the PY / PX edge on seed deity. The interpolated stencil follows the wind's
 * direction on average whatever the grid orientation.
 *
 * The system is solved by Gauss-Seidel sweeps in a downwind order (a topological order of the
 * stencil graph; where zonal winds close it into loops, one cell per remaining cycle is taken
 * early and reads its upwind values from the previous sweep), until the largest change is
 * below `TRANSPORT_TOLERANCE` (relative) or after `TRANSPORT_MAX_SWEEPS`. A loop around the
 * planet decays by the rain-out and ocean relaxation over its length, so few sweeps are needed.
 * See docs/ARCHITECTURE.md, "Climate".
 */

import { localEastNorth } from '../../../shared/cubeSphere';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';

/** Upper limit on Gauss-Seidel sweeps (each sweep carries a value once around a loop). */
export const TRANSPORT_MAX_SWEEPS = 24;
/** Sweeps stop when the largest change is below this fraction of the largest value. */
export const TRANSPORT_TOLERANCE = 1e-6;
/** Buckets of the counting sort by `UpwindStencil.key` (cycle-cutting order). */
const KEY_BUCKETS = 4096;

/**
 * Upwind stencil of every cell: the two neighbours bracketing the upwind direction (`up0`,
 * `up1`, equal where the wind points straight at one neighbour, both the cell itself where calm),
 * the weight `w0` of `up0` (`1 - w0` for `up1`), and the distance to the upwind point (m).
 */
export interface UpwindStencil {
  readonly up0: Int32Array;
  readonly up1: Int32Array;
  readonly w0: Float64Array;
  readonly stepM: Float64Array;
  /**
   * Pseudo-longitude in [-2, 2] (monotone in the longitude, without trigonometry) counted along
   * the cell's zonal wind (negated where it blows west): the order in which loops are cut (see
   * {@link solveTransport}).
   */
  readonly key: Float64Array;
}

export function createUpwindStencil(cellCount: number): UpwindStencil {
  return {
    up0: new Int32Array(cellCount),
    up1: new Int32Array(cellCount),
    w0: new Float64Array(cellCount),
    stepM: new Float64Array(cellCount),
    key: new Float64Array(cellCount),
  };
}

/** Scratch buffers for {@link solveTransport}, reusable across calls of the same size. */
export interface TransportScratch {
  /** Downwind order of the cells. */
  readonly order: Int32Array;
  /** Pending upwind dependencies per cell (order construction). */
  readonly pending: Uint8Array;
  /** Downwind edges in CSR form (offsets, targets). */
  readonly offsets: Int32Array;
  readonly targets: Int32Array;
  /** Cells sorted by the stencil's `key` (cycle cutting), and the bucket offsets for it. */
  readonly byKey: Int32Array;
  readonly buckets: Int32Array;
}

export function createTransportScratch(cellCount: number): TransportScratch {
  return {
    order: new Int32Array(cellCount),
    pending: new Uint8Array(cellCount),
    offsets: new Int32Array(cellCount + 1),
    targets: new Int32Array(2 * cellCount),
    byKey: new Int32Array(cellCount),
    buckets: new Int32Array(KEY_BUCKETS + 1),
  };
}

/**
 * Wind-independent part of {@link upwindStencil} for a grid (computed once, reused for every
 * season): each neighbour's offset in the cell's (east, north) tangent frame and its inverse
 * length, and the cell's pseudo-longitude. ~8 MiB at n = 128 (transient).
 */
export interface UpwindGeometry {
  readonly neighbours: Int32Array;
  /** Neighbour offset (chord, unit sphere) toward east / north; slot `c * 8 + k`. */
  readonly offE: Float32Array;
  readonly offN: Float32Array;
  /** 1 / offset length (0 for a missing neighbour). */
  readonly invLen: Float32Array;
  /** Pseudo-longitude in [-2, 2], monotone in the longitude (no trigonometry). */
  readonly lon: Float32Array;
}

export function createUpwindGeometry(grid: PlanetGrid): UpwindGeometry {
  const { centers, neighbours, cellCount } = grid;
  const offE = new Float32Array(8 * cellCount);
  const offN = new Float32Array(8 * cellCount);
  const invLen = new Float32Array(8 * cellCount);
  const lon = new Float32Array(cellCount);
  const basis = new Float64Array(6);
  for (let c = 0; c < cellCount; c++) {
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    // Local east / north (shared with coast wave exposure; until M3-12 north's X / Z had the
    // wrong sign, scaling the north component of a neighbour offset by cos(2 lat) / cos(lat)).
    localEastNorth(x, y, z, basis);
    const ex = basis[0] as number;
    const ez = basis[2] as number;
    const nx = basis[3] as number;
    const ny = basis[4] as number;
    const nz = basis[5] as number;
    // ex = z / |(x, z)| (1 at the poles, where this gives 0).
    lon[c] = x >= 0 ? 1 - ex : ex - 1;
    for (let k = 0; k < 8; k++) {
      const m = neighbours[c * 8 + k] as number;
      if (m === NO_NEIGHBOUR) continue;
      const dx = (centers[3 * m] as number) - x;
      const dy = (centers[3 * m + 1] as number) - y;
      const dz = (centers[3 * m + 2] as number) - z;
      const pe = dx * ex + dz * ez; // east has no y component
      const pn = dx * nx + dy * ny + dz * nz;
      offE[c * 8 + k] = pe;
      offN[c * 8 + k] = pn;
      invLen[c * 8 + k] = 1 / Math.sqrt(pe * pe + pn * pn);
    }
  }
  return { neighbours, offE, offN, invLen, lon };
}

/**
 * Upwind stencil of every cell for the wind `east` / `north` (m/s, tangent components), on the
 * sphere of radius `radiusM`. The upwind direction (opposite to the wind) is compared with the
 * tangent-plane directions of the cell's neighbours (true geometry, so it is the same on every
 * face); the two neighbours `p`, `q` adjacent in angle around it are combined as `s p + t q`
 * (s, t >= 0) along the upwind direction, and the upwind point is where that ray crosses the
 * segment `p q`: weights `s / (s + t)`, `t / (s + t)`, distance its length. Writes `out`.
 */
export function upwindStencil(
  geometry: UpwindGeometry,
  east: Float32Array,
  north: Float32Array,
  radiusM: number,
  out: UpwindStencil,
): void {
  const { neighbours, offE, offN, invLen, lon } = geometry;
  const { up0, up1, w0, stepM, key } = out;
  const cellCount = lon.length;
  for (let c = 0; c < cellCount; c++) {
    // Upwind direction (opposite to the wind) in the (east, north) tangent frame.
    const ue = -(east[c] as number);
    const un = -(north[c] as number);
    key[c] = ue > 0 ? -(lon[c] as number) : (lon[c] as number);
    up0[c] = c;
    up1[c] = c;
    w0[c] = 1;
    stepM[c] = 0;
    const u2 = ue * ue + un * un;
    if (u2 <= 1e-12) continue;
    const invU = 1 / Math.sqrt(u2);
    // Closest neighbour direction on each side of the upwind direction (left = counter-clockwise)
    // by the key 1 - cos(angle) in [0, 2].
    let left = -1;
    let right = -1;
    let leftKey = Infinity;
    let rightKey = Infinity;
    let le = 0;
    let ln = 0;
    let re = 0;
    let rn = 0;
    for (let k = 0; k < 8; k++) {
      const slot = c * 8 + k;
      const m = neighbours[slot] as number;
      if (m === NO_NEIGHBOUR) continue;
      const pe = offE[slot] as number;
      const pn = offN[slot] as number;
      const cross = ue * pn - un * pe; // > 0: neighbour counter-clockwise of the upwind direction
      const angleKey = 1 - (ue * pe + un * pn) * invU * (invLen[slot] as number);
      if (cross >= 0) {
        if (angleKey < leftKey) {
          leftKey = angleKey;
          left = m;
          le = pe;
          ln = pn;
        }
      } else if (angleKey < rightKey) {
        rightKey = angleKey;
        right = m;
        re = pe;
        rn = pn;
      }
    }
    if (left < 0 || right < 0 || leftKey >= 1 || rightKey >= 1) {
      // No bracketing pair within 90 degrees on both sides: take the closer neighbour alone.
      const m = leftKey <= rightKey ? left : right;
      const pe = leftKey <= rightKey ? le : re;
      const pn = leftKey <= rightKey ? ln : rn;
      if (m < 0) continue;
      up0[c] = m;
      up1[c] = m;
      stepM[c] = Math.sqrt(pe * pe + pn * pn) * radiusM;
      continue;
    }
    // Solve s (le, ln) + t (re, rn) = (ue, un) for s, t >= 0.
    const det = le * rn - ln * re;
    let s = (ue * rn - un * re) / det;
    let t = (le * un - ln * ue) / det;
    if (!(s >= 0)) s = 0;
    if (!(t >= 0)) t = 0;
    const sum = s + t;
    const ws = sum > 0 ? s / sum : 0.5;
    const pe = ws * le + (1 - ws) * re;
    const pn = ws * ln + (1 - ws) * rn;
    up0[c] = left;
    up1[c] = right;
    w0[c] = ws;
    stepM[c] = Math.sqrt(pe * pe + pn * pn) * radiusM;
  }
}

/** Fills `scratch.order` with a downwind order of the stencil graph (see the file header). */
function downwindOrder(stencil: UpwindStencil, scratch: TransportScratch): void {
  const { up0, up1, w0 } = stencil;
  const n = up0.length;
  const { order, pending, offsets, targets } = scratch;
  offsets.fill(0);
  pending.fill(0);
  // Count downwind edges (u -> c) of the upwind points with a nonzero weight.
  for (let c = 0; c < n; c++) {
    const u0 = up0[c] as number;
    const u1 = up1[c] as number;
    const wa = w0[c] as number;
    if (u0 !== c && wa > 0) {
      offsets[u0 + 1] = (offsets[u0 + 1] as number) + 1;
      pending[c] = (pending[c] as number) + 1;
    }
    if (u1 !== c && u1 !== u0 && wa < 1) {
      offsets[u1 + 1] = (offsets[u1 + 1] as number) + 1;
      pending[c] = (pending[c] as number) + 1;
    }
  }
  for (let c = 0; c < n; c++) offsets[c + 1] = (offsets[c + 1] as number) + (offsets[c] as number);
  // Fill (reusing `order` as the per-source write cursor).
  for (let c = 0; c < n; c++) order[c] = offsets[c] as number;
  for (let c = 0; c < n; c++) {
    const u0 = up0[c] as number;
    const u1 = up1[c] as number;
    const wa = w0[c] as number;
    if (u0 !== c && wa > 0) {
      const o = order[u0] as number;
      targets[o] = c;
      order[u0] = o + 1;
    }
    if (u1 !== c && u1 !== u0 && wa < 1) {
      const o = order[u1] as number;
      targets[o] = c;
      order[u1] = o + 1;
    }
  }
  // Cells by their key (counting sort into KEY_BUCKETS, index order within a bucket): the cycle
  // cutting order below.
  const { byKey, buckets } = scratch;
  const { key } = stencil;
  buckets.fill(0);
  const scale = KEY_BUCKETS / 4; // keys in [-2, 2]
  for (let c = 0; c < n; c++) {
    const q = Math.min(KEY_BUCKETS - 1, Math.max(0, Math.floor(((key[c] as number) + 2) * scale)));
    buckets[q + 1] = (buckets[q + 1] as number) + 1;
  }
  for (let q = 0; q < KEY_BUCKETS; q++) {
    buckets[q + 1] = (buckets[q + 1] as number) + (buckets[q] as number);
  }
  for (let c = 0; c < n; c++) {
    const q = Math.min(KEY_BUCKETS - 1, Math.max(0, Math.floor(((key[c] as number) + 2) * scale)));
    const o = buckets[q] as number;
    byKey[o] = c;
    buckets[q] = o + 1;
  }
  // Kahn's algorithm with `order` as the FIFO queue. When it runs dry (the rest is cyclic: zonal
  // winds close every latitude band into a loop), the unplaced cell with the smallest key is
  // placed anyway and reads its missing upwind values from the previous sweep. The key is the
  // longitude counted along the cell's zonal wind, so the cuts line up across each band at the
  // antimeridian (where the key wraps) instead of being scattered through it.
  // `pending` = PLACED marks placed cells.
  const PLACED = 255;
  let head = 0;
  let tail = 0;
  for (let c = 0; c < n; c++) {
    if (pending[c] === 0) {
      order[tail++] = c;
      pending[c] = PLACED;
    }
  }
  let scan = 0;
  while (tail < n) {
    if (head === tail) {
      while (pending[byKey[scan] as number] === PLACED) scan++;
      const forced = byKey[scan] as number;
      order[tail++] = forced;
      pending[forced] = PLACED;
    }
    const u = order[head++] as number;
    for (let e = offsets[u] as number, end = offsets[u + 1] as number; e < end; e++) {
      const c = targets[e] as number;
      const p = pending[c] as number;
      if (p === PLACED) continue;
      if (p <= 1) {
        order[tail++] = c;
        pending[c] = PLACED;
      } else {
        pending[c] = p - 1;
      }
    }
  }
}

/**
 * Solves `out[c] = a[c] * (w0 out[up0] + (1 - w0) out[up1]) + b[c]` for all cells (`a` in
 * [0, 1]). `a`, `b` and the stencil are not modified. Allocation-free with a `scratch` of
 * matching size. Returns the number of sweeps used.
 */
export function solveTransport(
  stencil: UpwindStencil,
  a: Float64Array,
  b: Float64Array,
  out: Float64Array,
  scratch: TransportScratch = createTransportScratch(stencil.up0.length),
): number {
  const { up0, up1, w0 } = stencil;
  const n = up0.length;
  downwindOrder(stencil, scratch);
  const { order, offsets, targets } = scratch;
  // Flags per cell: DONE (computed in the first sweep), LAGGED (reads an upwind value the first
  // sweep had not computed yet, i.e. a loop cut), DIRTY (an upwind value changed this sweep).
  const flags = scratch.pending;
  const DONE = 1;
  const LAGGED = 2;
  const DIRTY = 4;
  flags.fill(0);
  out.fill(0);
  // First sweep: every cell, in downwind order (exact except at the loop cuts).
  let maxValue = 0;
  for (let k = 0; k < n; k++) {
    const c = order[k] as number;
    const u0 = up0[c] as number;
    const u1 = up1[c] as number;
    const wa = w0[c] as number;
    if ((u0 !== c && wa > 0 && flags[u0] === 0) || (u1 !== c && wa < 1 && flags[u1] === 0)) {
      flags[c] = DONE | LAGGED;
    } else {
      flags[c] = DONE;
    }
    const v =
      (a[c] as number) * (wa * (out[u0] as number) + (1 - wa) * (out[u1] as number)) +
      (b[c] as number);
    if (v > maxValue) maxValue = v;
    out[c] = v;
  }
  // Further sweeps carry the values across the cuts: only the cut cells and the cells downwind
  // of a change larger than the tolerance are recomputed, so they cost little once the change
  // has decayed (over the ocean within a few cells).
  const tol = TRANSPORT_TOLERANCE * maxValue;
  let sweeps = 1;
  let changed = true;
  while (changed && sweeps < TRANSPORT_MAX_SWEEPS) {
    sweeps++;
    changed = false;
    for (let k = 0; k < n; k++) {
      const c = order[k] as number;
      const f = flags[c] as number;
      if ((f & (LAGGED | DIRTY)) === 0) continue;
      flags[c] = f & ~DIRTY;
      const wa = w0[c] as number;
      const v =
        (a[c] as number) *
          (wa * (out[up0[c] as number] as number) + (1 - wa) * (out[up1[c] as number] as number)) +
        (b[c] as number);
      if (Math.abs(v - (out[c] as number)) > tol) {
        changed = true;
        for (let e = offsets[c] as number, end = offsets[c + 1] as number; e < end; e++) {
          const t = targets[e] as number;
          flags[t] = (flags[t] as number) | DIRTY;
        }
      }
      out[c] = v;
    }
  }
  return sweeps;
}

/** A per-cell value interpolated at cell `c`'s upwind point. */
export function upwindValue(stencil: UpwindStencil, values: ArrayLike<number>, c: number): number {
  const wa = stencil.w0[c] as number;
  return (
    wa * (values[stencil.up0[c] as number] as number) +
    (1 - wa) * (values[stencil.up1[c] as number] as number)
  );
}
