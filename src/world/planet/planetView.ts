/**
 * Read-side view of `PlanetData`: the grid rebuilt from the transferred buffers (no geometry
 * recomputation) plus field lookups and interpolated sampling. Pure; safe on any thread.
 */

import { PlanetGrid } from '../planetGrid';
import { PLANET_GEN_VERSION, type PlanetData, type PlanetFieldName } from './planetData';

export interface PlanetView {
  readonly data: PlanetData;
  readonly grid: PlanetGrid;
  /** The raw per-cell field. */
  field(name: PlanetFieldName): PlanetData['fields'][PlanetFieldName];
  /** Field value of the cell containing the direction (x, y, z). */
  cellValue(name: PlanetFieldName, x: number, y: number, z: number): number;
  /** Field interpolated at the unit direction (x, y, z) (`PlanetGrid.sampleField`). */
  sample(name: PlanetFieldName, x: number, y: number, z: number): number;
}

/**
 * Wraps `data` for reading. Throws if `data.version` is not the current `PLANET_GEN_VERSION`
 * (stale cache) or the grid does not match.
 */
export function createPlanetView(data: PlanetData): PlanetView {
  if (data.version !== PLANET_GEN_VERSION) {
    throw new Error(
      `PlanetData version ${data.version} != PLANET_GEN_VERSION ${PLANET_GEN_VERSION}`,
    );
  }
  const grid = PlanetGrid.fromBuffers(data.grid);
  if (grid.n !== data.gridN || grid.cellCount !== data.cellCount) {
    throw new Error('PlanetData grid does not match gridN');
  }
  return {
    data,
    grid,
    field: (name) => data.fields[name],
    cellValue: (name, x, y, z) => data.fields[name][grid.cellOf(x, y, z)] as number,
    sample: (name, x, y, z) => grid.sampleField(data.fields[name], x, y, z),
  };
}
