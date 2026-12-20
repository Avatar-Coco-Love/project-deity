/**
 * Plate boundaries (M3-01): relative motion across every pair of neighbouring cells on different
 * plates, and a per-cell classification (convergent / divergent / transform) with the relative
 * speed. Pure, deterministic.
 */

import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
import type { Plate } from './plates';
import { plateVelocity } from './plates';

/** `boundary` field values. */
export const BoundaryType = {
  None: 0,
  Convergent: 1,
  Divergent: 2,
  Transform: 3,
} as const;
export type BoundaryType = (typeof BoundaryType)[keyof typeof BoundaryType];

/** Display names, indexed by {@link BoundaryType}. */
export const BOUNDARY_NAMES: readonly string[] = ['none', 'convergent', 'divergent', 'transform'];

/** Relative motion across one boundary pair (both values are symmetric in the pair). */
export interface PairMotion {
  /** Closing speed (cm/yr): > 0 the plates converge, < 0 they separate. */
  closing: number;
  /** Speed along the boundary (cm/yr, >= 0). */
  shear: number;
}

const va = new Float64Array(3);
const vb = new Float64Array(3);

/**
 * Relative motion of the plates of cells `c` and `d` across their shared edge, evaluated at the
 * normalized midpoint of the two centres with the boundary normal pointing from one centre to the
 * other. Computed in a canonical order (lower cell index first), so `(c, d)` and `(d, c)` give
 * bit-identical results.
 */
export function pairMotion(
  grid: PlanetGrid,
  plates: readonly Plate[],
  plateId: Uint8Array,
  c: number,
  d: number,
  out: PairMotion,
): PairMotion {
  const lo = c < d ? c : d;
  const hi = c < d ? d : c;
  const ctr = grid.centers;
  const ax = ctr[3 * lo] as number;
  const ay = ctr[3 * lo + 1] as number;
  const az = ctr[3 * lo + 2] as number;
  const bx = ctr[3 * hi] as number;
  const by = ctr[3 * hi + 1] as number;
  const bz = ctr[3 * hi + 2] as number;
  let mx = ax + bx;
  let my = ay + by;
  let mz = az + bz;
  const ml = Math.hypot(mx, my, mz);
  mx /= ml;
  my /= ml;
  mz /= ml;
  // Boundary normal: lo -> hi, projected onto the tangent plane at the midpoint.
  let nx = bx - ax;
  let ny = by - ay;
  let nz = bz - az;
  const dn = nx * mx + ny * my + nz * mz;
  nx -= dn * mx;
  ny -= dn * my;
  nz -= dn * mz;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  plateVelocity(plates[plateId[lo] as number] as Plate, mx, my, mz, va);
  plateVelocity(plates[plateId[hi] as number] as Plate, mx, my, mz, vb);
  const rx = (va[0] as number) - (vb[0] as number);
  const ry = (va[1] as number) - (vb[1] as number);
  const rz = (va[2] as number) - (vb[2] as number);
  const closing = rx * nx + ry * ny + rz * nz;
  out.closing = closing;
  out.shear = Math.hypot(rx - closing * nx, ry - closing * ny, rz - closing * nz);
  return out;
}

/** Per-cell boundary classification. */
export interface BoundaryResult {
  /** {@link BoundaryType} per cell (None away from plate edges). */
  readonly boundary: Uint8Array;
  /** Relative plate speed at boundary cells (cm/yr), 0 elsewhere. */
  readonly speed: Float32Array;
  /** Closing speed at boundary cells (cm/yr, > 0 convergent), 0 elsewhere. */
  readonly closing: Float32Array;
  /** A neighbour across the boundary (first orthogonal one, else diagonal), -1 elsewhere. */
  readonly opposite: Int32Array;
}

/** Type of a boundary with closing speed `closing` and relative speed `rel`. */
export function classifyMotion(closing: number, rel: number, obliquity: number): BoundaryType {
  if (closing >= obliquity * rel && closing > 0) return BoundaryType.Convergent;
  if (closing <= -obliquity * rel && closing < 0) return BoundaryType.Divergent;
  return BoundaryType.Transform;
}

/**
 * Classifies every cell. A cell is a boundary cell iff one of its neighbours is on another plate
 * (so the relation is symmetric). Its closing and shear speeds are the mean over those
 * neighbours (diagonals weighted 1/sqrt 2), then smoothed `smoothPasses` times along the
 * boundary cells (both sides mix), so a boundary reads as coherent segments and the two sides
 * agree.
 */
export function classifyBoundaries(
  grid: PlanetGrid,
  plates: readonly Plate[],
  plateId: Uint8Array,
  obliquity: number,
  smoothPasses: number,
): BoundaryResult {
  const { cellCount, neighbours } = grid;
  const isBoundary = new Uint8Array(cellCount);
  const opposite = new Int32Array(cellCount).fill(-1);
  let closing = new Float64Array(cellCount);
  let shear = new Float64Array(cellCount);
  const motion: PairMotion = { closing: 0, shear: 0 };
  for (let c = 0; c < cellCount; c++) {
    const pc = plateId[c] as number;
    let w = 0;
    let sc = 0;
    let ss = 0;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d === NO_NEIGHBOUR || (plateId[d] as number) === pc) continue;
      const wk = (k & 1) === 0 ? 1 : Math.SQRT1_2;
      pairMotion(grid, plates, plateId, c, d, motion);
      // From c's side the closing speed is the same (symmetric); shear magnitude too.
      sc += wk * motion.closing;
      ss += wk * motion.shear;
      w += wk;
    }
    if (w === 0) continue;
    isBoundary[c] = 1;
    closing[c] = sc / w;
    shear[c] = ss / w;
    opposite[c] = firstOpposite(neighbours, plateId, c);
  }
  // Smooth along the boundary (double-buffered, both sides of the boundary mix).
  let tc = new Float64Array(cellCount);
  let ts = new Float64Array(cellCount);
  for (let p = 0; p < smoothPasses; p++) {
    for (let c = 0; c < cellCount; c++) {
      if (isBoundary[c] === 0) continue;
      let w = 2;
      let sc = 2 * (closing[c] as number);
      let ss = 2 * (shear[c] as number);
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d === NO_NEIGHBOUR || isBoundary[d] === 0) continue;
        sc += closing[d] as number;
        ss += shear[d] as number;
        w++;
      }
      tc[c] = sc / w;
      ts[c] = ss / w;
    }
    [closing, tc] = [tc, closing];
    [shear, ts] = [ts, shear];
  }
  const boundary = new Uint8Array(cellCount);
  const speed = new Float32Array(cellCount);
  const closingOut = new Float32Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    if (isBoundary[c] === 0) continue;
    const cl = closing[c] as number;
    const rel = Math.hypot(cl, shear[c] as number);
    boundary[c] = classifyMotion(cl, rel, obliquity);
    speed[c] = rel;
    closingOut[c] = cl;
  }
  return { boundary, speed, closing: closingOut, opposite };
}

/** First neighbour of `c` on another plate: orthogonal slots first, then diagonals; -1 if none. */
function firstOpposite(neighbours: Int32Array, plateId: Uint8Array, c: number): number {
  const pc = plateId[c] as number;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = pass; k < 8; k += 2) {
      const d = neighbours[c * 8 + k] as number;
      if (d !== NO_NEIGHBOUR && (plateId[d] as number) !== pc) return d;
    }
  }
  return -1;
}
