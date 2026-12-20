/** Grid geometry helpers for hydrology (true distances between cell centers). */

import { PLANET_RADIUS_M } from '../../../shared/scale';
import type { PlanetGrid } from '../../planetGrid';

/** Great-circle distance in metres between the centers of cells `a` and `b`. */
export function cellDistanceM(grid: PlanetGrid, a: number, b: number): number {
  const c = grid.centers;
  const dx = (c[3 * a] as number) - (c[3 * b] as number);
  const dy = (c[3 * a + 1] as number) - (c[3 * b + 1] as number);
  const dz = (c[3 * a + 2] as number) - (c[3 * b + 2] as number);
  const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return 2 * Math.asin(Math.min(1, chord * 0.5)) * PLANET_RADIUS_M;
}

/** Square metres per steradian of cell area (`PLANET_RADIUS_M^2`). */
export const M2_PER_SR = PLANET_RADIUS_M * PLANET_RADIUS_M;

/** Square kilometres per steradian of cell area. */
export const KM2_PER_SR = M2_PER_SR / 1e6;

/**
 * Great-circle distance in metres from each cell to each of its 8 neighbour slots
 * (`[cell * 8 + k]`, 0 for `NO_NEIGHBOUR` slots). 6 MiB at n = 128; built once per hydrology run
 * so the routing passes skip the trigonometry.
 */
export function neighbourDistancesM(grid: PlanetGrid): Float64Array {
  const { cellCount, neighbours } = grid;
  const out = new Float64Array(cellCount * 8);
  for (let c = 0; c < cellCount; c++) {
    for (let k = 0; k < 8; k++) {
      const nb = neighbours[c * 8 + k] as number;
      if (nb >= 0) out[c * 8 + k] = cellDistanceM(grid, c, nb);
    }
  }
  return out;
}
