/**
 * Coast detail for chunks (M3-02): per-cell coast-class weights derived from the planet `coast`
 * and `coastExposure` fields (smoothed, so classes blend over ~2 cells instead of tracing the
 * grid), the cliff height profile, and the shore colours (beach sand, cliff faces, shore rock,
 * marsh, coral sand and reefs, and their sea floors). Pure functions of the inputs, no three.js;
 * used by `planetTerrain.ts`. See docs/ARCHITECTURE.md, "Coasts".
 */

import { metresToElevation } from '../shared/scale';
import { BIOME_COLORS_LINEAR, Biome, hexToLinearRgb } from './biomes';
import { CoastType } from './planet/coasts/params';
import type { PlanetGrid } from './planetGrid';

/** Smoothing passes of the class weights (3 x 3 binomial kernel, as the colour fields). */
export const COAST_SMOOTH_PASSES = 2;
/**
 * Cliffs: land within a cliff weight rises by up to `CLIFF_RISE_M` over the first
 * `CLIFF_FOOT_M` above the waterline (a steep face), and the sea floor drops by up to
 * `CLIFF_DROP_M` over the first `CLIFF_FOOT_M` below it (deep water at the foot). The rise fades
 * out between `CLIFF_TOP_START_M` and `CLIFF_TOP_END_M` of the original height (heights stay
 * monotone in it), so far inland nothing changes. Continuous: 0 at the waterline.
 */
export const CLIFF_RISE_M = 12;
export const CLIFF_FOOT_M = 2;
export const CLIFF_DROP_M = 5;
export const CLIFF_TOP_START_M = 40;
export const CLIFF_TOP_END_M = 60;
/** Height band (metres above sea level) of beach sand, shore rock and marsh. */
export const SAND_TOP_M = 3;
export const ROCK_TOP_M = 4;
export const MARSH_TOP_M = 2.5;
/** Sea-floor depth (metres) to which each class tints the floor seen through the water. */
export const REEF_DEPTH_M = 10;
export const ROCK_FLOOR_DEPTH_M = 6;
export const MUD_DEPTH_M = 3;
/**
 * Only points between these heights (metres; the original height before the cliff) read the
 * coast weights for colours and the shore attribute: everything farther from the waterline is
 * unaffected, and inland and deep-sea vertices skip the samples.
 */
export const COAST_BAND_LOW_M = -16;
export const COAST_BAND_HIGH_M = 24;
/**
 * Surf strength (the shore attribute's first channel) of a shore cell:
 * `SURF_BASE + (1 - SURF_BASE) * exposure`, times `SURF_CLASS[coast]` (marshes and deltas are
 * calm, reefs break most waves offshore).
 */
export const SURF_BASE = 0.3;
export const SURF_CLASS: readonly number[] = [0, 1, 1, 1, 0.25, 0.7];

/** Linear-RGB shore colours. */
export const BEACH_SAND_LINEAR = BIOME_COLORS_LINEAR.slice(Biome.Beach * 3, Biome.Beach * 3 + 3);
export const CORAL_SAND_LINEAR = hexToLinearRgb(0xf3ead2);
export const SHORE_ROCK_LINEAR = hexToLinearRgb(0x5e5852);
export const CLIFF_FACE_LINEAR = hexToLinearRgb(0x9c9182);
export const MARSH_LINEAR = hexToLinearRgb(0x56662f);
export const MUD_LINEAR = hexToLinearRgb(0x5a4a33);
export const CORAL_FLOOR_LINEAR = hexToLinearRgb(0xd6cfae);
export const REEF_LINEAR = hexToLinearRgb(0x7d6a52);
/** Most of the floor colour that reef patches replace. */
export const REEF_PATCH_STRENGTH = 0.6;

/** Per-cell coast weights for chunks (each in [0, 1], smoothed). */
export interface CoastDetailFields {
  /** Sand: beach and coral shores. */
  readonly coastSand: Float32Array;
  readonly coastCliff: Float32Array;
  readonly coastRock: Float32Array;
  readonly coastMarsh: Float32Array;
  /** Coral shallows (white sand, reefs). */
  readonly coastReef: Float32Array;
  /** Surf strength (see {@link SURF_BASE}). */
  readonly coastSurf: Float32Array;
}

/**
 * Derives {@link CoastDetailFields} from the planet `coast` and `coastExposure` fields, smoothed
 * with {@link COAST_SMOOTH_PASSES} of the colour fields' 3 x 3 binomial kernel
 * (`smoothCellFields`), but only over the cells within that many rings of a shore cell (all
 * others stay exactly 0), so it costs a few ms instead of a planet-wide pass per field.
 * Bit-identical to the dense smoothing (tested).
 */
export function computeCoastDetailFields(
  grid: PlanetGrid,
  coast: Uint8Array,
  coastExposure: Float32Array,
): CoastDetailFields {
  const n = grid.cellCount;
  const sand = new Float32Array(n);
  const cliff = new Float32Array(n);
  const rock = new Float32Array(n);
  const marsh = new Float32Array(n);
  const reef = new Float32Array(n);
  const surf = new Float32Array(n);
  const mark = new Uint8Array(n);
  const active: number[] = [];
  for (let c = 0; c < n; c++) {
    const t = coast[c] as number;
    if (t === CoastType.None) continue;
    mark[c] = 1;
    active.push(c);
    if (t === CoastType.Beach || t === CoastType.Coral) sand[c] = 1;
    if (t === CoastType.Cliff) cliff[c] = 1;
    if (t === CoastType.Rocky) rock[c] = 1;
    if (t === CoastType.Marsh) marsh[c] = 1;
    if (t === CoastType.Coral) reef[c] = 1;
    surf[c] = (SURF_BASE + (1 - SURF_BASE) * (coastExposure[c] as number)) * (SURF_CLASS[t] ?? 1);
  }
  smoothSparse(
    grid.neighbours,
    [sand, cliff, rock, marsh, reef, surf],
    COAST_SMOOTH_PASSES,
    active,
    mark,
  );
  return {
    coastSand: sand,
    coastCliff: cliff,
    coastRock: rock,
    coastMarsh: marsh,
    coastReef: reef,
    coastSurf: surf,
  };
}

/**
 * `smoothCellFields` restricted to the support: `seeds` (marked in `mark`) are the only nonzero
 * cells; each pass grows the support by one ring, so cells farther than `passes` rings stay 0.
 * Same kernel and summation order as `smoothCellFields`, so the result is bit-identical.
 */
function smoothSparse(
  neighbours: Int32Array,
  fields: readonly Float32Array[],
  passes: number,
  seeds: number[],
  mark: Uint8Array,
): void {
  const cells = seeds.slice();
  // Grow the support by `passes` rings (each pass can only reach one ring further).
  let ring = seeds;
  for (let p = 0; p < passes; p++) {
    const next: number[] = [];
    for (const c of ring) {
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d < 0 || mark[d] === 1) continue;
        mark[d] = 1;
        next.push(d);
      }
    }
    for (const c of next) cells.push(c);
    ring = next;
  }
  const m = cells.length;
  const tmp = new Float32Array(m);
  for (const field of fields) {
    for (let p = 0; p < passes; p++) {
      for (let i = 0; i < m; i++) {
        const c = cells[i] as number;
        let sum = 4 * (field[c] as number);
        let w = 4;
        for (let k = 0; k < 8; k++) {
          const cc = neighbours[c * 8 + k] as number;
          if (cc === -1) continue;
          const wk = (k & 1) === 0 ? 2 : 1;
          sum += wk * (field[cc] as number);
          w += wk;
        }
        tmp[i] = sum / w;
      }
      for (let i = 0; i < m; i++) field[cells[i] as number] = tmp[i] as number;
    }
  }
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** Normalized-elevation constants of the cliff profile for a land relief. */
export interface CliffProfile {
  readonly rise: number;
  readonly foot: number;
  readonly drop: number;
  readonly topStart: number;
  readonly topEnd: number;
  /** The coast band ({@link COAST_BAND_LOW_M}, {@link COAST_BAND_HIGH_M}). */
  readonly bandLow: number;
  readonly bandHigh: number;
}

export function cliffProfile(landRelief: number): CliffProfile {
  return {
    rise: metresToElevation(CLIFF_RISE_M, landRelief),
    foot: metresToElevation(CLIFF_FOOT_M, landRelief),
    drop: metresToElevation(CLIFF_DROP_M, landRelief),
    topStart: metresToElevation(CLIFF_TOP_START_M, landRelief),
    topEnd: metresToElevation(CLIFF_TOP_END_M, landRelief),
    bandLow: metresToElevation(COAST_BAND_LOW_M, landRelief),
    bandHigh: metresToElevation(COAST_BAND_HIGH_M, landRelief),
  };
}

/**
 * Height change (normalized) of the cliff profile at original height `e` with cliff weight `w`:
 * `+w rise smoothstep(0, foot, e) (1 - smoothstep(topStart, topEnd, e))` on land,
 * `-w drop smoothstep(0, foot, -e)` below sea level; 0 at the waterline (continuous) and the
 * resulting height is non-decreasing in `e` (no folds).
 */
export function cliffOffset(e: number, w: number, p: CliffProfile): number {
  if (w <= 0) return 0;
  if (e >= 0) {
    if (e >= p.topEnd) return 0;
    return w * p.rise * smooth(0, p.foot, e) * (1 - smooth(p.topStart, p.topEnd, e));
  }
  return -w * p.drop * smooth(0, p.foot, -e);
}

/** Coast weights at one point (sampled). */
export interface CoastWeights {
  sand: number;
  cliff: number;
  rock: number;
  marsh: number;
  reef: number;
}

/**
 * Shore colour over land (and the land colour continued below the waterline, so colours are
 * continuous there), in place in `rgb`: blends toward cliff-face rock over the face, shore
 * rock, marsh and sand (coral sand where `reef` dominates) within their height bands of `hM`
 * (metres above sea level of the original ground; negative below the waterline, where every band
 * is full). `sandScale` varies the sand band's height (e.g. 1 + 0.35 x noise).
 */
export function shoreLandColor(
  rgb: Float64Array,
  hM: number,
  w: CoastWeights,
  sandScale: number,
): void {
  let r = rgb[0] as number;
  let g = rgb[1] as number;
  let b = rgb[2] as number;
  if (w.cliff > 0) {
    // The face spans the first CLIFF_FOOT_M of the original height (raised by CLIFF_RISE_M).
    const k = w.cliff * (1 - smooth(CLIFF_FOOT_M, 2.5 * CLIFF_FOOT_M, hM));
    r += ((CLIFF_FACE_LINEAR[0] as number) - r) * k;
    g += ((CLIFF_FACE_LINEAR[1] as number) - g) * k;
    b += ((CLIFF_FACE_LINEAR[2] as number) - b) * k;
  }
  if (w.rock > 0) {
    const k = w.rock * (1 - smooth(0.5 * ROCK_TOP_M, ROCK_TOP_M, hM));
    r += ((SHORE_ROCK_LINEAR[0] as number) - r) * k;
    g += ((SHORE_ROCK_LINEAR[1] as number) - g) * k;
    b += ((SHORE_ROCK_LINEAR[2] as number) - b) * k;
  }
  if (w.marsh > 0) {
    const k = w.marsh * (1 - smooth(0.4 * MARSH_TOP_M, MARSH_TOP_M, hM));
    r += ((MARSH_LINEAR[0] as number) - r) * k;
    g += ((MARSH_LINEAR[1] as number) - g) * k;
    b += ((MARSH_LINEAR[2] as number) - b) * k;
  }
  if (w.sand > 0) {
    const top = SAND_TOP_M * sandScale;
    const k = w.sand * (1 - smooth(0.5 * top, top, hM));
    const coral = w.reef / w.sand > 1 ? 1 : w.reef / w.sand;
    const sr =
      (BEACH_SAND_LINEAR[0] as number) * (1 - coral) + (CORAL_SAND_LINEAR[0] as number) * coral;
    const sg =
      (BEACH_SAND_LINEAR[1] as number) * (1 - coral) + (CORAL_SAND_LINEAR[1] as number) * coral;
    const sb =
      (BEACH_SAND_LINEAR[2] as number) * (1 - coral) + (CORAL_SAND_LINEAR[2] as number) * coral;
    r += (sr - r) * k;
    g += (sg - g) * k;
    b += (sb - b) * k;
  }
  rgb[0] = r;
  rgb[1] = g;
  rgb[2] = b;
}

/**
 * Sea-floor tints below the waterline, in place in `rgb` (after the sand fade of the shore):
 * coral floor sand with reef patches (`reefPatch` in [0, 1], e.g. thresholded noise) to
 * {@link REEF_DEPTH_M}, shore rock (rocky and cliff coasts) to {@link ROCK_FLOOR_DEPTH_M}, mud
 * (marsh / delta) to {@link MUD_DEPTH_M}; each faded in from the waterline by `fadeIn` (0 at the
 * waterline, so the colour stays continuous across it).
 */
export function shoreFloorColor(
  rgb: Float64Array,
  depthM: number,
  w: CoastWeights,
  reefPatch: number,
  fadeIn: number,
): void {
  if (fadeIn <= 0) return;
  let r = rgb[0] as number;
  let g = rgb[1] as number;
  let b = rgb[2] as number;
  if (w.reef > 0) {
    const k = w.reef * fadeIn * (1 - smooth(0.6 * REEF_DEPTH_M, REEF_DEPTH_M, depthM));
    const p = REEF_PATCH_STRENGTH * reefPatch;
    const pr = (CORAL_FLOOR_LINEAR[0] as number) * (1 - p) + (REEF_LINEAR[0] as number) * p;
    const pg = (CORAL_FLOOR_LINEAR[1] as number) * (1 - p) + (REEF_LINEAR[1] as number) * p;
    const pb = (CORAL_FLOOR_LINEAR[2] as number) * (1 - p) + (REEF_LINEAR[2] as number) * p;
    r += (pr - r) * k;
    g += (pg - g) * k;
    b += (pb - b) * k;
  }
  const rockW = w.rock + w.cliff;
  if (rockW > 0) {
    const k =
      (rockW > 1 ? 1 : rockW) *
      fadeIn *
      (1 - smooth(0.5 * ROCK_FLOOR_DEPTH_M, ROCK_FLOOR_DEPTH_M, depthM));
    r += ((SHORE_ROCK_LINEAR[0] as number) - r) * k;
    g += ((SHORE_ROCK_LINEAR[1] as number) - g) * k;
    b += ((SHORE_ROCK_LINEAR[2] as number) - b) * k;
  }
  if (w.marsh > 0) {
    const k = 0.7 * w.marsh * fadeIn * (1 - smooth(0.3 * MUD_DEPTH_M, MUD_DEPTH_M, depthM));
    r += ((MUD_LINEAR[0] as number) - r) * k;
    g += ((MUD_LINEAR[1] as number) - g) * k;
    b += ((MUD_LINEAR[2] as number) - b) * k;
  }
  rgb[0] = r;
  rgb[1] = g;
  rgb[2] = b;
}
