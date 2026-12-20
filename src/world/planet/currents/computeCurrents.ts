/**
 * `computeCurrents(grid, elevation)`: the M3-03 ocean currents on the planet grid. Bins the
 * planet's ocean mask onto the coarse latitude-longitude grid of {@link solveOceanCurrents},
 * solves the currents and the sea-surface temperature anomaly there, and interpolates them back
 * to every planet cell. Pure and deterministic (no randomness), typed arrays only.
 * See docs/ARCHITECTURE.md, "Ocean currents".
 */

import type { PlanetGrid } from '../../planetGrid';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from '../climate/params';
import { type OceanCurrentsResult, oceanGridShape, solveOceanCurrents } from './oceanCurrents';
import { type CurrentsParams, DEFAULT_CURRENTS_PARAMS } from './params';

/** Output of {@link computeCurrents}; per planet cell. */
export interface CurrentsResult {
  /** Surface current toward the east / north (m/s); 0 on land. */
  readonly currentEast: Float32Array;
  readonly currentNorth: Float32Array;
  /**
   * Sea-surface temperature anomaly (C) against the latitude's temperature on ocean cells; on
   * land the anomaly coastal air brings (the nearby sea's, fading inland over a few coarse
   * cells; the climate weights it by `1 - continentality`).
   */
  readonly sstAnomaly: Float32Array;
  /** The coarse solution (tests, debugging). */
  readonly coarse: OceanCurrentsResult;
  /** The coarse ocean mask it was solved on. */
  readonly coarseOcean: Uint8Array;
}

/** Latitude and longitude (radians) of every cell centre, interleaved. */
function cellLatLons(grid: PlanetGrid): Float64Array {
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
 * The coarse ocean mask of a planet: a coarse cell is ocean when at least `oceanShare` of the
 * planet cells whose centres fall in it are ocean (`elevation < 0`); a coarse cell with no planet
 * cell centre (small planet grids) takes the planet cell under its own centre.
 */
export function coarseOceanMask(
  grid: PlanetGrid,
  elevation: Float32Array,
  params: CurrentsParams = DEFAULT_CURRENTS_PARAMS,
  latLon: Float64Array = cellLatLons(grid),
): Uint8Array {
  const shape = oceanGridShape(params);
  const { lonCells: ni, latCells: nj, dLon, dLat, maxLat } = shape;
  const total = new Uint16Array(ni * nj);
  const wet = new Uint16Array(ni * nj);
  for (let c = 0; c < grid.cellCount; c++) {
    const j = Math.floor(((latLon[2 * c] as number) + maxLat) / dLat);
    if (j < 0 || j >= nj) continue;
    const i = Math.min(ni - 1, Math.floor(((latLon[2 * c + 1] as number) + Math.PI) / dLon));
    const k = j * ni + i;
    total[k] = (total[k] as number) + 1;
    if ((elevation[c] as number) < 0) wet[k] = (wet[k] as number) + 1;
  }
  const ocean = new Uint8Array(ni * nj);
  for (let j = 0; j < nj; j++) {
    const lat = -maxLat + (j + 0.5) * dLat;
    for (let i = 0; i < ni; i++) {
      const k = j * ni + i;
      const t = total[k] as number;
      if (t > 0) {
        ocean[k] = (wet[k] as number) >= params.oceanShare * t ? 1 : 0;
      } else {
        const lon = -Math.PI + (i + 0.5) * dLon;
        const cl = Math.cos(lat);
        const cell = grid.cellOf(cl * Math.sin(lon), Math.sin(lat), cl * Math.cos(lon));
        ocean[k] = (elevation[cell] as number) < 0 ? 1 : 0;
      }
    }
  }
  return ocean;
}

/**
 * Computes the currents of `grid` with normalized `elevation` (< 0 = ocean). `report(fraction)`
 * is called as work proceeds.
 */
export function computeCurrents(
  grid: PlanetGrid,
  elevation: Float32Array,
  params: CurrentsParams = DEFAULT_CURRENTS_PARAMS,
  report: (fraction: number) => void = () => {},
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): CurrentsResult {
  const n = grid.cellCount;
  if (elevation.length !== n) throw new Error('elevation length does not match the grid');
  const latLon = cellLatLons(grid);
  const coarseOcean = coarseOceanMask(grid, elevation, params, latLon);
  report(0.2);
  const coarse = solveOceanCurrents(coarseOcean, params, climate);
  report(0.8);

  // Bilinear interpolation between coarse cell centres (periodic in longitude; rows beyond the
  // polar limit read 0, so everything fades out over half a row there).
  const { lonCells: ni, latCells: nj, dLon, dLat, maxLat } = coarse.shape;
  const currentEast = new Float32Array(n);
  const currentNorth = new Float32Array(n);
  const sstAnomaly = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const y = ((latLon[2 * c] as number) + maxLat) / dLat - 0.5;
    if (y <= -1 || y >= nj) continue;
    const x = ((latLon[2 * c + 1] as number) + Math.PI) / dLon - 0.5;
    const j0 = Math.floor(y);
    const i0f = Math.floor(x);
    const ty = y - j0;
    const tx = x - i0f;
    const i0 = ((i0f % ni) + ni) % ni;
    const i1 = i0 === ni - 1 ? 0 : i0 + 1;
    let e = 0;
    let no = 0;
    let a = 0;
    for (let dj = 0; dj < 2; dj++) {
      const j = j0 + dj;
      if (j < 0 || j >= nj) continue;
      const wy = dj === 0 ? 1 - ty : ty;
      const k0 = j * ni + i0;
      const k1 = j * ni + i1;
      const w0 = wy * (1 - tx);
      const w1 = wy * tx;
      e += w0 * (coarse.east[k0] as number) + w1 * (coarse.east[k1] as number);
      no += w0 * (coarse.north[k0] as number) + w1 * (coarse.north[k1] as number);
      a += w0 * (coarse.sstAnomaly[k0] as number) + w1 * (coarse.sstAnomaly[k1] as number);
    }
    sstAnomaly[c] = a;
    if ((elevation[c] as number) < 0) {
      currentEast[c] = e;
      currentNorth[c] = no;
    }
  }
  report(1);
  return { currentEast, currentNorth, sstAnomaly, coarse, coarseOcean };
}
