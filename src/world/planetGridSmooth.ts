/**
 * Smooth (C1 everywhere, C2 inside a face) interpolation of per-cell planet fields (M3-17), for
 * the fields that shape terrain heights. `PlanetGrid.sampleField` is bilinear: its gradient jumps
 * across every cell-centre line, which up close shades as a crease along each line. Pure
 * TypeScript, worker-safe. See docs/ARCHITECTURE.md, "Planet grid" (smooth sampling).
 *
 * Method: a partition of unity of per-cell linear models.
 * - Each cell c carries a **model** `L_c(p) = f_c + a_c (s - i_c) + b_c (t - j_c)`, where (s, t)
 *   are the continuous lattice coordinates of p in the chart of c's own face (centres at integers;
 *   the chart extends analytically a little past the face edges) and (a_c, b_c) are limited
 *   lattice slopes ({@link fieldSlopes}: the harmonic mean of the one-sided differences to the
 *   E / W (N / S) neighbours, 0 where they differ in sign, so no new extremum at a cell and 0 on
 *   cells that are a field's minimum; across face edges the neighbours come from the neighbour
 *   table).
 * - **Inside a face** (between four cell centres, the bilinear stencil of `stencilOf`):
 *   `f = sum w_k L_k` with tensor weights `(1 - S(fs)) or S(fs)` times the same in ft, S = the
 *   quintic smootherstep. S has zero first and second derivatives at 0 and 1, so the weights are
 *   C2 across cell-centre lines and the result is C2 (no crease in shading, none in curvature).
 *   At a cell centre only that cell's weight is nonzero: **exact at cell centres**. A field
 *   linear in the lattice coordinates is reproduced exactly (its slopes are exact).
 * - **Within half a cell of a face edge**: every face X near the point (its own face and the
 *   faces across the nearby edges) gives the same tensor blend `f_X` in X's extended chart, with
 *   the cells beyond X's edge (ghosts) taken from the neighbour table (each still evaluated with its
 *   own face's model, so a cell's model is one function everywhere) and, past a cube corner where
 *   there is no cell, the mean of the two corner neighbours' models. The faces' results are
 *   blended with smooth face weights `q_X = H(e_s) H(e_t)` (e = how far the point lies past X's
 *   outermost centre row, in cells; H = 1 up to {@link FACE_BLEND_MARGIN}, 0 from
 *   1 - margin, smootherstep between): `f = sum q_X f_X / sum q_X`. Everything is a smooth function
 *   of the point, so the result is C1 across face edges and cube corners too (C2 except for the
 *   second derivative of e at the edge), and the same bits whichever face's chunk asks (faces in
 *   id order). Inside the face interior only the own face has q > 0 (the margin covers the shear of
 *   the neighbour lattice at the edge), so the interior fast path is exact.
 */

import { type Face, FACES, faceBasis, sphereToFaceUvInto } from '../shared/cubeSphere';
import type { Vec3 } from '../shared/math';
import type { PlanetGrid } from './planetGrid';

/** Neighbour slots (see planetGrid.ts): E, N, W, S. */
const SLOT_E = 0;
const SLOT_N = 2;
const SLOT_W = 4;
const SLOT_S = 6;

/**
 * Face-blend margin (cells): a face's weight is 1 until the point is this far past its outermost
 * cell-centre row and 0 from `1 - margin` (the neighbour face's centre row lies ~1 cell past it,
 * up to the lattice shear at the edge: measured < 0.09 cell at n >= 5, see the tests).
 */
export const FACE_BLEND_MARGIN = 0.2;

/** Quintic smootherstep on [0, 1] (zero first and second derivatives at both ends). */
function smoother(x: number): number {
  return x * x * x * (x * (6 * x - 15) + 10);
}

/** Face weight for a distance `e` past the outermost centre row. */
function faceWeight(e: number): number {
  if (e <= FACE_BLEND_MARGIN) return 1;
  if (e >= 1 - FACE_BLEND_MARGIN) return 0;
  return 1 - smoother((e - FACE_BLEND_MARGIN) / (1 - 2 * FACE_BLEND_MARGIN));
}

/** Face across each edge: `ACROSS[face * 4 + k]`, k = 0 E (u = +1), 1 W, 2 N (v = +1), 3 S. */
const ACROSS = new Int8Array(24);
/** Face u and v axes, `AXES[face * 6 + 0..2]` = uAxis, `+ 3..5` = vAxis. */
const AXES = new Float64Array(36);
for (const f of FACES) {
  const { uAxis, vAxis } = faceBasis(f);
  AXES.set([uAxis.x, uAxis.y, uAxis.z, vAxis.x, vAxis.y, vAxis.z], f * 6);
  const dirs = [uAxis, uAxis, vAxis, vAxis];
  for (let k = 0; k < 4; k++) {
    const sign = k % 2 === 0 ? 1 : -1;
    const axis = dirs[k] as Vec3;
    ACROSS[f * 4 + k] = FACES.findIndex((g) => {
      const nn = faceBasis(g).normal;
      return nn.x === sign * axis.x && nn.y === sign * axis.y && nn.z === sign * axis.z;
    });
  }
}

const offsetCache = new WeakMap<PlanetGrid, { cells: Int32Array; offsets: Float64Array }>();

/** Harmonic mean of two one-sided slopes, 0 when they differ in sign (or one is 0). */
function limited(a: number, b: number): number {
  return a * b > 0 ? (2 * a * b) / (a + b) : 0;
}

/**
 * The cells on a face's border ring and, per cell, the lattice offsets (ds, dt) of its E, W, N, S
 * neighbours in the cell's own (extended) chart: inside a face they are (+-1, 0) / (0, +-1);
 * across a face edge the neighbour lattice is sheared, so they are not.
 */
function borderOffsets(grid: PlanetGrid): { cells: Int32Array; offsets: Float64Array } {
  const hit = offsetCache.get(grid);
  if (hit) return hit;
  const n = grid.n;
  const list: number[] = [];
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        if (i === 0 || j === 0 || i === n - 1 || j === n - 1)
          list.push(grid.cellIndex(f as Face, i, j));
      }
    }
  }
  const cells = Int32Array.from(list);
  const offsets = new Float64Array(cells.length * 8);
  const { centers, neighbours: nb } = grid;
  const slots = [SLOT_E, SLOT_W, SLOT_N, SLOT_S];
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k] as number;
    const face = grid.faceOfCell(c);
    const i = grid.cellI(c);
    const j = grid.cellJ(c);
    for (let m = 0; m < 4; m++) {
      const o = nb[c * 8 + (slots[m] as number)] as number;
      stamp = (stamp + 1) | 0;
      coordsOn(
        n,
        face,
        centers[3 * o] as number,
        centers[3 * o + 1] as number,
        centers[3 * o + 2] as number,
      );
      offsets[k * 8 + 2 * m] = (coordS[face] as number) - i;
      offsets[k * 8 + 2 * m + 1] = (coordT[face] as number) - j;
    }
  }
  const out = { cells, offsets };
  offsetCache.set(grid, out);
  return out;
}

/**
 * Limited lattice slopes of `field` for {@link sampleSmooth}: `out[2c]` along the cell's own u
 * (s), `out[2c + 1]` along v (t), each the harmonic mean of the one-sided differences to the
 * neighbours on either side (0 when they differ in sign or one is 0). On a face's border ring the
 * neighbours across the edge sit at sheared lattice offsets, so their differences are corrected
 * for the other slope and divided by the true offset (two fixed-point passes). Exact for fields
 * linear in the lattice; never steeper than twice the smaller difference, so a model stays within
 * its neighbours' range half a cell out. Written to `out` (length `2 * cellCount`, a new array
 * by default). ~1-2 ms per field at n = 128 (~10 ms for the first call in a thread: JIT and the
 * per-grid border table), so derive it in a worker.
 */
export function fieldSlopes(
  grid: PlanetGrid,
  field: Float32Array,
  out: Float32Array = new Float32Array(2 * grid.cellCount),
): Float32Array {
  const nb = grid.neighbours;
  const count = grid.cellCount;
  if (field.length !== count || out.length !== 2 * count) {
    throw new RangeError('fieldSlopes: field / out do not match the grid');
  }
  for (let c = 0; c < count; c++) {
    const f = field[c] as number;
    const o = c * 8;
    out[2 * c] = limited(
      (field[nb[o + SLOT_E] as number] as number) - f,
      f - (field[nb[o + SLOT_W] as number] as number),
    );
    out[2 * c + 1] = limited(
      (field[nb[o + SLOT_N] as number] as number) - f,
      f - (field[nb[o + SLOT_S] as number] as number),
    );
  }
  const { cells, offsets } = borderOffsets(grid);
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k] as number;
    const f = field[c] as number;
    const o = c * 8;
    const dE = (field[nb[o + SLOT_E] as number] as number) - f;
    const dW = (field[nb[o + SLOT_W] as number] as number) - f;
    const dN = (field[nb[o + SLOT_N] as number] as number) - f;
    const dS = (field[nb[o + SLOT_S] as number] as number) - f;
    const q = k * 8;
    let a = out[2 * c] as number;
    let b = out[2 * c + 1] as number;
    for (let pass = 0; pass < 2; pass++) {
      const na = limited(
        (dE - b * (offsets[q + 1] as number)) / (offsets[q] as number),
        (dW - b * (offsets[q + 3] as number)) / (offsets[q + 2] as number),
      );
      const nbb = limited(
        (dN - a * (offsets[q + 4] as number)) / (offsets[q + 5] as number),
        (dS - a * (offsets[q + 6] as number)) / (offsets[q + 7] as number),
      );
      a = na;
      b = nbb;
    }
    out[2 * c] = a;
    out[2 * c + 1] = b;
  }
  return out;
}

/**
 * {@link sampleSmooth} inside a face, with `PlanetGrid.stencilOf`'s stencil (`base` >= 0, the
 * cells `base`, `base + 1`, `base + n`, `base + n + 1`; fractions `fs`, `ft`).
 */
export function sampleSmoothStencil(
  n: number,
  field: Float32Array,
  slopes: Float32Array,
  base: number,
  fs: number,
  ft: number,
): number {
  const ws = fs * fs * fs * (fs * (6 * fs - 15) + 10);
  const wt = ft * ft * ft * (ft * (6 * ft - 15) + 10);
  const b10 = base + 1;
  const b01 = base + n;
  const b11 = b01 + 1;
  const gs = fs - 1;
  const gt = ft - 1;
  const l00 =
    (field[base] as number) +
    (slopes[2 * base] as number) * fs +
    (slopes[2 * base + 1] as number) * ft;
  const l10 =
    (field[b10] as number) +
    (slopes[2 * b10] as number) * gs +
    (slopes[2 * b10 + 1] as number) * ft;
  const l01 =
    (field[b01] as number) +
    (slopes[2 * b01] as number) * fs +
    (slopes[2 * b01 + 1] as number) * gt;
  const l11 =
    (field[b11] as number) +
    (slopes[2 * b11] as number) * gs +
    (slopes[2 * b11 + 1] as number) * gt;
  const bottom = l00 + (l10 - l00) * ws;
  const top = l01 + (l11 - l01) * ws;
  return bottom + (top - bottom) * wt;
}

// Scratch for the edge path: lattice coordinates of the point per face, valid when
// `coordStamp[face] === stamp`.
const coordS = new Float64Array(6);
const coordT = new Float64Array(6);
const coordStamp = new Int32Array(6);
let stamp = 0;

/**
 * Continuous lattice coordinates (s, t) of the unit direction in `face`'s chart (centres at
 * integers), extended past the face edges: the closed-form inverse of the spherified cube
 * (`sphereToFaceUvInto`) depends only on the components along the face's u and v axes and is
 * analytic a little beyond |u|, |v| = 1.
 */
function coordsOn(n: number, face: number, x: number, y: number, z: number): void {
  if (coordStamp[face] === stamp) return;
  const o = face * 6;
  const su = x * (AXES[o] as number) + y * (AXES[o + 1] as number) + z * (AXES[o + 2] as number);
  const sv =
    x * (AXES[o + 3] as number) + y * (AXES[o + 4] as number) + z * (AXES[o + 5] as number);
  const su2 = su * su;
  const sv2 = sv * sv;
  const d = 2 * (su2 - sv2);
  const root = Math.sqrt(Math.max(0, (3 + d) * (3 + d) - 24 * su2));
  const u = Math.sqrt((12 * su2) / (3 + d + root));
  const v = Math.sqrt((12 * sv2) / (3 - d + root));
  coordS[face] = ((su < 0 ? -u : u) + 1) * 0.5 * n - 0.5;
  coordT[face] = ((sv < 0 ? -v : v) + 1) * 0.5 * n - 0.5;
  coordStamp[face] = stamp;
}

/** Cell `c`'s model at the current point (whose coordinates are cached per face). */
function model(
  grid: PlanetGrid,
  field: Float32Array,
  slopes: Float32Array,
  c: number,
  x: number,
  y: number,
  z: number,
): number {
  const n = grid.n;
  const nn = n * n;
  const face = Math.floor(c / nn);
  const local = c - face * nn;
  const j = Math.floor(local / n);
  const i = local - j * n;
  coordsOn(n, face, x, y, z);
  return (
    (field[c] as number) +
    (slopes[2 * c] as number) * ((coordS[face] as number) - i) +
    (slopes[2 * c + 1] as number) * ((coordT[face] as number) - j)
  );
}

/** Model of lattice position (i, j) of `face` (i, j in [-1, n]): a cell, a ghost or a corner. */
function latticeModel(
  grid: PlanetGrid,
  field: Float32Array,
  slopes: Float32Array,
  face: number,
  i: number,
  j: number,
  x: number,
  y: number,
  z: number,
): number {
  const n = grid.n;
  const nb = grid.neighbours;
  const faceBase = face * n * n;
  const inI = i >= 0 && i < n;
  const inJ = j >= 0 && j < n;
  if (inI && inJ) return model(grid, field, slopes, faceBase + j * n + i, x, y, z);
  const ci = i < 0 ? 0 : i >= n ? n - 1 : i;
  const cj = j < 0 ? 0 : j >= n ? n - 1 : j;
  const inner = faceBase + cj * n + ci;
  if (!inI && !inJ) {
    // Past a cube corner (no cell): the mean of the corner cell's two neighbours across its edges.
    const c1 = nb[inner * 8 + (i < 0 ? SLOT_W : SLOT_E)] as number;
    const c2 = nb[inner * 8 + (j < 0 ? SLOT_S : SLOT_N)] as number;
    return (
      0.5 * (model(grid, field, slopes, c1, x, y, z) + model(grid, field, slopes, c2, x, y, z))
    );
  }
  const slot = !inI ? (i < 0 ? SLOT_W : SLOT_E) : j < 0 ? SLOT_S : SLOT_N;
  return model(grid, field, slopes, nb[inner * 8 + slot] as number, x, y, z);
}

/** How far (cells) a lattice coordinate lies past the outermost centre row (0 inside). */
function pastEdge(n: number, s: number): number {
  return s > n - 1 ? s - (n - 1) : s < 0 ? -s : 0;
}

/**
 * `field` (with {@link fieldSlopes} `slopes`) smoothly interpolated at the unit direction
 * (x, y, z): C1 everywhere on the sphere (C2 inside each face), exact at cell centres, exact for
 * fields linear in a face's lattice, allocation-free. See the file header.
 */
export function sampleSmooth(
  grid: PlanetGrid,
  field: Float32Array,
  slopes: Float32Array,
  x: number,
  y: number,
  z: number,
): number {
  const n = grid.n;
  const STENCIL = SMOOTH_STENCIL;
  const base = grid.stencilOf(x, y, z, STENCIL);
  if (base >= 0) {
    return sampleSmoothStencil(n, field, slopes, base, STENCIL[0] as number, STENCIL[1] as number);
  }
  return sampleSmoothEdge(grid, field, slopes, x, y, z);
}
const SMOOTH_STENCIL = new Float64Array(2);
const UV = new Float64Array(2);
const CANDIDATES = new Int8Array(3);

/** {@link sampleSmooth} within half a cell of a face edge (no interior stencil). */
export function sampleSmoothEdge(
  grid: PlanetGrid,
  field: Float32Array,
  slopes: Float32Array,
  x: number,
  y: number,
  z: number,
): number {
  const n = grid.n;
  stamp = (stamp + 1) | 0;
  // The point's own face picks the candidate faces: itself and the faces across nearby edges.
  const own = sphereToFaceUvInto(x, y, z, UV);
  const s0 = ((UV[0] as number) + 1) * 0.5 * n - 0.5;
  const t0 = ((UV[1] as number) + 1) * 0.5 * n - 0.5;
  let count = 0;
  CANDIDATES[count++] = own;
  if (s0 >= n - 1) CANDIDATES[count++] = ACROSS[own * 4] as number;
  else if (s0 < 0) CANDIDATES[count++] = ACROSS[own * 4 + 1] as number;
  if (t0 >= n - 1) CANDIDATES[count++] = ACROSS[own * 4 + 2] as number;
  else if (t0 < 0) CANDIDATES[count++] = ACROSS[own * 4 + 3] as number;
  // Faces in id order, so every face's chunk sums in the same order (bit-identical seams).
  for (let a = 1; a < count; a++) {
    for (let b = a; b > 0 && (CANDIDATES[b - 1] as number) > (CANDIDATES[b] as number); b--) {
      const tmp = CANDIDATES[b] as number;
      CANDIDATES[b] = CANDIDATES[b - 1] as number;
      CANDIDATES[b - 1] = tmp;
    }
  }
  let num = 0;
  let den = 0;
  for (let k = 0; k < count; k++) {
    const face = CANDIDATES[k] as number;
    coordsOn(n, face, x, y, z);
    const s = coordS[face] as number;
    const t = coordT[face] as number;
    const q = faceWeight(pastEdge(n, s)) * faceWeight(pastEdge(n, t));
    if (q <= 0) continue;
    let i0 = Math.floor(s);
    let j0 = Math.floor(t);
    if (i0 < -1) i0 = -1;
    else if (i0 > n - 1) i0 = n - 1;
    if (j0 < -1) j0 = -1;
    else if (j0 > n - 1) j0 = n - 1;
    const ws = smoother(s - i0);
    const wt = smoother(t - j0);
    const l00 = latticeModel(grid, field, slopes, face, i0, j0, x, y, z);
    const l10 = latticeModel(grid, field, slopes, face, i0 + 1, j0, x, y, z);
    const l01 = latticeModel(grid, field, slopes, face, i0, j0 + 1, x, y, z);
    const l11 = latticeModel(grid, field, slopes, face, i0 + 1, j0 + 1, x, y, z);
    const bottom = l00 + (l10 - l00) * ws;
    const top = l01 + (l11 - l01) * ws;
    num += q * (bottom + (top - bottom) * wt);
    den += q;
  }
  return num / den;
}

/** The face across edge `k` of `face` (k = 0 E (u = +1), 1 W, 2 N (v = +1), 3 S). */
export function faceAcross(face: Face, k: number): Face {
  return ACROSS[face * 4 + k] as Face;
}

/**
 * Continuous lattice coordinates (s, t) of the unit direction in `face`'s extended chart, written
 * to `out` (for tests and diagnostics).
 */
export function faceLatticeCoords(
  n: number,
  face: Face,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): void {
  stamp = (stamp + 1) | 0;
  coordsOn(n, face, x, y, z);
  out[0] = coordS[face] as number;
  out[1] = coordT[face] as number;
}
