/**
 * Coarse latitude-longitude grids shared by the planet's coarse physics (M3-03 ocean currents,
 * M3-15 pressure-driven winds): cell `(i, j)` at `j * lonCells + i`, longitude
 * `-pi + (i + 0.5) dLon` (shared conventions: 0 along +Z, eastward), latitude
 * `-maxLat + (j + 0.5) dLat`, longitude periodic. Independent of the planet grid's `n`.
 */

import type { PlanetGrid } from '../planetGrid';

/** Coarse latitude-longitude grid geometry. */
export interface LatLonGridShape {
  readonly lonCells: number;
  readonly latCells: number;
  /** Polar limit of the rows (radians). */
  readonly maxLat: number;
  /** Cell sizes (radians). */
  readonly dLon: number;
  readonly dLat: number;
}

/** The shape of a grid with `lonCells` x `latCells` cells covering `-maxLatDeg..maxLatDeg`. */
export function latLonGridShape(
  lonCells: number,
  latCells: number,
  maxLatDeg: number,
): LatLonGridShape {
  const maxLat = (maxLatDeg * Math.PI) / 180;
  return {
    lonCells,
    latCells,
    maxLat,
    dLon: (2 * Math.PI) / lonCells,
    dLat: (2 * maxLat) / latCells,
  };
}

/** Latitude (radians) of row `j`. */
export function rowLatitude(shape: LatLonGridShape, j: number): number {
  return -shape.maxLat + (j + 0.5) * shape.dLat;
}

/** Longitude (radians) of column `i`. */
export function columnLongitude(shape: LatLonGridShape, i: number): number {
  return -Math.PI + (i + 0.5) * shape.dLon;
}

/** Latitude and longitude (radians) of every planet cell centre, interleaved. */
export function cellLatLons(grid: PlanetGrid): Float64Array {
  const { centers, cellCount } = grid;
  const out = new Float64Array(2 * cellCount);
  for (let c = 0; c < cellCount; c++) {
    const y = centers[3 * c + 1] as number;
    out[2 * c] = Math.asin(y < -1 ? -1 : y > 1 ? 1 : y);
    out[2 * c + 1] = Math.atan2(centers[3 * c] as number, centers[3 * c + 2] as number);
  }
  return out;
}
