/**
 * Fog of war (M4-01): which parts of the planet have been revealed, on a coarse {@link PlanetGrid}
 * of its own (n = 64: 24,576 cells of ~160 m). Owned by the sim, read by render and UI as a
 * {@link FogView} (`SimView.fog`). Pure and deterministic. See docs/ARCHITECTURE.md, "Fog of war".
 */

import type { SurfacePoint } from '../../shared/types';
import { PlanetGrid } from '../../world/planetGrid';

/** Default cells per cube-face side. */
export const FOG_GRID_N = 64;

/** Cell values. */
export const FOG_HIDDEN = 0;
export const FOG_REVEALED = 255;

/** The fog as plain data: an immutable snapshot (a reveal makes a new one). */
export interface FogView {
  /** Cells per cube-face side. */
  readonly n: number;
  /** Per cell of `fogGeometry(n)`: {@link FOG_HIDDEN} or {@link FOG_REVEALED}. Do not write. */
  readonly cells: Uint8Array;
  /** Changes exactly when `cells` does. */
  readonly version: number;
}

export interface FogGrid {
  /** Current snapshot (the same object until something is revealed). Save its `cells`. */
  readonly view: FogView;
  /**
   * Reveals every cell whose centre is within the great-circle distance `radiusRad` of `center`
   * (any non-zero length); returns how many were hidden until now.
   */
  reveal(center: SurfacePoint, radiusRad: number): number;
  /** Whether the cell containing the direction is revealed. */
  isRevealed(x: number, y: number, z: number): boolean;
  /** Revealed share of the planet's area, 0..1. */
  revealedFraction(): number;
}

/** Cells of a fog with `n` cells per face side. */
export const fogCellCount = (n: number): number => 6 * n * n;

const geometries = new Map<number, PlanetGrid>();

/** The (shared, cached) cell geometry of a fog with `n` cells per face side. */
export function fogGeometry(n: number): PlanetGrid {
  let grid = geometries.get(n);
  if (!grid) {
    grid = new PlanetGrid(n);
    geometries.set(n, grid);
  }
  return grid;
}

/** Whether the direction is revealed; without a fog (null) everything is. */
export function isRevealedIn(fog: FogView | null, x: number, y: number, z: number): boolean {
  return fog === null || fog.cells[fogGeometry(fog.n).cellOf(x, y, z)] !== FOG_HIDDEN;
}

/** Creates a fog: all hidden, or with the `cells` of a saved {@link FogView} (copied). */
export function createFogGrid(n: number = FOG_GRID_N, saved?: Uint8Array): FogGrid {
  const grid = fogGeometry(n);
  if (saved && saved.length !== grid.cellCount) {
    throw new RangeError(`fog of ${saved.length} cells does not fit n = ${n}`);
  }
  const start = new Uint8Array(grid.cellCount);
  // Anything but 0 counts as revealed, so the values stay the two documented ones.
  if (saved) for (let c = 0; c < start.length; c++) start[c] = saved[c] ? FOG_REVEALED : FOG_HIDDEN;
  let view: FogView = Object.freeze({ n, cells: start, version: 0 });

  return {
    get view() {
      return view;
    },
    reveal(center, radiusRad) {
      const len = Math.hypot(center.x, center.y, center.z);
      if (!(len > 0) || !(radiusRad >= 0)) return 0;
      const x = center.x / len;
      const y = center.y / len;
      const z = center.z / len;
      // Compared as squared chords: exact for small radii, where cosines are all close to 1.
      const chord = 2 * Math.sin(Math.min(radiusRad, Math.PI) / 2);
      const limit = radiusRad >= Math.PI ? Infinity : chord * chord;
      const { centers } = grid;
      let cells: Uint8Array | null = null;
      let revealed = 0;
      for (let c = 0; c < grid.cellCount; c++) {
        if (view.cells[c] !== FOG_HIDDEN) continue;
        const dx = (centers[3 * c] as number) - x;
        const dy = (centers[3 * c + 1] as number) - y;
        const dz = (centers[3 * c + 2] as number) - z;
        if (dx * dx + dy * dy + dz * dz > limit) continue;
        cells ??= view.cells.slice();
        cells[c] = FOG_REVEALED;
        revealed++;
      }
      if (cells) view = Object.freeze({ n, cells, version: view.version + 1 });
      return revealed;
    },
    isRevealed: (x, y, z) => isRevealedIn(view, x, y, z),
    revealedFraction() {
      let open = 0;
      let all = 0;
      for (let c = 0; c < grid.cellCount; c++) {
        const area = grid.areas[c] as number;
        all += area;
        if (view.cells[c] !== FOG_HIDDEN) open += area;
      }
      return open / all;
    },
  };
}
