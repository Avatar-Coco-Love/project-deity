/**
 * Cube-face seam scan (M3-12): measures how much a per-cell planet field changes across each of
 * the 12 cube edges compared with how much it changes across ordinary grid lines.
 *
 * For every edge we walk perpendicular "lines" of cells: `depth` cells into face A, the edge, and
 * `depth` cells into face B (the cell across the edge is found through the grid's own neighbour
 * table, and the walk into face B goes straight away from the edge in B's frame). Every step
 * along such a line has a signed offset from the edge: offset 0 crosses the edge, offset +-k is
 * the k-th step inside a face. Per edge and offset we average the field's step over the lines.
 *
 * The same walk is done across 12 control lines, the two face mid-lines of every face (ordinary
 * grid lines, never seams, with the same geometry: a straight row of cells on both sides). A seam
 * shows as steps near offset 0 that are larger than the steps farther out on the same edge, and
 * larger than the control lines show near their offset 0.
 */

import {
  NEIGHBOUR_DI,
  NEIGHBOUR_DJ,
  NO_NEIGHBOUR,
  type PlanetGrid,
} from '../../../src/world/planetGrid';

/** One perpendicular line of cells across an edge (or control line); `cells[depth - 1]` and
 * `cells[depth]` are the two cells either side of it. */
export interface SeamLine {
  readonly cells: Int32Array;
}

/** A cube edge or control line with its perpendicular lines of cells. */
export interface SeamEdge {
  readonly label: string;
  readonly control: boolean;
  readonly lines: readonly SeamLine[];
}

/** Slot of the direction (di, dj) in the 8-neighbour table. */
function slotOf(di: number, dj: number): number {
  for (let k = 0; k < 8; k++) {
    if (NEIGHBOUR_DI[k] === di && NEIGHBOUR_DJ[k] === dj) return k;
  }
  throw new Error(`no slot for (${di}, ${dj})`);
}

const FACE_NAMES = ['PX', 'NX', 'PY', 'NY', 'PZ', 'NZ'];

/** Walks `count` cells from `start` along slot `k` (same face only), returns them in order. */
function walk(grid: PlanetGrid, start: number, k: number, count: number, out: number[]): void {
  let c = start;
  for (let s = 0; s < count; s++) {
    out.push(c);
    if (s === count - 1) break;
    const m = grid.neighbours[c * 8 + k] as number;
    if (m === NO_NEIGHBOUR || grid.faceOfCell(m) !== grid.faceOfCell(c)) {
      throw new Error('walk left the face');
    }
    c = m;
  }
}

/**
 * The 12 cube edges and 12 control lines of `grid`, each with perpendicular lines of `2 * depth`
 * cells. Lines within `cornerSkip` cells of a face corner are left out (the corner cells have
 * only 7 neighbours and their lines are not straight).
 */
export function seamEdges(grid: PlanetGrid, depth: number, cornerSkip = 2): SeamEdge[] {
  const { n } = grid;
  if (2 * depth > n) throw new Error('depth too large for the grid');
  const edges: SeamEdge[] = [];
  const seen = new Set<string>();
  // Sides of a face: outward direction (di, dj) and the along-edge cell generator.
  const sides: { di: number; dj: number; cell: (t: number) => [number, number] }[] = [
    { di: 1, dj: 0, cell: (t) => [n - 1, t] },
    { di: -1, dj: 0, cell: (t) => [0, t] },
    { di: 0, dj: 1, cell: (t) => [t, n - 1] },
    { di: 0, dj: -1, cell: (t) => [t, 0] },
  ];
  for (let f = 0; f < 6; f++) {
    for (const side of sides) {
      const out = slotOf(side.di, side.dj);
      const inward = slotOf(-side.di, -side.dj);
      const [i0, j0] = side.cell(n >> 1);
      const a0 = grid.cellIndex(f as 0, i0, j0);
      const b0 = grid.neighbours[a0 * 8 + out] as number;
      const fb = grid.faceOfCell(b0);
      const key = [f, fb].sort().join('-');
      if (seen.has(key)) continue;
      seen.add(key);
      const lines: SeamLine[] = [];
      for (let t = cornerSkip; t < n - cornerSkip; t++) {
        const [i, j] = side.cell(t);
        const a = grid.cellIndex(f as 0, i, j);
        const b = grid.neighbours[a * 8 + out] as number;
        // Slot of `a` seen from `b`, and B's inward direction (opposite of it).
        let back = -1;
        for (let k = 0; k < 8; k++) if (grid.neighbours[b * 8 + k] === a) back = k;
        if (back < 0 || back % 2 === 1) throw new Error('edge neighbour is not straight across');
        const cellsA: number[] = [];
        walk(grid, a, inward, depth, cellsA);
        const cellsB: number[] = [];
        walk(grid, b, (back + 4) % 8, depth, cellsB);
        lines.push({ cells: Int32Array.from([...cellsA.reverse(), ...cellsB]) });
      }
      edges.push({ label: `${FACE_NAMES[f]}/${FACE_NAMES[fb]}`, control: false, lines });
    }
  }
  // Control lines: the face mid-lines (between rows n/2 - 1 and n/2), across u and across v.
  for (let f = 0; f < 6; f++) {
    for (const acrossU of [true, false]) {
      const lines: SeamLine[] = [];
      for (const mid of [n >> 2, n >> 1, (3 * n) >> 2]) {
        for (let t = cornerSkip; t < n - cornerSkip; t++) {
          const cells: number[] = [];
          for (let s = mid - depth; s < mid + depth; s++) {
            cells.push(acrossU ? grid.cellIndex(f as 0, s, t) : grid.cellIndex(f as 0, t, s));
          }
          lines.push({ cells: Int32Array.from(cells) });
        }
        edges.push({
          label: `${FACE_NAMES[f]} ${acrossU ? 'u' : 'v'}${mid}`,
          control: true,
          lines: [...lines],
        });
        lines.length = 0;
      }
    }
  }
  return edges;
}

/** Per-offset statistics of one field across one edge. */
export interface SeamProfile {
  /** Mean |step| per offset; index `depth - 1 + k` is the step from offset k to k + 1... i.e.
   * `steps[depth - 1]` crosses the edge. Length `2 * depth - 1`. */
  readonly meanAbs: Float64Array;
  /** Share of lines where the step changes the (categorical) value. */
  readonly changed: Float64Array;
}

/**
 * Step statistics of `field` along the lines of `edge`. Lines where `skip(cell)` is true for any
 * cell are ignored (e.g. NaN fields).
 */
export function seamProfile(field: ArrayLike<number>, edge: SeamEdge): SeamProfile {
  const len = (edge.lines[0]?.cells.length ?? 0) - 1;
  const meanAbs = new Float64Array(len);
  const changed = new Float64Array(len);
  const counts = new Float64Array(len);
  for (const line of edge.lines) {
    const c = line.cells;
    for (let s = 0; s < len; s++) {
      const a = field[c[s] as number] as number;
      const b = field[c[s + 1] as number] as number;
      if (Number.isNaN(a) || Number.isNaN(b)) continue;
      meanAbs[s] = (meanAbs[s] as number) + Math.abs(b - a);
      changed[s] = (changed[s] as number) + (a !== b ? 1 : 0);
      counts[s] = (counts[s] as number) + 1;
    }
  }
  for (let s = 0; s < len; s++) {
    const k = counts[s] as number;
    meanAbs[s] = k > 0 ? (meanAbs[s] as number) / k : 0;
    changed[s] = k > 0 ? (changed[s] as number) / k : 0;
  }
  return { meanAbs, changed };
}

/** Mean of the lowest `1 - trim` share of `values` (sorts in place). */
function trimmedMean(values: number[], trim: number): number {
  values.sort((x, y) => x - y);
  const keep = Math.max(1, Math.ceil(values.length * (1 - trim)));
  let sum = 0;
  for (let i = 0; i < keep; i++) sum += values[i] as number;
  return sum / keep;
}

/**
 * Seam ratio of `field` across `edge`: the mean |step| across the edge divided by the mean |step|
 * one and two cells either side of it on the same lines (`eps` is added to both, so flat or
 * mostly-zero fields read ~1). For categorical fields the "step" is 1 when the value changes and
 * `eps` is a prior share of changes. Both means drop the largest `trim` share of lines: a seam
 * runs along the whole edge, while a small feature that happens to touch it (an islet next to the
 * edge) covers only a few lines. ~1 = no seam; a seam (a value jump along the edge) is > 1.
 */
export function seamRatio(
  field: ArrayLike<number>,
  edge: SeamEdge,
  categorical: boolean,
  eps: number,
  trim = 0.1,
): number {
  const cut = (edge.lines[0]?.cells.length ?? 0) / 2 - 1;
  const across: number[] = [];
  const near: number[] = [];
  const steps = [0, 0, 0, 0, 0];
  for (const line of edge.lines) {
    const c = line.cells;
    let ok = true;
    for (let k = -2; k <= 2; k++) {
      const a = field[c[cut + k] as number] as number;
      const b = field[c[cut + k + 1] as number] as number;
      if (!Number.isFinite(a) || !Number.isFinite(b)) ok = false;
      steps[k + 2] = categorical ? (a !== b ? 1 : 0) : Math.abs(b - a);
    }
    if (!ok) continue;
    across.push(steps[2] as number);
    near.push(
      ((steps[0] as number) + (steps[1] as number) + (steps[3] as number) + (steps[4] as number)) /
        4,
    );
  }
  if (across.length === 0) return 1;
  return (trimmedMean(across, trim) + eps) / (trimmedMean(near, trim) + eps);
}
