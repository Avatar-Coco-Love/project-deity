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

/**
 * Bilinear interpolation of the coarse `values` between cell centres at (`lat`, `lon`) radians:
 * periodic in longitude; rows beyond the polar limit read 0 (the value fades out over half a
 * row there).
 */
export function sampleLatLonGrid(
  shape: LatLonGridShape,
  values: ArrayLike<number>,
  lat: number,
  lon: number,
): number {
  const { lonCells: ni, latCells: nj, dLon, dLat, maxLat } = shape;
  const y = (lat + maxLat) / dLat - 0.5;
  if (y <= -1 || y >= nj) return 0;
  const x = (lon + Math.PI) / dLon - 0.5;
  const j0 = Math.floor(y);
  const i0f = Math.floor(x);
  const ty = y - j0;
  const tx = x - i0f;
  const i0 = ((i0f % ni) + ni) % ni;
  const i1 = i0 === ni - 1 ? 0 : i0 + 1;
  let v = 0;
  for (let dj = 0; dj < 2; dj++) {
    const j = j0 + dj;
    if (j < 0 || j >= nj) continue;
    const wy = dj === 0 ? 1 - ty : ty;
    v += wy * ((1 - tx) * (values[j * ni + i0] as number) + tx * (values[j * ni + i1] as number));
  }
  return v;
}
