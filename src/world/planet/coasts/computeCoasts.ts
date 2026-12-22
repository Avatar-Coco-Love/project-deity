/**
 * Coasts (M3-02): continental shelf shaping (`shelf` stage) and per-cell coast classification
 * with wave exposure (`coasts` stage). Pure, deterministic, no randomness; typed arrays only.
 * See docs/ARCHITECTURE.md, "Coasts".
 */

import { localEastNorth } from '../../../shared/cubeSphere';
import { PLANET_RADIUS_M, elevationToMetres, metresToElevation } from '../../../shared/scale';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
import { DistanceScratch, nearestSourceDistance } from '../tectonics/graph';
import { COAST_PRIORITY, classifyCoast } from './classify';
import { DEFAULT_COAST_PARAMS, type CoastParams } from './params';

/** 1 on open-sea cells (elevation < 0 and not a lake), 0 elsewhere. */
export function oceanMask(elevation: Float32Array, lakeId: Int32Array): Uint8Array {
  const n = elevation.length;
  const out = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    out[c] = (elevation[c] as number) < 0 && (lakeId[c] as number) < 0 ? 1 : 0;
  }
  return out;
}

/** 1 on land cells (not ocean, not lake) with an ocean neighbour. */
function landShoreMask(grid: PlanetGrid, ocean: Uint8Array, lakeId: Int32Array): Uint8Array {
  const { cellCount, neighbours } = grid;
  const out = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    if (ocean[c] === 1 || (lakeId[c] as number) >= 0) continue;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d !== NO_NEIGHBOUR && ocean[d] === 1) {
        out[c] = 1;
        break;
      }
    }
  }
  return out;
}

/**
 * Shapes the continental shelf in place (`shelf` stage): ocean cells within the shelf width of
 * the coast get the depth profile `shelfCoastDepthM` (one cell off the coast) deepening linearly
 * to `shelfBreakDepthM` at the shelf width, then blend back into the tectonic floor over
 * `shelfSlopeWidth` (smoothstep). The width is `shelfWidthPassive` cells, narrowing to
 * `shelfWidthActive` within `activeMarginReach` cells of a convergent plate boundary (trenches
 * and coastal ranges have narrow shelves). Ocean cells stay at least `minDepthM` deep, and
 * first-ring cells deep enough that the drawn coastline moves at most `shelfCoastShift` of a cell
 * (M3-12: a constant shallow first ring pinned every coast to the ocean cell centres, so coasts
 * along grid lines were drawn ruler-straight). Land and lake cells are untouched. `boundary` may be null (all margins passive).
 */
export function shapeShelf(
  grid: PlanetGrid,
  elevation: Float32Array,
  lakeId: Int32Array,
  boundary: Uint8Array | null,
  params: CoastParams = DEFAULT_COAST_PARAMS,
): void {
  const n = grid.cellCount;
  const cell = Math.PI / 2 / grid.n;
  const ocean = oceanMask(elevation, lakeId);
  const sources = landShoreMask(grid, ocean, lakeId);
  const scratch = new DistanceScratch(grid);
  const dist = new Float32Array(n);
  const src = new Int32Array(n);
  const maxWidth = Math.max(params.shelfWidthPassive, params.shelfWidthActive);
  nearestSourceDistance(grid, sources, scratch, dist, src, {
    maxDistance: (maxWidth + params.shelfSlopeWidth + 1) * cell,
  });
  let active: Float32Array | null = null;
  if (boundary) {
    const conv = new Uint8Array(n);
    let any = false;
    for (let c = 0; c < n; c++) {
      if (boundary[c] === 1) {
        conv[c] = 1;
        any = true;
      }
    }
    if (any) {
      active = new Float32Array(n);
      nearestSourceDistance(grid, conv, scratch, active, src, {
        maxDistance: (params.activeMarginReach + 1) * cell,
      });
    }
  }
  // Deepest each first-ring ocean cell must stay so the coastline (the zero crossing towards
  // each land neighbour in E / N / W / S, as the bilinear sampler draws it) moves at most
  // `shelfCoastShift` of a cell seaward (M3-12). Computed on the unshaped floor.
  const keep = new Float32Array(n);
  const neighbours = grid.neighbours;
  for (let c = 0; c < n; c++) {
    if (ocean[c] === 0) continue;
    const b0 = elevation[c] as number;
    let bound = 0;
    for (let k = 0; k < 8; k += 2) {
      const m = neighbours[c * 8 + k] as number;
      if (m === NO_NEIGHBOUR || sources[m] === 0) continue;
      const a = elevation[m] as number;
      if (!(a > 0)) continue;
      const t0 = a / (a - b0);
      const t1 = Math.min(1, t0 + params.shelfCoastShift);
      const b = (-a * (1 - t1)) / t1;
      if (b < bound) bound = b;
    }
    keep[c] = bound;
  }
  const coastDepth = metresToElevation(params.shelfCoastDepthM);
  const breakDepth = metresToElevation(params.shelfBreakDepthM);
  const minDepth = metresToElevation(params.minDepthM);
  for (let c = 0; c < n; c++) {
    if (ocean[c] === 0) continue;
    const d = (dist[c] as number) / cell;
    if (!(d < Infinity)) continue;
    let width = params.shelfWidthPassive;
    if (active) {
      const a = (active[c] as number) / cell;
      const t = 1 - smooth(0.5 * params.activeMarginReach, params.activeMarginReach, a);
      width += (params.shelfWidthActive - params.shelfWidthPassive) * t;
    }
    const w = 1 - smooth(width, width + params.shelfSlopeWidth, d);
    if (w <= 0) continue;
    const u = width > 1 ? Math.min(1, Math.max(0, (d - 1) / (width - 1))) : 1;
    const target = -(coastDepth + (breakDepth - coastDepth) * u);
    const e = elevation[c] as number;
    let shaped = e + (target - e) * w;
    if (shaped > (keep[c] as number)) shaped = keep[c] as number;
    if (shaped > -minDepth) shaped = -minDepth;
    elevation[c] = Math.fround(shaped);
  }
}

/** Scratch for the {@link waveExposure} tangent basis (single-threaded use per worker). */
const BASIS = new Float64Array(6);

/** Inputs of {@link computeCoasts} (planet fields). */
export interface CoastFieldInputs {
  readonly elevation: Float32Array;
  readonly lakeId: Int32Array;
  readonly river: Uint8Array;
  readonly flowTo: Int32Array;
  readonly discharge: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  /**
   * Seasonal winds (M3-15, `Season` order; optional): when given, the exposure is the mean of the
   * seasons' exposures ({@link seasonalWaveExposure}) instead of that of `windEast` / `windNorth`.
   */
  readonly windSeasons?:
    | {
        readonly east: readonly Float32Array[];
        readonly north: readonly Float32Array[];
      }
    | undefined;
  readonly temperatureMean: Float32Array;
  /** The four seasonal temperatures (any order: only the coldest is used). */
  readonly temperatureSeasons: readonly Float32Array[];
}

/** Result of {@link computeCoasts}. */
export interface CoastResult {
  /** `CoastType` of shore cells (land with an ocean neighbour and ocean with a land one), else 0. */
  readonly coast: Uint8Array;
  /** Wave exposure in [0, 1] of shore cells, 0 elsewhere. */
  readonly coastExposure: Float32Array;
}

/**
 * The wind part of {@link waveExposure} in [0, 1] (before the openness mix): open fetch along the
 * wind (three rays upwind) times the speed factor. `BASIS` must hold the cell's east / north.
 */
function windFetch(
  grid: PlanetGrid,
  ocean: Uint8Array,
  c: number,
  windEast: number,
  windNorth: number,
  params: CoastParams,
): number {
  const speed = Math.hypot(windEast, windNorth);
  if (!(speed > 1e-6)) return 0;
  const cx = grid.centers[3 * c] as number;
  const cy = grid.centers[3 * c + 1] as number;
  const cz = grid.centers[3 * c + 2] as number;
  const ex = BASIS[0] as number;
  const ez = BASIS[2] as number;
  const nx = BASIS[3] as number;
  const ny = BASIS[4] as number;
  const nz = BASIS[5] as number;
  const step = Math.PI / 2 / grid.n;
  // Upwind (where the wind comes from), unit tangent.
  const ux = -(windEast * ex + windNorth * nx) / speed;
  const uy = -(windNorth * ny) / speed;
  const uz = -(windEast * ez + windNorth * nz) / speed;
  // p x u (the tangent 90 degrees from u).
  const vx = cy * uz - cz * uy;
  const vy = cz * ux - cx * uz;
  const vz = cx * uy - cy * ux;
  const ca = Math.cos(params.fetchSpread);
  const sa = Math.sin(params.fetchSpread);
  let wind = 0;
  for (let r = 0; r < 3; r++) {
    const s = r === 0 ? 0 : r === 1 ? sa : -sa;
    const k = r === 0 ? 1 : ca;
    const dx = ux * k + vx * s;
    const dy = uy * k + vy * s;
    const dz = uz * k + vz * s;
    let open = 0;
    for (let i = 1; i <= params.fetchSteps; i++) {
      const a = i * step;
      const co = Math.cos(a);
      const si = Math.sin(a);
      const q = grid.cellOf(cx * co + dx * si, cy * co + dy * si, cz * co + dz * si);
      if (q === c) continue;
      if (ocean[q] === 0) break;
      open++;
    }
    wind += ((r === 0 ? 0.5 : 0.25) * open) / params.fetchSteps;
  }
  return wind * (0.3 + 0.7 * Math.min(1, speed / params.fullWindMs));
}

/** Openness of the cell `c`: share of 8 points `opennessRadius` cells away that are sea. */
function openness(grid: PlanetGrid, ocean: Uint8Array, c: number, params: CoastParams): number {
  const cx = grid.centers[3 * c] as number;
  const cy = grid.centers[3 * c + 1] as number;
  const cz = grid.centers[3 * c + 2] as number;
  const ex = BASIS[0] as number;
  const ez = BASIS[2] as number;
  const nx = BASIS[3] as number;
  const ny = BASIS[4] as number;
  const nz = BASIS[5] as number;
  const a = params.opennessRadius * (Math.PI / 2 / grid.n);
  const co = Math.cos(a);
  const si = Math.sin(a);
  let sea = 0;
  for (let k = 0; k < 8; k++) {
    const t = (k * Math.PI) / 4;
    const te = Math.cos(t);
    const tn = Math.sin(t);
    const dx = ex * te + nx * tn;
    const dy = ny * tn;
    const dz = ez * te + nz * tn;
    if (ocean[grid.cellOf(cx * co + dx * si, cy * co + dy * si, cz * co + dz * si)] === 1) sea++;
  }
  return sea / 8;
}

/**
 * Wave exposure of the cell `c` in [0, 1] for the surface wind (`windEast`, `windNorth`, m/s,
 * tangent components at the cell; any wind field: the caller picks it): open fetch along the
 * wind (three rays upwind, the centre one weighted 1/2, each the share of
 * `fetchSteps` one-cell steps over open sea before land), scaled by the wind speed (`0.3 + 0.7
 * min(1, speed / fullWindMs)`), mixed with the openness (share of 8 points `opennessRadius` cells
 * away that are sea) by `opennessShare`. A lee coast (wind blowing offshore) has no fetch.
 */
export function waveExposure(
  grid: PlanetGrid,
  ocean: Uint8Array,
  c: number,
  windEast: number,
  windNorth: number,
  params: CoastParams = DEFAULT_COAST_PARAMS,
): number {
  // Tangent basis: east, north (shared with the climate's upwind stencil). Until M3-18 north's
  // X / Z components had the wrong sign, which scaled the wind's north part by
  // cos(2 lat) / cos(lat) (zero at 45 degrees, reversed poleward) and tilted the openness ring.
  localEastNorth(
    grid.centers[3 * c] as number,
    grid.centers[3 * c + 1] as number,
    grid.centers[3 * c + 2] as number,
    BASIS,
  );
  const share = params.opennessShare;
  return (
    (1 - share) * windFetch(grid, ocean, c, windEast, windNorth, params) +
    share * openness(grid, ocean, c, params)
  );
}

/**
 * Annual-mean wave exposure of the cell `c` (M3-15) over seasonal winds (`east[s][c]`,
 * `north[s][c]`, any number of seasons): the {@link waveExposure} of each season's wind,
 * averaged (the openness is the same in every season). A coast facing the summer monsoon and
 * sheltered from the winter one is half as exposed as one facing the wind all year.
 */
export function seasonalWaveExposure(
  grid: PlanetGrid,
  ocean: Uint8Array,
  c: number,
  east: readonly Float32Array[],
  north: readonly Float32Array[],
  params: CoastParams = DEFAULT_COAST_PARAMS,
): number {
  localEastNorth(
    grid.centers[3 * c] as number,
    grid.centers[3 * c + 1] as number,
    grid.centers[3 * c + 2] as number,
    BASIS,
  );
  let wind = 0;
  for (let s = 0; s < east.length; s++) {
    wind += windFetch(
      grid,
      ocean,
      c,
      (east[s] as Float32Array)[c] as number,
      (north[s] as Float32Array)[c] as number,
      params,
    );
  }
  const share = params.opennessShare;
  return ((1 - share) * wind) / east.length + share * openness(grid, ocean, c, params);
}

/**
 * Classifies every shore cell (`coasts` stage). Land shore cells (land, not lake, with an ocean
 * neighbour) use {@link classifyCoast} on their slope (the larger of the cell's own height over
 * half a cell and each land neighbour's height over its distance plus half a cell: the coastline
 * lies about half a cell from the shore cell's centre), {@link waveExposure}, annual mean and
 * coldest-season temperature and the largest river mouth (river cell draining into the sea) on
 * the cell or a land neighbour. Ocean shore cells take the most common class of their land shore
 * neighbours (ties by `COAST_PRIORITY`) and the largest of their exposures.
 */
export function computeCoasts(
  grid: PlanetGrid,
  f: CoastFieldInputs,
  params: CoastParams = DEFAULT_COAST_PARAMS,
  report?: (fraction: number) => void,
): CoastResult {
  const { cellCount: n, neighbours, centers } = grid;
  const ocean = oceanMask(f.elevation, f.lakeId);
  const shore = landShoreMask(grid, ocean, f.lakeId);
  const coast = new Uint8Array(n);
  const exposure = new Float32Array(n);
  const half = (0.5 * (Math.PI / 2)) / grid.n;
  const mouth = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (shore[c] === 0 || f.river[c] !== 1) continue;
    const to = f.flowTo[c] as number;
    if (to >= 0 && ocean[to] === 1) mouth[c] = f.discharge[c] as number;
  }
  const seasons = f.temperatureSeasons;
  for (let c = 0; c < n; c++) {
    if (shore[c] === 0) continue;
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    const own = Math.max(0, elevationToMetres(f.elevation[c] as number));
    let slope = own / (half * PLANET_RADIUS_M);
    let mouthQ = mouth[c] as number;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d === NO_NEIGHBOUR || ocean[d] === 1 || (f.lakeId[d] as number) >= 0) continue;
      const dx = (centers[3 * d] as number) - x;
      const dy = (centers[3 * d + 1] as number) - y;
      const dz = (centers[3 * d + 2] as number) - z;
      const run = (Math.sqrt(dx * dx + dy * dy + dz * dz) + half) * PLANET_RADIUS_M;
      const s = Math.max(0, elevationToMetres(f.elevation[d] as number)) / run;
      if (s > slope) slope = s;
      if ((mouth[d] as number) > mouthQ) mouthQ = mouth[d] as number;
    }
    let coldest = Infinity;
    for (const t of seasons) coldest = Math.min(coldest, t[c] as number);
    const ex = f.windSeasons
      ? seasonalWaveExposure(grid, ocean, c, f.windSeasons.east, f.windSeasons.north, params)
      : waveExposure(grid, ocean, c, f.windEast[c] as number, f.windNorth[c] as number, params);
    exposure[c] = ex;
    coast[c] = classifyCoast(
      {
        slope,
        exposure: ex,
        meanC: f.temperatureMean[c] as number,
        coldestC: coldest,
        mouthDischarge: mouthQ,
      },
      params,
    );
    if (report && c % 8192 === 8191) report((0.9 * c) / n);
  }
  // Ocean shore cells: vote of the land shore neighbours.
  const votes = new Int32Array(6);
  for (let c = 0; c < n; c++) {
    if (ocean[c] === 0) continue;
    votes.fill(0);
    let ex = 0;
    let any = false;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d === NO_NEIGHBOUR || shore[d] === 0) continue;
      const t = coast[d] as number;
      votes[t] = (votes[t] as number) + 1;
      if ((exposure[d] as number) > ex) ex = exposure[d] as number;
      any = true;
    }
    if (!any) continue;
    let best = 0;
    for (let t = 1; t < 6; t++) {
      const v = votes[t] as number;
      const b = votes[best] as number;
      if (
        v > b ||
        (v === b && v > 0 && (COAST_PRIORITY[t] as number) > (COAST_PRIORITY[best] as number))
      ) {
        best = t;
      }
    }
    coast[c] = best;
    exposure[c] = ex;
  }
  report?.(1);
  return { coast, coastExposure: exposure };
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}
