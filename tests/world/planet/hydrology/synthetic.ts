/** Synthetic elevation fields on small planet grids for hydrology tests. */

import { hashToUnit } from '../../../../src/shared/rng';
import { type PlanetGrid, createPlanetGrid } from '../../../../src/world/planetGrid';

export interface Polar {
  /** Angle from the north pole (+Y), radians. */
  r: number;
  /** Longitude, 0 at +Z, increasing toward +X. */
  lon: number;
}

export function polarOf(grid: PlanetGrid, c: number): Polar {
  const x = grid.centers[3 * c] as number;
  const y = grid.centers[3 * c + 1] as number;
  const z = grid.centers[3 * c + 2] as number;
  return { r: Math.acos(Math.max(-1, Math.min(1, y))), lon: Math.atan2(x, z) };
}

/** Elevation field from a function of the cell center (polar coordinates). */
export function fieldFrom(grid: PlanetGrid, f: (p: Polar, cell: number) => number): Float32Array {
  const out = new Float32Array(grid.cellCount);
  for (let c = 0; c < grid.cellCount; c++) out[c] = f(polarOf(grid, c), c);
  return out;
}

/** Rim height of the bowl: lowest (0.3) at lon 0, 0.6 elsewhere. */
export function bowlRim(lon: number): number {
  return 0.6 - 0.3 * Math.max(0, Math.cos(lon)) ** 4;
}

export const BOWL_R1 = 0.6;
export const BOWL_R2 = 1.9;

/**
 * A crater at the north pole: floor 0.1 rising to a rim at r = BOWL_R1 whose lowest point is at
 * lon 0; outside, land falls linearly to the coast at r = BOWL_R2; ocean (-0.2) beyond.
 */
export function bowlPlanet(n = 16): { grid: PlanetGrid; elevation: Float32Array } {
  const grid = createPlanetGrid(n);
  const elevation = fieldFrom(grid, ({ r, lon }) => {
    const rim = bowlRim(lon);
    if (r < BOWL_R1) return 0.1 + (rim - 0.1) * (r / BOWL_R1) ** 2;
    if (r < BOWL_R2) return rim * (1 - (r - BOWL_R1) / (BOWL_R2 - BOWL_R1)) + 0.001;
    return -0.2;
  });
  return { grid, elevation };
}

/**
 * A rough continent: a dome over the northern hemisphere plus hashed per-cell noise (many pits,
 * flats and ridges), ocean in the south.
 */
export function roughPlanet(n = 12, salt = 1): { grid: PlanetGrid; elevation: Float32Array } {
  const grid = createPlanetGrid(n);
  const elevation = fieldFrom(grid, ({ r }, c) => {
    if (r > 1.9) return -0.3;
    return 0.6 * Math.cos((r / 1.9) * (Math.PI / 2)) + 0.25 * hashToUnit(salt, c) + 0.001;
  });
  return { grid, elevation };
}

/** Sum of elevation x area over land cells (elevation >= 0). */
export function landVolume(grid: PlanetGrid, elevation: ArrayLike<number>): number {
  let v = 0;
  for (let c = 0; c < grid.cellCount; c++) {
    const e = elevation[c] as number;
    if (e >= 0) v += e * (grid.areas[c] as number);
  }
  return v;
}

/** Follows `flowTo` from `c`; returns the terminal cell, or -1 if `limit` steps are exceeded. */
export function terminalOf(flowTo: Int32Array, c: number, limit = flowTo.length): number {
  let cur = c;
  for (let s = 0; s <= limit; s++) {
    const next = flowTo[cur] as number;
    if (next < 0) return cur;
    cur = next;
  }
  return -1;
}
