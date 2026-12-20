/**
 * Per-cell geometry of the weather grid (M2-10), built once: tangent frames, latitude, the
 * upwind advection stencil (also used for central-difference gradients). Pure, typed arrays only.
 */

import type { PlanetGrid } from '../../world/planetGrid';

/** Neighbour slots along the face axes: E (+u), N (+v), W (-u), S (-v). */
const AXIS_SLOTS = [0, 2, 4, 6] as const;

export interface WeatherStencils {
  readonly cellCount: number;
  /** Latitude (rad) of each cell center. */
  readonly lat: Float64Array;
  /** Unit east and north tangent vectors, xyz interleaved. */
  readonly east: Float64Array;
  readonly north: Float64Array;
  /** Axis neighbours E, N, W, S per cell (4 per cell). */
  readonly axis: Int32Array;
  /**
   * Inverse of the 2 x 2 matrix whose columns are the (east, north) displacements (radians) to
   * the E and N neighbours, row-major (4 per cell): `[a, b] = inv * [dEast, dNorth]` decomposes a
   * displacement along the two face axes.
   */
  readonly axisInverse: Float64Array;
}

/** Tangent displacement (east, north; radians along the great circle) from cell a to cell b. */
function displacement(
  centers: Float64Array,
  east: Float64Array,
  north: Float64Array,
  a: number,
  b: number,
  out: Float64Array,
): void {
  const px = centers[3 * a] as number;
  const py = centers[3 * a + 1] as number;
  const pz = centers[3 * a + 2] as number;
  const qx = centers[3 * b] as number;
  const qy = centers[3 * b + 1] as number;
  const qz = centers[3 * b + 2] as number;
  const d = px * qx + py * qy + pz * qz;
  const vx = qx - px * d;
  const vy = qy - py * d;
  const vz = qz - pz * d;
  const len = Math.hypot(vx, vy, vz);
  const ang = Math.acos(Math.min(1, Math.max(-1, d)));
  const k = len > 0 ? ang / len : 0;
  out[0] =
    k *
    (vx * (east[3 * a] as number) +
      vy * (east[3 * a + 1] as number) +
      vz * (east[3 * a + 2] as number));
  out[1] =
    k *
    (vx * (north[3 * a] as number) +
      vy * (north[3 * a + 1] as number) +
      vz * (north[3 * a + 2] as number));
}

export function buildWeatherStencils(grid: PlanetGrid): WeatherStencils {
  const N = grid.cellCount;
  const { centers, neighbours } = grid;
  const lat = new Float64Array(N);
  const east = new Float64Array(3 * N);
  const north = new Float64Array(3 * N);
  for (let c = 0; c < N; c++) {
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    lat[c] = Math.asin(Math.max(-1, Math.min(1, y)));
    // east = normalize(Y x p) = (z, 0, -x) / |.|; never at a pole (no cell center there).
    const el = Math.hypot(x, z);
    const ex = z / el;
    const ez = -x / el;
    east[3 * c] = ex;
    east[3 * c + 1] = 0;
    east[3 * c + 2] = ez;
    // north = p x east
    north[3 * c] = y * ez;
    north[3 * c + 1] = z * ex - x * ez;
    north[3 * c + 2] = -y * ex;
  }
  const axis = new Int32Array(4 * N);
  const axisInverse = new Float64Array(4 * N);
  const dE = new Float64Array(2);
  const dN = new Float64Array(2);
  for (let c = 0; c < N; c++) {
    for (let k = 0; k < 4; k++)
      axis[4 * c + k] = neighbours[8 * c + (AXIS_SLOTS[k] as number)] as number;
    displacement(centers, east, north, c, axis[4 * c] as number, dE);
    displacement(centers, east, north, c, axis[4 * c + 1] as number, dN);
    // columns dE, dN: M = [[dE0, dN0], [dE1, dN1]]
    const det = (dE[0] as number) * (dN[1] as number) - (dN[0] as number) * (dE[1] as number);
    axisInverse[4 * c] = (dN[1] as number) / det;
    axisInverse[4 * c + 1] = -(dN[0] as number) / det;
    axisInverse[4 * c + 2] = -(dE[1] as number) / det;
    axisInverse[4 * c + 3] = (dE[0] as number) / det;
  }
  return { cellCount: N, lat, east, north, axis, axisInverse };
}
