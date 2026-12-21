/**
 * Shared synthetic planet for the coarse climate physics tests (M3-03 currents, M3-15 winds): an
 * aquaplanet with two meridional continents from 55 S to 55 N, A at lon -30..0 and B at lon
 * 120..150 (basins 120 and 180 degrees wide, open polar channels). M3-15 adds an optional large
 * tropical continent C (5-35 N, lon 40..100) north of the equatorial ocean, for monsoons.
 */

import { type PlanetGrid, createPlanetGrid } from '../../../src/world/planetGrid';

export const DEG = 180 / Math.PI;

/** Whether (lat, lon) in degrees is land on the fixture. */
export function isFixtureLand(latDeg: number, lonDeg: number, tropical = false): boolean {
  if (tropical && latDeg > 5 && latDeg < 35 && lonDeg > 40 && lonDeg < 100) return true;
  return Math.abs(latDeg) < 55 && ((lonDeg > -30 && lonDeg < 0) || (lonDeg > 120 && lonDeg < 150));
}

/** Latitude and longitude (degrees) of a planet cell centre. */
export function cellLatLonDeg(grid: PlanetGrid, c: number): [number, number] {
  const x = grid.centers[3 * c] as number;
  const y = grid.centers[3 * c + 1] as number;
  const z = grid.centers[3 * c + 2] as number;
  return [Math.asin(y) * DEG, Math.atan2(x, z) * DEG];
}

/** Fixture elevation on `grid`: land 0.05, ocean -0.5. */
export function fixtureElevation(grid: PlanetGrid, tropical = false): Float32Array {
  const e = new Float32Array(grid.cellCount);
  for (let c = 0; c < grid.cellCount; c++) {
    const [la, lo] = cellLatLonDeg(grid, c);
    e[c] = isFixtureLand(la, lo, tropical) ? 0.05 : -0.5;
  }
  return e;
}

/** The n = 32 planet grid the fixture tests share. */
export const FIXTURE_GRID = createPlanetGrid(32);
