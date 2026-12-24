/** Ground slope of planet cells, for the generation stages. Pure, typed arrays only. */

import { PLANET_RADIUS_M, elevationToMetres } from '../shared/scale';
import type { PlanetGrid } from './planetGrid';

/**
 * `slope(cell)`, rise over run: the central-difference gradient over the E/W and N/S neighbours,
 * with the ground at sea level where a cell is sea.
 */
export function createCellSlope(
  grid: PlanetGrid,
  elevation: Float32Array,
): (cell: number) => number {
  const { centers, neighbours } = grid;
  const ground = new Float32Array(grid.cellCount);
  for (let c = 0; c < ground.length; c++) {
    ground[c] = elevationToMetres(Math.max(0, elevation[c] as number));
  }
  const chord = (a: number, b: number): number => {
    const dx = (centers[3 * a] as number) - (centers[3 * b] as number);
    const dy = (centers[3 * a + 1] as number) - (centers[3 * b + 1] as number);
    const dz = (centers[3 * a + 2] as number) - (centers[3 * b + 2] as number);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  // Central difference over neighbour slots a and b (E/W: 0/4, N/S: 2/6).
  const axis = (c: number, a: number, b: number): number => {
    const na = neighbours[8 * c + a] as number;
    const nb = neighbours[8 * c + b] as number;
    if (na < 0 || nb < 0) return 0;
    const run = (chord(na, c) + chord(nb, c)) * PLANET_RADIUS_M;
    return ((ground[na] as number) - (ground[nb] as number)) / run;
  };
  return (c) => Math.hypot(axis(c, 0, 4), axis(c, 2, 6));
}
