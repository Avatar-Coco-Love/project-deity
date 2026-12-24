/**
 * Planet grid: a coarse, seam-free cell grid over the cube-sphere for planet-scale fields
 * (elevation, lake level, flow, discharge, climate, weather). Pure TypeScript and typed arrays:
 * no three.js, no DOM, worker-safe. See docs/ARCHITECTURE.md, "Planet grid".
 *
 * Layout:
 * - Each cube face is split into `n x n` cells over face-local uv (see `shared/cubeSphere.ts`).
 *   Cell (face, i, j) covers u in [-1 + i*h, -1 + (i+1)*h] and v in [-1 + j*h, -1 + (j+1)*h],
 *   h = 2 / n; `i` runs along u, `j` along v.
 * - **Cell index = face * n*n + j * n + i** (faces in id order PX, NX, PY, NY, PZ, NZ).
 * - The cell center is the spherified-cube image of the uv center of its square.
 *
 * Neighbours: `neighbours[cell * 8 + k]` for the 8 directions `(NEIGHBOUR_DI[k], NEIGHBOUR_DJ[k])`
 * in the cell's own face frame (E, NE, N, NW, W, SW, S, SE: k * 45 degrees counter-clockwise
 * from +u). Across a face edge the neighbour is the geometrically adjacent cell on the adjacent
 * face, derived by folding the cube lattice over the edge and mapping the point through the
 * cube-sphere (no hand-written tables). The diagonal of a face-corner cell that points into the
 * cube corner has no cell: that slot is `NO_NEIGHBOUR` (-1). So the 24 corner cells (3 per cube
 * corner) have 7 neighbours; every other cell has 8.
 */

import { type Face, cubeToSphere, faceBasis, sphereToFaceUvInto } from '../shared/cubeSphere';

/** Sentinel in the neighbour table for "no cell" (the cube-corner diagonal of a corner cell). */
export const NO_NEIGHBOUR = -1;

/** Default cells per face side: 6 * 128 * 128 = 98,304 cells. */
export const DEFAULT_PLANET_GRID_N = 128;

/** Cells per face side of the region grid (~310 m): what stocks and populations are counted by. */
export const REGION_GRID_N = 32;

/** Neighbour direction offsets along u, by slot k (E, NE, N, NW, W, SW, S, SE). */
export const NEIGHBOUR_DI: readonly number[] = [1, 1, 0, -1, -1, -1, 0, 1];
/** Neighbour direction offsets along v, by slot k (E, NE, N, NW, W, SW, S, SE). */
export const NEIGHBOUR_DJ: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1];

/** Slot of direction (di, dj), each in {-1, 0, 1}, not both 0. */
function slotOf(di: number, dj: number): number {
  for (let k = 0; k < 8; k++) if (NEIGHBOUR_DI[k] === di && NEIGHBOUR_DJ[k] === dj) return k;
  throw new RangeError(`no neighbour slot for (${di}, ${dj})`);
}
const SLOT_E = slotOf(1, 0);
const SLOT_W = slotOf(-1, 0);
const SLOT_N = slotOf(0, 1);
const SLOT_S = slotOf(0, -1);

/** Face edges: u = -1 (W), u = +1 (E), v = -1 (S), v = +1 (N). */
const EDGE_W = 0;
const EDGE_E = 1;
const EDGE_S = 2;
const EDGE_N = 3;
/** Neighbour slot pointing across each edge. */
const EDGE_SLOT: readonly number[] = [SLOT_W, SLOT_E, SLOT_S, SLOT_N];

/** Sub-squares per cell side used for the areas are chosen so that n * k >= this. */
const AREA_SUBDIVISION_TARGET = 256;

const UV = new Float64Array(2);

/**
 * The grid's geometry as plain typed arrays, for zero-copy transfer between threads (see
 * {@link PlanetGrid.toBuffers} / {@link PlanetGrid.fromBuffers}). Opaque beyond `n`: treat the
 * arrays as owned by the grid.
 */
export interface PlanetGridBuffers {
  readonly n: number;
  readonly centers: Float64Array;
  readonly areas: Float64Array;
  readonly neighbours: Int32Array;
  readonly edgeTau: Float64Array;
}

/** Cube-sphere cell grid. Create with {@link createPlanetGrid}. */
export class PlanetGrid {
  /** Cells per face side. */
  readonly n: number;
  /** Total cells, 6 * n * n. */
  readonly cellCount: number;
  /** Unit cell-center directions, xyz interleaved (length 3 * cellCount). */
  readonly centers: Float64Array;
  /** Cell areas, computed on first use (M4-01: they are most of the build time). */
  private cellAreas: Float64Array | null = null;
  /** Neighbour cell indices, 8 slots per cell (see file header); `NO_NEIGHBOUR` where none. */
  readonly neighbours: Int32Array;
  /** Along-edge coordinate of each cross-edge pair midpoint, `(face * 4 + edge) * n + k`. */
  private readonly edgeTau: Float64Array;

  /**
   * Builds the grid geometry (~45-100 ms at n = 128, most of it the areas, left until first use), or adopts previously built `buffers`
   * (no copy, no recomputation; lengths are validated).
   */
  constructor(n: number, buffers?: PlanetGridBuffers) {
    if (!Number.isInteger(n) || n < 2 || n > 4096) {
      throw new RangeError(`PlanetGrid n must be an integer in [2, 4096], got ${n}`);
    }
    this.n = n;
    this.cellCount = 6 * n * n;
    if (buffers) {
      const c = this.cellCount;
      if (
        buffers.n !== n ||
        buffers.centers.length !== 3 * c ||
        buffers.areas.length !== c ||
        buffers.neighbours.length !== 8 * c ||
        buffers.edgeTau.length !== 24 * n
      ) {
        throw new RangeError(`PlanetGrid buffers do not match n = ${n}`);
      }
      this.centers = buffers.centers;
      this.cellAreas = buffers.areas;
      this.neighbours = buffers.neighbours;
      this.edgeTau = buffers.edgeTau;
      return;
    }
    this.centers = new Float64Array(3 * this.cellCount);
    this.neighbours = new Int32Array(8 * this.cellCount);
    this.edgeTau = new Float64Array(24 * n);
    this.buildCenters();
    this.buildNeighbours();
    this.buildEdgeTau();
  }

  /** Cell areas as solid angle in steradians (sum 4 * pi). */
  get areas(): Float64Array {
    return (this.cellAreas ??= this.buildAreas());
  }

  /** Rebuilds a grid from {@link toBuffers} output without recomputing anything. */
  static fromBuffers(buffers: PlanetGridBuffers): PlanetGrid {
    return new PlanetGrid(buffers.n, buffers);
  }

  /**
   * The grid's arrays (shared, not copied). Transferring them to another thread detaches them,
   * so only do that with a grid you no longer use.
   */
  toBuffers(): PlanetGridBuffers {
    return {
      n: this.n,
      centers: this.centers,
      areas: this.areas,
      neighbours: this.neighbours,
      edgeTau: this.edgeTau,
    };
  }

  /** Index of cell (face, i, j). */
  cellIndex(face: Face, i: number, j: number): number {
    return face * this.n * this.n + j * this.n + i;
  }

  /** Face of a cell. */
  faceOfCell(cell: number): Face {
    return Math.floor(cell / (this.n * this.n)) as Face;
  }

  /** `i` (along u) of a cell. */
  cellI(cell: number): number {
    return cell % this.n;
  }

  /** `j` (along v) of a cell. */
  cellJ(cell: number): number {
    return Math.floor(cell / this.n) % this.n;
  }

  /** Index of the cell containing the direction (x, y, z) (any non-zero length). */
  cellOf(x: number, y: number, z: number): number {
    const n = this.n;
    const len = Math.sqrt(x * x + y * y + z * z);
    const face = sphereToFaceUvInto(x / len, y / len, z / len, UV);
    let i = Math.floor(((UV[0] as number) + 1) * 0.5 * n);
    let j = Math.floor(((UV[1] as number) + 1) * 0.5 * n);
    if (i >= n) i = n - 1;
    else if (i < 0) i = 0;
    if (j >= n) j = n - 1;
    else if (j < 0) j = 0;
    return face * n * n + j * n + i;
  }

  /**
   * Interpolates a per-cell field (length `cellCount`) at the unit direction (x, y, z).
   * Continuous everywhere on the sphere (across all face edges and cube corners), exact for
   * constant fields and at cell centers, second-order accurate, allocation-free.
   *
   * Method, in the point's face frame with s, t = continuous cell coordinates (centers at
   * integers):
   * - Between four cell centers of the face: bilinear in (s, t).
   * - Within half a cell of a face edge: linear from the nearest center row/column to the
   *   **edge value** at the same (s, t) line. The edge value is a function of the edge point
   *   alone, shared by both faces: piecewise-linear along the edge through the pair means
   *   (A + B) / 2 of the two cells facing each other across the edge, placed at their true
   *   midpoints on the edge (grid lines shear at face edges, so these are not at the lattice
   *   positions), and through the cube-corner value (mean of the three corner cells) at the
   *   ends.
   * - In the quarter cell at a face corner: a Coons patch between the corner cell, the two
   *   edge curves and the cube-corner value.
   */
  sampleField(field: Float32Array, x: number, y: number, z: number): number {
    const n = this.n;
    const face = sphereToFaceUvInto(x, y, z, UV);
    const u = UV[0] as number;
    const v = UV[1] as number;
    const s = (u + 1) * 0.5 * n - 0.5;
    const t = (v + 1) * 0.5 * n - 0.5;
    const faceBase = face * n * n;
    const edgeS = s < 0 || s >= n - 1;
    const edgeT = t < 0 || t >= n - 1;
    if (!edgeS && !edgeT) {
      const i0 = Math.floor(s);
      const j0 = Math.floor(t);
      const fs = s - i0;
      const ft = t - j0;
      const base = faceBase + j0 * n + i0;
      const a = field[base] as number;
      const b = field[base + 1] as number;
      const c = field[base + n] as number;
      const d = field[base + n + 1] as number;
      const bottom = a + (b - a) * fs;
      const top = c + (d - c) * fs;
      return bottom + (top - bottom) * ft;
    }
    if (edgeS && !edgeT) {
      // Strip along a u = +-1 edge: from the center column to the edge value.
      const hi = s >= 0;
      const ie = hi ? n - 1 : 0;
      const wx = hi ? 2 * (s - ie) : -2 * s;
      const j0 = Math.floor(t);
      const ft = t - j0;
      const a = field[faceBase + j0 * n + ie] as number;
      const c = field[faceBase + (j0 + 1) * n + ie] as number;
      const inner = a + (c - a) * ft;
      const edge = this.edgeValue(field, face, hi ? EDGE_E : EDGE_W, v);
      return inner + (edge - inner) * wx;
    }
    if (edgeT && !edgeS) {
      // Strip along a v = +-1 edge.
      const hi = t >= 0;
      const je = hi ? n - 1 : 0;
      const wy = hi ? 2 * (t - je) : -2 * t;
      const i0 = Math.floor(s);
      const fs = s - i0;
      const a = field[faceBase + je * n + i0] as number;
      const b = field[faceBase + je * n + i0 + 1] as number;
      const inner = a + (b - a) * fs;
      const edge = this.edgeValue(field, face, hi ? EDGE_N : EDGE_S, u);
      return inner + (edge - inner) * wy;
    }
    // Face-corner quarter cell: Coons patch over (wx, wy) in [0, 1]^2.
    const hiS = s >= 0;
    const hiT = t >= 0;
    const ie = hiS ? n - 1 : 0;
    const je = hiT ? n - 1 : 0;
    const wx = hiS ? 2 * (s - ie) : -2 * s;
    const wy = hiT ? 2 * (t - je) : -2 * t;
    const edgeU = hiS ? EDGE_E : EDGE_W; // the u = +-1 edge (right side, wx = 1)
    const edgeV = hiT ? EDGE_N : EDGE_S; // the v = +-1 edge (top side, wy = 1)
    const h = 2 / n;
    const uc = -1 + (ie + 0.5) * h; // center column / row coordinates of the corner cell
    const vc = -1 + (je + 0.5) * h;
    const p00 = field[faceBase + je * n + ie] as number;
    const p10 = this.edgeValue(field, face, edgeU, vc);
    const p01 = this.edgeValue(field, face, edgeV, uc);
    const p11 = this.cornerValue(field, faceBase + je * n + ie, hiS, hiT);
    const right = this.edgeValue(field, face, edgeU, v);
    const top = this.edgeValue(field, face, edgeV, u);
    const left = p00 + (p01 - p00) * wy;
    const bottom = p00 + (p10 - p00) * wx;
    const bilinear =
      (1 - wx) * (1 - wy) * p00 + wx * (1 - wy) * p10 + (1 - wx) * wy * p01 + wx * wy * p11;
    return (1 - wx) * left + wx * right + (1 - wy) * bottom + wy * top - bilinear;
  }

  /**
   * The interior bilinear stencil of {@link sampleField} at the unit direction (M3-14), for
   * sampling several fields at one point: returns the base cell (the stencil reads `base`,
   * `base + 1`, `base + n` and `base + n + 1`, all on the point's face) and writes the fractions
   * to `out[0]` (along u) and `out[1]` (along v); returns -1 within half a cell of a face edge
   * (edge strips and corners: use `sampleField` there). Same arithmetic as `sampleField`, so
   * `sampleStencil(field, base, out[0], out[1])` equals `sampleField(field, x, y, z)` bit for bit.
   */
  stencilOf(x: number, y: number, z: number, out: Float64Array): number {
    const n = this.n;
    const face = sphereToFaceUvInto(x, y, z, UV);
    const s = ((UV[0] as number) + 1) * 0.5 * n - 0.5;
    const t = ((UV[1] as number) + 1) * 0.5 * n - 0.5;
    if (s < 0 || s >= n - 1 || t < 0 || t >= n - 1) return -1;
    const i0 = Math.floor(s);
    const j0 = Math.floor(t);
    out[0] = s - i0;
    out[1] = t - j0;
    return face * n * n + j0 * n + i0;
  }

  /** `field` interpolated with a stencil from {@link stencilOf} (`base` >= 0). */
  sampleStencil(field: Float32Array, base: number, fs: number, ft: number): number {
    const n = this.n;
    const a = field[base] as number;
    const b = field[base + 1] as number;
    const c = field[base + n] as number;
    const d = field[base + n + 1] as number;
    const bottom = a + (b - a) * fs;
    const top = c + (d - c) * fs;
    return bottom + (top - bottom) * ft;
  }

  /**
   * Value on a face edge at along-edge coordinate `w` (the face's v for E/W edges, u for N/S),
   * shared by both faces of the edge: piecewise linear in w through the pair means at their
   * edge positions `edgeTau`, with the cube-corner values at w = -1 and w = +1.
   */
  private edgeValue(field: Float32Array, face: Face, edge: number, w: number): number {
    const n = this.n;
    const tau = this.edgeTau;
    const tauBase = (face * 4 + edge) * n;
    // Initial guess from the lattice, then walk to the bracketing pair (the shear is < 1 cell).
    let k = Math.floor((w + 1) * 0.5 * n - 0.5);
    if (k < -1) k = -1;
    else if (k > n - 1) k = n - 1;
    while (k > -1 && w < (tau[tauBase + k] as number)) k--;
    while (k < n - 1 && w >= (tau[tauBase + k + 1] as number)) k++;
    const w0 = k < 0 ? -1 : (tau[tauBase + k] as number);
    const w1 = k >= n - 1 ? 1 : (tau[tauBase + k + 1] as number);
    const f0 = this.edgePoint(field, face, edge, k);
    const f1 = this.edgePoint(field, face, edge, k + 1);
    const span = w1 - w0;
    return span > 0 ? f0 + ((f1 - f0) * (w - w0)) / span : f0;
  }

  /** Edge sample `k` of an edge: pair mean for k in [0, n), cube-corner value for -1 and n. */
  private edgePoint(field: Float32Array, face: Face, edge: number, k: number): number {
    const n = this.n;
    const faceBase = face * n * n;
    const alongU = edge === EDGE_S || edge === EDGE_N; // N/S edges run along u
    const fixed = edge === EDGE_E || edge === EDGE_N ? n - 1 : 0;
    if (k < 0 || k >= n) {
      const along = k < 0 ? 0 : n - 1;
      const cell = alongU ? faceBase + fixed * n + along : faceBase + along * n + fixed;
      const hiS = alongU ? k >= n : edge === EDGE_E;
      const hiT = alongU ? edge === EDGE_N : k >= n;
      return this.cornerValue(field, cell, hiS, hiT);
    }
    const cell = alongU ? faceBase + fixed * n + k : faceBase + k * n + fixed;
    const across = this.neighbours[cell * 8 + (EDGE_SLOT[edge] as number)] as number;
    return 0.5 * ((field[cell] as number) + (field[across] as number));
  }

  /** Mean of the three cells meeting at the cube corner of face-corner cell `cell`. */
  private cornerValue(field: Float32Array, cell: number, hiS: boolean, hiT: boolean): number {
    const nb = this.neighbours;
    const a = nb[cell * 8 + (hiS ? SLOT_E : SLOT_W)] as number;
    const b = nb[cell * 8 + (hiT ? SLOT_N : SLOT_S)] as number;
    return ((field[cell] as number) + (field[a] as number) + (field[b] as number)) / 3;
  }

  /**
   * Along-edge coordinate of each pair midpoint: for edge cell k and its neighbour across the
   * edge, the normalized midpoint of their centers lies on the edge (the two faces are mirror
   * images across the edge plane), and a point on the edge with along-coordinate w has
   * component w / sqrt(3) along that axis.
   */
  private buildEdgeTau(): void {
    const { n, centers, neighbours, edgeTau } = this;
    for (let f = 0; f < 6; f++) {
      const { uAxis: ua, vAxis: va } = faceBasis(f as Face);
      for (let edge = 0; edge < 4; edge++) {
        const alongU = edge === EDGE_S || edge === EDGE_N;
        const fixed = edge === EDGE_E || edge === EDGE_N ? n - 1 : 0;
        const axis = alongU ? ua : va;
        for (let k = 0; k < n; k++) {
          const cell = alongU
            ? this.cellIndex(f as Face, k, fixed)
            : this.cellIndex(f as Face, fixed, k);
          const other = neighbours[cell * 8 + (EDGE_SLOT[edge] as number)] as number;
          const mx = (centers[3 * cell] as number) + (centers[3 * other] as number);
          const my = (centers[3 * cell + 1] as number) + (centers[3 * other + 1] as number);
          const mz = (centers[3 * cell + 2] as number) + (centers[3 * other + 2] as number);
          const len = Math.hypot(mx, my, mz);
          const w = (Math.sqrt(3) * (mx * axis.x + my * axis.y + mz * axis.z)) / len;
          edgeTau[(f * 4 + edge) * n + k] = Math.max(-1, Math.min(1, w));
        }
      }
    }
  }

  private buildCenters(): void {
    const { n, centers } = this;
    const h = 2 / n;
    let cell = 0;
    for (let f = 0; f < 6; f++) {
      const { normal: nn, uAxis: ua, vAxis: va } = faceBasis(f as Face);
      for (let j = 0; j < n; j++) {
        const v = -1 + (j + 0.5) * h;
        for (let i = 0; i < n; i++, cell++) {
          const u = -1 + (i + 0.5) * h;
          const p = cubeToSphere({
            x: nn.x + u * ua.x + v * va.x,
            y: nn.y + u * ua.y + v * va.y,
            z: nn.z + u * ua.z + v * va.z,
          });
          centers[3 * cell] = p.x;
          centers[3 * cell + 1] = p.y;
          centers[3 * cell + 2] = p.z;
        }
      }
    }
  }

  /**
   * Solid angle per cell: each cell is subdivided into k x k sub-squares whose corners are mapped
   * to the sphere; each sub-square is two geodesic triangles measured exactly (Van Oosterom &
   * Strackee). The triangles tile the sphere, so areas sum to 4*pi to rounding; per-cell error is
   * the geodesic-vs-curved-edge difference, O((cell size / k)^2) relative.
   */
  private buildAreas(): Float64Array {
    const { n } = this;
    const areas = new Float64Array(this.cellCount);
    const k = Math.max(2, Math.ceil(AREA_SUBDIVISION_TARGET / n));
    const m = n * k; // sub-squares per face side
    const side = m + 1;
    const pts = new Float64Array(3 * side * side);
    for (let f = 0; f < 6; f++) {
      const { normal: nn, uAxis: ua, vAxis: va } = faceBasis(f as Face);
      for (let b = 0; b < side; b++) {
        // Integer-derived lattice coordinates so shared edges map to identical points.
        const v = b === m ? 1 : -1 + (2 * b) / m;
        for (let a = 0; a < side; a++) {
          const u = a === m ? 1 : -1 + (2 * a) / m;
          const p = cubeToSphere({
            x: nn.x + u * ua.x + v * va.x,
            y: nn.y + u * ua.y + v * va.y,
            z: nn.z + u * ua.z + v * va.z,
          });
          const o = 3 * (b * side + a);
          pts[o] = p.x;
          pts[o + 1] = p.y;
          pts[o + 2] = p.z;
        }
      }
      const faceBase = f * n * n;
      for (let b = 0; b < m; b++) {
        const row = faceBase + Math.floor(b / k) * n;
        for (let a = 0; a < m; a++) {
          const p00 = 3 * (b * side + a);
          const p10 = p00 + 3;
          const p01 = p00 + 3 * side;
          const p11 = p01 + 3;
          const area =
            triangleSolidAngle(pts, p00, p10, p11) + triangleSolidAngle(pts, p00, p11, p01);
          const cell = row + Math.floor(a / k);
          areas[cell] = (areas[cell] as number) + area;
        }
      }
    }
    return areas;
  }

  private buildNeighbours(): void {
    const { n, neighbours } = this;
    const h = 2 / n;
    for (let f = 0; f < 6; f++) {
      const { normal: nn, uAxis: ua, vAxis: va } = faceBasis(f as Face);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const cell = this.cellIndex(f as Face, i, j);
          for (let k = 0; k < 8; k++) {
            const ti = i + (NEIGHBOUR_DI[k] as number);
            const tj = j + (NEIGHBOUR_DJ[k] as number);
            const inI = ti >= 0 && ti < n;
            const inJ = tj >= 0 && tj < n;
            let nbCell: number;
            if (inI && inJ) {
              nbCell = this.cellIndex(f as Face, ti, tj);
            } else if (!inI && !inJ) {
              nbCell = NO_NEIGHBOUR; // diagonal into a cube corner
            } else {
              // Fold the cube lattice over the crossed edge: the target cell center lies on the
              // adjacent face, half a cell (h/2) from the edge, at the same along-edge coordinate.
              // Cube point = (1 - h/2) * normal + (edge side) * crossed axis + along * other axis.
              let cu: number;
              let cv: number;
              const cn = 1 - h / 2;
              if (!inI) {
                cu = ti < 0 ? -1 : 1;
                cv = -1 + (tj + 0.5) * h;
              } else {
                cu = -1 + (ti + 0.5) * h;
                cv = tj < 0 ? -1 : 1;
              }
              const p = cubeToSphere({
                x: cn * nn.x + cu * ua.x + cv * va.x,
                y: cn * nn.y + cu * ua.y + cv * va.y,
                z: cn * nn.z + cu * ua.z + cv * va.z,
              });
              nbCell = this.cellOf(p.x, p.y, p.z);
            }
            neighbours[cell * 8 + k] = nbCell;
          }
        }
      }
    }
  }
}

/** Solid angle of the geodesic triangle (a, b, c), given as offsets into `pts` (unit vectors). */
function triangleSolidAngle(pts: Float64Array, a: number, b: number, c: number): number {
  const ax = pts[a] as number;
  const ay = pts[a + 1] as number;
  const az = pts[a + 2] as number;
  const bx = pts[b] as number;
  const by = pts[b + 1] as number;
  const bz = pts[b + 2] as number;
  const cx = pts[c] as number;
  const cy = pts[c + 1] as number;
  const cz = pts[c + 2] as number;
  const triple = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  const den =
    1 +
    (ax * bx + ay * by + az * bz) +
    (bx * cx + by * cy + bz * cz) +
    (cx * ax + cy * ay + cz * az);
  return 2 * Math.atan2(Math.abs(triple), den);
}

/** Coarse cell of a fine planet-grid cell when the fine n is `ratio` times the coarse n. */
export function parentCell(fineN: number, ratio: number, cell: number): number {
  const nn = fineN * fineN;
  const face = Math.floor(cell / nn);
  const r = cell - face * nn;
  const j = Math.floor(r / fineN);
  const i = r - j * fineN;
  const cn = fineN / ratio;
  return face * cn * cn + Math.floor(j / ratio) * cn + Math.floor(i / ratio);
}

/** {@link parentCell} of every cell, for a coarse grid of `n` cells per face side. */
export function parentCells(fineN: number, n: number): Int32Array {
  if (fineN % n !== 0) throw new RangeError(`planet grid n ${fineN} is not a multiple of ${n}`);
  const ratio = fineN / n;
  const out = new Int32Array(6 * fineN * fineN);
  for (let c = 0; c < out.length; c++) out[c] = parentCell(fineN, ratio, c);
  return out;
}

/** Create the cube-sphere cell grid with `n` cells per face side (default 128). */
export function createPlanetGrid(n: number = DEFAULT_PLANET_GRID_N): PlanetGrid {
  return new PlanetGrid(n);
}
