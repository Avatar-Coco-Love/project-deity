/**
 * Map overlays (M2-04): recolor the terrain by a data field. Plain-data overlay specs (sent to the
 * chunk workers), color ramps, value -> ramp mapping and the per-vertex `ColorFn` the chunk build
 * uses. Pure, worker-safe, no three.js, no DOM. See docs/ARCHITECTURE.md, "World inspector and
 * overlays".
 */

import { elevationToMetres } from '../shared/scale';
import type { ColorFn } from './faceMesh';
import {
  PLANET_FIELD_INFO,
  type PlanetData,
  type PlanetFieldArray,
  type PlanetFieldInfo,
} from './planet/planetData';
import { DEPOSITS } from './planet/deposits/registry';
import { NO_NEIGHBOUR, type PlanetGrid } from './planetGrid';
import { isPlanetTerrain } from './planetTerrain';
import type { Terrain } from './terrain';
import { createFbm, createSimplex3 } from './noise';

/** Color ramps. `viridis` sequential (perceptually uniform), `coolwarm` diverging, `topo` hypsometric. */
export type RampId = 'viridis' | 'coolwarm' | 'topo';

/** A ramp: sRGB `0xRRGGBB` stops at positions in [0, 1] (ascending, first 0, last 1). */
export interface Ramp {
  readonly positions: readonly number[];
  readonly colors: readonly number[];
}

/** Ramp definitions (sRGB, interpolated in sRGB like most map legends). */
export const RAMPS: { readonly [K in RampId]: Ramp } = {
  // matplotlib viridis at 0.1 steps.
  viridis: {
    positions: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
    colors: [
      0x440154, 0x482475, 0x414487, 0x355f8d, 0x2a788e, 0x21918c, 0x22a884, 0x44bf70, 0x7ad151,
      0xbddf26, 0xfde725,
    ],
  },
  // ColorBrewer RdBu (7 classes), reversed: blue = cold/low, white = centre, red = warm/high.
  coolwarm: {
    positions: [0, 1 / 6, 2 / 6, 0.5, 4 / 6, 5 / 6, 1],
    colors: [0x2166ac, 0x67a9cf, 0xd1e5f0, 0xf7f7f7, 0xfddbc7, 0xef8a62, 0xb2182b],
  },
  // Hypsometric: blues below sea level (centre), greens -> tan -> brown -> white above.
  topo: {
    positions: [0, 0.3, 0.49, 0.5, 0.6, 0.72, 0.85, 1],
    colors: [0x08306b, 0x2171b5, 0x9ecae1, 0x1a9850, 0x91cf60, 0xe6d58a, 0x8c5a2b, 0xffffff],
  },
};

/** Where overlay values come from. */
export type OverlaySource = 'terrainElevation' | 'field';

/**
 * A selected overlay: plain, structured-cloneable data (crosses to the chunk workers). Values map
 * to the ramp by {@link overlayT}: linear or log10 between `min` and `max`.
 */
export interface OverlaySpec {
  /** Stable id (`'terrain'` or `'field:<name>'`). */
  readonly id: string;
  /** Short label for the selector and legend. */
  readonly label: string;
  /** `terrainElevation`: `Terrain.elevationAt` (full chunk detail); `field`: a PlanetData field. */
  readonly source: OverlaySource;
  /** Field name when `source` is `'field'`. */
  readonly field?: string;
  readonly ramp: RampId;
  /**
   * `linear` / `log`: ramp position by {@link overlayT}. `categorical` (M3-01): integer ids of the
   * containing planet cell, coloured by {@link OverlaySpec.categoryColors} (ramp unused).
   */
  readonly scale: 'linear' | 'log' | 'categorical';
  /**
   * Categorical overlays: sRGB colour per id (`0xRRGGBB`; ids beyond the list cycle through it),
   * null = show the terrain's own colour (e.g. "none").
   */
  readonly categoryColors?: readonly (number | null)[];
  /** Categorical overlays: names per id, for the legend. */
  readonly categoryNames?: readonly string[];
  /** Value range in the source's units (for log: `min > 0`). */
  readonly min: number;
  readonly max: number;
  /** Legend units text. */
  readonly units: string;
  /** Legend value = source value * `displayScale` (default 1; e.g. normalized elevation -> m). */
  readonly displayScale?: number;
  /**
   * M3-03: colour only the sea (terrain elevation < 0); land keeps its own colour. Used by the
   * currents overlay, whose field also has values over land.
   */
  readonly oceanOnly?: boolean;
  /** M3-04: colour only land (terrain elevation >= 0); the sea keeps its own colour. */
  readonly landOnly?: boolean;
  /** M5-01: colour only the sea, lakes and rivers as they are drawn. */
  readonly waterOnly?: boolean;
  /**
   * M3-03: a vector field drawn as arrows over the colours (field names of the east and north
   * components, e.g. `currentEast` / `currentNorth`). The scene draws them (`render/currentArrows`);
   * the chunk colours ignore this. M3-15: optional arrow scale (`minSpeed`: slower vectors get
   * no arrow; `refSpeed`: speed of a full-length arrow; field units, default the currents').
   */
  readonly vectors?: {
    readonly east: string;
    readonly north: string;
    readonly minSpeed?: number;
    readonly refSpeed?: number;
    /** Lift the arrows over land (above the terrain's `elevation`), for winds (M3-15). */
    readonly overLand?: boolean;
  };
}

/** Id of the overlay of a planet field. */
export const fieldOverlayId = (name: string): string => `field:${name}`;

/** Id of the ocean currents overlay (M3-03). */
export const CURRENTS_OVERLAY_ID = 'currents';

/** Ids of the seasonal winds overlays (M3-15): pressure colours with wind arrows. */
export const WINDS_SUMMER_OVERLAY_ID = 'winds-summer';
export const WINDS_WINTER_OVERLAY_ID = 'winds-winter';

/** Arrow scale of the winds overlays (m/s): no arrow below `minSpeed`, full length at `refSpeed`. */
export const WIND_ARROW_MIN_SPEED = 0.5;
export const WIND_ARROW_REF_SPEED = 8;

/** Id of the fish overlay (M5-01), whose values (`fishOverlayField`) are not a planet field. */
export const FISH_OVERLAY_ID = 'fish-stocks';

/** Fish the waters can hold; waters without any keep their own colour. */
export const FISH_OVERLAY: OverlaySpec = {
  id: FISH_OVERLAY_ID,
  label: 'Fishing grounds',
  source: 'field',
  field: FISH_OVERLAY_ID,
  ramp: 'viridis',
  scale: 'log',
  min: 10,
  max: 600,
  units: 'kg/km\u00b2',
  waterOnly: true,
};

/** Terrain elevation overlay (available before the planet data; sea level in the ramp centre). */
export const TERRAIN_ELEVATION_OVERLAY: OverlaySpec = {
  id: 'terrain',
  label: 'Terrain height',
  source: 'terrainElevation',
  ramp: 'topo',
  scale: 'linear',
  min: -1,
  max: 1,
  units: 'm',
  displayScale: elevationToMetres(1),
};

/**
 * Ramp position in [0, 1] for value `v`. NaN for "no data": non-finite `v`, and `v <= 0` on a log
 * scale (e.g. zero discharge on the ocean); such vertices keep their biome color.
 */
export function overlayT(spec: OverlaySpec, v: number): number {
  if (!Number.isFinite(v)) return NaN;
  let lo = spec.min;
  let hi = spec.max;
  let x = v;
  if (spec.scale === 'log') {
    if (!(lo > 0)) lo = Number.MIN_VALUE;
    lo = Math.log10(lo);
    hi = Math.log10(Math.max(hi, Number.MIN_VALUE));
    if (!(x > 0)) return NaN;
    x = Math.log10(x);
  }
  if (!(hi > lo)) return 0.5;
  const t = (x - lo) / (hi - lo);
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/** sRGB color of ramp `id` at `t` in [0, 1] (clamped), as `[r, g, b]` in [0, 1]. */
export function rampSrgb(id: RampId, t: number): [number, number, number] {
  const { positions, colors } = RAMPS[id];
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  let k = 0;
  while (k < positions.length - 2 && x > (positions[k + 1] as number)) k++;
  const p0 = positions[k] as number;
  const p1 = positions[k + 1] as number;
  const f = p1 > p0 ? (x - p0) / (p1 - p0) : 0;
  const a = colors[k] as number;
  const b = colors[k + 1] as number;
  const ch = (c: number, shift: number): number => ((c >> shift) & 0xff) / 255;
  return [
    ch(a, 16) + (ch(b, 16) - ch(a, 16)) * f,
    ch(a, 8) + (ch(b, 8) - ch(a, 8)) * f,
    ch(a, 0) + (ch(b, 0) - ch(a, 0)) * f,
  ];
}

/** `#rrggbb` for ramp `id` at `t` (legends). */
export function rampCss(id: RampId, t: number): string {
  const [r, g, b] = rampSrgb(id, t);
  const hex = (c: number): string =>
    Math.round(c * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Entries in a ramp lookup table. */
export const RAMP_LUT_SIZE = 256;

const lutCache = new Map<RampId, Float32Array>();

/** Linear-RGB lookup table for vertex colors (`RAMP_LUT_SIZE` x 3 floats), cached per ramp. */
export function rampLinearLut(id: RampId): Float32Array {
  let lut = lutCache.get(id);
  if (lut) return lut;
  lut = new Float32Array(RAMP_LUT_SIZE * 3);
  for (let i = 0; i < RAMP_LUT_SIZE; i++) {
    const [r, g, b] = rampSrgb(id, i / (RAMP_LUT_SIZE - 1));
    const rgb = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    lut[3 * i] = rgb(r);
    lut[3 * i + 1] = rgb(g);
    lut[3 * i + 2] = rgb(b);
  }
  lutCache.set(id, lut);
  return lut;
}

/** What {@link createOverlayColorFn} may read. */
export interface OverlayInputs {
  readonly terrain: Terrain;
  /** Planet grid (for `field` overlays). */
  readonly grid?: PlanetGrid | null;
  /** Planet fields by name (for `field` overlays). */
  readonly fields?: Readonly<Record<string, PlanetFieldArray | undefined>>;
}

/**
 * Vertex `ColorFn` for `spec`, or null when its data is not available (the caller then keeps the
 * biome colors). Field overlays use `PlanetGrid.sampleField` (continuous, seam-free). Vertices
 * with no data (NaN, e.g. `lakeLevel` outside lakes) get the terrain's own color, so the overlay
 * reads as transparent there.
 */
export function createOverlayColorFn(spec: OverlaySpec, inputs: OverlayInputs): ColorFn | null {
  if (spec.scale === 'categorical') return createCategoricalColorFn(spec, inputs);
  let valueAt: (x: number, y: number, z: number) => number;
  if (spec.source === 'terrainElevation') {
    const terrain = inputs.terrain;
    valueAt = (x, y, z) => terrain.elevationAt(x, y, z);
  } else {
    const grid = inputs.grid;
    const field = spec.field !== undefined ? inputs.fields?.[spec.field] : undefined;
    if (!grid || !(field instanceof Float32Array) || field.length !== grid.cellCount) return null;
    valueAt = (x, y, z) => grid.sampleField(field, x, y, z);
  }
  const lut = rampLinearLut(spec.ramp);
  const base = inputs.terrain.colorAt;
  const terrain = inputs.terrain;
  const oceanOnly = spec.oceanOnly === true;
  const landOnly = spec.landOnly === true;
  const water = spec.waterOnly === true && isPlanetTerrain(terrain) ? terrain : null;
  const dry = (x: number, y: number, z: number): boolean =>
    terrain.elevationAt(x, y, z) >= 0 && !Number.isFinite(water?.waterLevelAt(x, y, z));
  return (x, y, z, out, offset) => {
    const t =
      (oceanOnly && terrain.elevationAt(x, y, z) >= 0) ||
      (landOnly && terrain.elevationAt(x, y, z) < 0) ||
      (spec.waterOnly === true && dry(x, y, z))
        ? NaN
        : overlayT(spec, valueAt(x, y, z));
    if (Number.isNaN(t)) {
      base(x, y, z, out, offset);
      return;
    }
    const i = 3 * Math.round(t * (RAMP_LUT_SIZE - 1));
    out[offset] = lut[i] as number;
    out[offset + 1] = lut[i + 1] as number;
    out[offset + 2] = lut[i + 2] as number;
  };
}

/** Linear RGB of an sRGB `0xRRGGBB` colour. */
function srgbHexToLinear(hex: number): [number, number, number] {
  const ch = (shift: number): number => {
    const c = ((hex >> shift) & 0xff) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [ch(16), ch(8), ch(0)];
}

/**
 * Width of the colour transition at a categorical overlay edge (M3-01a), in units of the
 * normalized weight margin between the two strongest categories (0 = on the edge, 1 = one
 * category alone): small, so edges stay sharp but antialiased (~0.1 cell wide).
 */
const CATEGORY_EDGE_SOFTNESS = 0.25;

/**
 * Categorical overlay edges are drawn at a direction displaced by a 2-octave fbm warp of this
 * amplitude (cells) and wavelength (cells), so they read as irregular lines instead of tracing the
 * cell rows (M3-01a). Below half a cell, so the shown category is always the cell's own or a
 * neighbour's; at > 95% of cell centres it is the cell's own (tested).
 */
const CATEGORY_WARP_CELLS = 0.4;
const CATEGORY_WARP_WAVELENGTH_CELLS = 2.5;

/**
 * Categorical overlay (M3-01; smooth edges since M3-01a). Ids are not numbers on a scale, so they
 * are never interpolated; instead the vertex is given the category with the largest weight among
 * the cell containing it and that cell's 8 neighbours (the planet grid's neighbour table, so also
 * across face edges), each weighted by a radial kernel `(1 - d / s)^2` of the angle `d` to its
 * centre (`s` = nominal cell spacing, pi / 2n). The 50% contour between two categories is a smooth
 * curve instead of the cell squares' stair steps, and within {@link CATEGORY_EDGE_SOFTNESS} of
 * it the two colours blend (antialiasing). A cell that could enter the 3 x 3 neighbourhood only
 * after the containing cell changes is farther than `s` from the point, so its weight is already
 * 0: the colour is continuous everywhere, also across faces. At a cell centre the cell's own
 * category wins (its weight is 1; the neighbours' sum stays below 1 on this grid, tested). The
 * point is first displaced by a small warp ({@link CATEGORY_WARP_CELLS}; `options.warp = false`
 * turns it off, for tests).
 */
export function createCategoricalColorFn(
  spec: OverlaySpec,
  inputs: OverlayInputs,
  options: { readonly warp?: boolean } = {},
): ColorFn | null {
  const grid = inputs.grid;
  const field = spec.field !== undefined ? inputs.fields?.[spec.field] : undefined;
  const colors = spec.categoryColors;
  if (!grid || !field || field instanceof Float32Array || field.length !== grid.cellCount) {
    return null;
  }
  if (!colors || colors.length === 0) return null;
  const lut = new Float32Array(colors.length * 3);
  const show = new Uint8Array(colors.length);
  colors.forEach((c, i) => {
    if (c === null) return;
    lut.set(srgbHexToLinear(c), 3 * i);
    show[i] = 1;
  });
  const base = inputs.terrain.colorAt;
  const n = colors.length;
  const { centers, neighbours } = grid;
  const spacing = Math.PI / (2 * grid.n);
  const invSpacing = 1 / spacing;
  const warp = createFbm(createSimplex3('categoryWarp'), {
    octaves: 2,
    frequency: 1 / (CATEGORY_WARP_WAVELENGTH_CELLS * spacing),
  });
  const warpAmp = (options.warp ?? true) ? CATEGORY_WARP_CELLS * spacing : 0;
  // Up to 9 (category, weight) pairs per vertex.
  const cats = new Int32Array(9);
  const weights = new Float64Array(9);
  const terrainColor = new Float32Array(3);
  let px = 0;
  let py = 0;
  let pz = 0;
  let count = 0;
  const add = (cell: number): void => {
    const dx = px - (centers[3 * cell] as number);
    const dy = py - (centers[3 * cell + 1] as number);
    const dz = pz - (centers[3 * cell + 2] as number);
    const t = 1 - Math.sqrt(dx * dx + dy * dy + dz * dz) * invSpacing;
    if (t <= 0) return;
    const v = field[cell] as number;
    const cat = v >= 0 ? v % n : -1;
    const w = t * t;
    for (let i = 0; i < count; i++) {
      if (cats[i] === cat) {
        weights[i] = (weights[i] as number) + w;
        return;
      }
    }
    cats[count] = cat;
    weights[count] = w;
    count++;
  };
  const landOnly = spec.landOnly === true;
  return (x, y, z, out, offset) => {
    if (landOnly && inputs.terrain.elevationAt(x, y, z) < 0) {
      base(x, y, z, out, offset);
      return;
    }
    let wx = x;
    let wy = y;
    let wz = z;
    if (warpAmp > 0) {
      wx += warpAmp * warp(x + 13.1, y, z);
      wy += warpAmp * warp(x, y + 23.7, z);
      wz += warpAmp * warp(x, y, z + 37.3);
    }
    const l = Math.sqrt(wx * wx + wy * wy + wz * wz);
    px = wx / l;
    py = wy / l;
    pz = wz / l;
    count = 0;
    const c0 = grid.cellOf(px, py, pz);
    add(c0);
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c0 * 8 + k] as number;
      if (d !== NO_NEIGHBOUR) add(d);
    }
    // Strongest and second-strongest category (ties: the first found, i.e. the own cell's).
    let i1 = 0;
    let i2 = -1;
    let total = weights[0] as number;
    for (let i = 1; i < count; i++) {
      const w = weights[i] as number;
      total += w;
      if (w > (weights[i1] as number)) {
        i2 = i1;
        i1 = i;
      } else if (i2 < 0 || w > (weights[i2] as number)) {
        i2 = i;
      }
    }
    let a = 1;
    if (i2 >= 0 && total > 0) {
      const margin = ((weights[i1] as number) - (weights[i2] as number)) / total;
      const t = margin >= CATEGORY_EDGE_SOFTNESS ? 1 : margin / CATEGORY_EDGE_SOFTNESS;
      a = 0.5 + 0.5 * t * t * (3 - 2 * t);
    }
    const k1 = cats[i1] as number;
    const k2 = a < 1 ? (cats[i2] as number) : k1;
    const show1 = k1 >= 0 && show[k1] === 1;
    const show2 = k2 >= 0 && show[k2] === 1;
    if (!show1 || !show2) base(x, y, z, terrainColor, 0);
    for (let ch = 0; ch < 3; ch++) {
      const c1 = show1 ? (lut[3 * k1 + ch] as number) : (terrainColor[ch] as number);
      const c2 = show2 ? (lut[3 * k2 + ch] as number) : (terrainColor[ch] as number);
      out[offset + ch] = c2 + (c1 - c2) * a;
    }
  };
}

/** Qualitative palette (sRGB) for categorical ids without their own colours (e.g. plates). */
export const CATEGORY_PALETTE: readonly number[] = [
  0x4e79a7, 0xf28e2b, 0xe15759, 0x76b7b2, 0x59a14f, 0xedc948, 0xb07aa1, 0xff9da7, 0x9c755f,
  0xbab0ac, 0x1f77b4, 0x8c564b, 0x17becf, 0xbcbd22, 0x7f3c8d, 0x11a579,
];

/** Fixed colours of named categorical fields (null = terrain colour). */
const CATEGORY_COLORS: Readonly<Record<string, readonly (number | null)[]>> = {
  crust: [0x2166ac, 0xa6761d],
  boundary: [null, 0xd7301f, 0x2b8cbe, 0xfec44f],
  landform: [null, 0x8c2d04, 0xe6550d, 0x08306b, 0xc51b8a, 0x41b6c4, 0x31a354, 0xfec44f],
  // M3-02: none, beach (sand), cliff (red-brown), rocky (grey), marsh / delta (olive), coral (cyan).
  coast: [null, 0xf2d56b, 0xb2182b, 0x737373, 0x4d7a1f, 0x00c2c7],
  // M3-04 plant types (PlantType order): none, then trees (greens, palm cyan, acacia olive),
  // shrubs (browns), grasses (light greens and yellows).
  vegetationType: [
    null,
    0x4daf4a,
    0x1b5e20,
    0xb8e186,
    0x00441b,
    0x17becf,
    0xbcbd22,
    0x8c6d31,
    0x637939,
    0xe7cb94,
    0x2ca25f,
    0x9c755f,
    0xa1d76a,
    0xf2cf5b,
    0xbab0ac,
    0xf7e8a8,
    0x31a354,
  ],
  deposit: DEPOSITS.map((d) => d?.color ?? null),
};

/**
 * Categorical overlay for an integer field flagged `categorical` in the registry (M3-01): fixed
 * colours from {@link CATEGORY_COLORS}, else the qualitative palette for ids 0..max; category
 * names from the registry (or the ids).
 */
function categoricalOverlay(
  name: string,
  info: PlanetFieldInfo,
  field: PlanetFieldArray,
): OverlaySpec {
  let max = 0;
  for (let i = 0; i < field.length; i++) if ((field[i] as number) > max) max = field[i] as number;
  const count = Math.max(max + 1, info.categories?.length ?? 0);
  const fixed = CATEGORY_COLORS[name];
  const categoryColors: (number | null)[] = [];
  const categoryNames: string[] = [];
  for (let i = 0; i < count; i++) {
    categoryColors.push(
      fixed ? (fixed[i] ?? null) : (CATEGORY_PALETTE[i % CATEGORY_PALETTE.length] as number),
    );
    categoryNames.push(info.categories?.[i] ?? String(i));
  }
  return {
    id: fieldOverlayId(name),
    label: info.label ?? name,
    source: 'field',
    field: name,
    ...(info.landOnly ? { landOnly: true } : {}),
    ramp: 'viridis',
    scale: 'categorical',
    min: 0,
    max: count - 1,
    units: info.units,
    categoryColors,
    categoryNames,
  };
}

/** Values sampled (strided) to estimate a field overlay's range. */
const OVERLAY_RANGE_SAMPLES = 8192;
/** Linear field overlays span this percentile to its complement (values beyond clamp). */
const OVERLAY_RANGE_PERCENTILE = 0.01;

/** Decades shown by a log-scale field overlay (smaller values get the lowest color). */
export const LOG_OVERLAY_DECADES = 4;

/** True if `units` are degrees Celsius (`C`, `°C`, `degC`, `celsius`): diverging ramp around 0. */
export function isCelsius(units: string): boolean {
  return /^°?\s*C\b/.test(units.trim()) || /°\s*C|\bdeg\s*C\b|celsius/i.test(units);
}

/**
 * Overlay for PlanetData field `name`, or null if it is not a Float32 field. Linear range = 1st
 * to 99th percentile of the finite data (min/max for tiny fields); `°C` fields get the diverging ramp symmetric around 0; `scale: 'log'`
 * fields map log10 from the smallest positive value, at most {@link LOG_OVERLAY_DECADES} below the
 * maximum (linear if none is positive).
 */
export function overlayForPlanetField(
  name: string,
  info: PlanetFieldInfo,
  field: PlanetFieldArray | undefined,
): OverlaySpec | null {
  if (info.categorical && field && !(field instanceof Float32Array)) {
    return categoricalOverlay(name, info, field);
  }
  if (info.array !== 'f32' || !(field instanceof Float32Array)) return null;
  let min = Infinity;
  let max = -Infinity;
  let minPositive = Infinity;
  for (let i = 0; i < field.length; i++) {
    const v = field[i] as number;
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v > 0 && v < minPositive) minPositive = v;
  }
  if (min > max) {
    min = 0;
    max = 1;
  }
  // Robust range for linear ramps: 1st-99th percentile of a strided sample (cheap on 98k cells),
  // so a few extreme cells (e.g. orographic rain peaks) do not flatten everything else.
  const stride = Math.max(1, Math.floor(field.length / OVERLAY_RANGE_SAMPLES));
  const sample: number[] = [];
  for (let i = 0; i < field.length; i += stride) {
    const v = field[i] as number;
    if (Number.isFinite(v)) sample.push(v);
  }
  sample.sort((a, b) => a - b);
  const q = (p: number): number => sample[Math.round(p * (sample.length - 1))] as number;
  const lo = sample.length > 0 ? q(OVERLAY_RANGE_PERCENTILE) : min;
  const hi = sample.length > 0 ? q(1 - OVERLAY_RANGE_PERCENTILE) : max;
  const [rMin, rMax] = hi > lo ? [lo, hi] : [min, max];
  const base = {
    id: fieldOverlayId(name),
    label: info.label ?? name,
    source: 'field' as const,
    field: name,
    ...(info.landOnly ? { landOnly: true } : {}),
  };
  const units = info.units;
  if (isCelsius(units)) {
    const m = Math.max(Math.abs(rMin), Math.abs(rMax)) || 1;
    return { ...base, ramp: 'coolwarm', scale: 'linear', min: -m, max: m, units };
  }
  if (info.scale === 'log' && minPositive <= max) {
    // At most LOG_OVERLAY_DECADES decades below the maximum: tiny positive values (e.g.
    // single-cell discharge) would otherwise squeeze the interesting range into a few colors.
    const lo = Math.max(minPositive, max * 10 ** -LOG_OVERLAY_DECADES);
    return { ...base, ramp: 'viridis', scale: 'log', min: lo, max, units };
  }
  return { ...base, ramp: 'viridis', scale: 'linear', min: rMin, max: rMax, units };
}

/**
 * The ocean currents overlay (M3-03): the sea coloured by `sstAnomaly` (diverging, symmetric
 * around 0 over the 1st-99th percentile of the ocean cells; land shows its own colours) with the
 * `currentEast` / `currentNorth` arrows on top.
 */
export function currentsOverlay(data: PlanetData): OverlaySpec {
  const { sstAnomaly, elevation } = data.fields;
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor(sstAnomaly.length / OVERLAY_RANGE_SAMPLES));
  for (let i = 0; i < sstAnomaly.length; i += stride) {
    const v = sstAnomaly[i] as number;
    if ((elevation[i] as number) < 0 && Number.isFinite(v)) sample.push(Math.abs(v));
  }
  sample.sort((a, b) => a - b);
  const m =
    sample.length > 0
      ? (sample[Math.round((1 - OVERLAY_RANGE_PERCENTILE) * (sample.length - 1))] as number)
      : 1;
  return {
    id: CURRENTS_OVERLAY_ID,
    label: 'Ocean currents (SST anomaly)',
    source: 'field',
    field: 'sstAnomaly',
    ramp: 'coolwarm',
    scale: 'linear',
    min: -(m || 1),
    max: m || 1,
    units: '°C',
    oceanOnly: true,
    vectors: { east: 'currentEast', north: 'currentNorth' },
  };
}

/**
 * A seasonal winds overlay (M3-15): sea-level pressure (`pressureSummer` / `pressureWinter`,
 * diverging around 1013 hPa, symmetric over the 99th percentile of the deviation) with the
 * season's wind arrows (`windEastSummer` / `windNorthSummer`, ...).
 */
export function windsOverlay(data: PlanetData, season: 'summer' | 'winter'): OverlaySpec {
  const summer = season === 'summer';
  const field = summer ? data.fields.pressureSummer : data.fields.pressureWinter;
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor(field.length / OVERLAY_RANGE_SAMPLES));
  for (let i = 0; i < field.length; i += stride) {
    const v = field[i] as number;
    if (Number.isFinite(v)) sample.push(Math.abs(v - 1013));
  }
  sample.sort((a, b) => a - b);
  const m =
    sample.length > 0
      ? (sample[Math.round((1 - OVERLAY_RANGE_PERCENTILE) * (sample.length - 1))] as number)
      : 1;
  return {
    id: summer ? WINDS_SUMMER_OVERLAY_ID : WINDS_WINTER_OVERLAY_ID,
    label: summer ? 'Winds, northern summer (pressure)' : 'Winds, northern winter (pressure)',
    source: 'field',
    field: summer ? 'pressureSummer' : 'pressureWinter',
    ramp: 'coolwarm',
    scale: 'linear',
    min: 1013 - (m || 1),
    max: 1013 + (m || 1),
    units: 'hPa',
    vectors: {
      east: summer ? 'windEastSummer' : 'windEastWinter',
      north: summer ? 'windNorthSummer' : 'windNorthWinter',
      minSpeed: WIND_ARROW_MIN_SPEED,
      refSpeed: WIND_ARROW_REF_SPEED,
      overLand: true,
    },
  };
}

/** An entry of the overlay selector; the spec (with the data range) is computed on first use. */
export interface OverlayChoice {
  readonly id: string;
  readonly label: string;
  /** The overlay (memoized; a field's range scan costs ~2 ms at n = 128, so only on demand). */
  spec(): OverlaySpec;
}

/**
 * Overlays the player can pick: terrain height always, plus one per Float32 field and per
 * `categorical` integer field (M3-01) in `registry` (default `PLANET_FIELD_INFO`) present in
 * `data` (named ones first, then registry order) once the planet data exists. Cheap: no field is scanned until its
 * `spec()` is asked for.
 */
export function overlayChoices(
  data: PlanetData | null,
  registry: Readonly<Record<string, PlanetFieldInfo>> = PLANET_FIELD_INFO,
): OverlayChoice[] {
  const out: OverlayChoice[] = [
    {
      id: TERRAIN_ELEVATION_OVERLAY.id,
      label: TERRAIN_ELEVATION_OVERLAY.label,
      spec: () => TERRAIN_ELEVATION_OVERLAY,
    },
  ];
  if (!data) return out;
  const fields = data.fields as unknown as Readonly<Record<string, PlanetFieldArray | undefined>>;
  const sst = fields.sstAnomaly;
  if (
    registry.sstAnomaly !== undefined &&
    sst instanceof Float32Array &&
    fields.currentEast instanceof Float32Array &&
    fields.currentNorth instanceof Float32Array
  ) {
    let memo: OverlaySpec | null = null;
    out.push({
      id: CURRENTS_OVERLAY_ID,
      label: 'Ocean currents',
      spec: () => (memo ??= currentsOverlay(data)),
    });
  }
  for (const season of ['summer', 'winter'] as const) {
    const summer = season === 'summer';
    const p = summer ? 'pressureSummer' : 'pressureWinter';
    const e = summer ? 'windEastSummer' : 'windEastWinter';
    const nn = summer ? 'windNorthSummer' : 'windNorthWinter';
    if (
      registry[p] !== undefined &&
      fields[p] instanceof Float32Array &&
      fields[e] instanceof Float32Array &&
      fields[nn] instanceof Float32Array
    ) {
      let memo: OverlaySpec | null = null;
      out.push({
        id: summer ? WINDS_SUMMER_OVERLAY_ID : WINDS_WINTER_OVERLAY_ID,
        label: summer ? 'Winds (northern summer)' : 'Winds (northern winter)',
        spec: () => (memo ??= windsOverlay(data, season)),
      });
    }
  }
  if (registry.lakeId !== undefined && fields.lakeId) {
    out.push({ id: FISH_OVERLAY_ID, label: FISH_OVERLAY.label, spec: () => FISH_OVERLAY });
  }
  // Those with a name for players come first.
  const names = Object.keys(registry).sort(
    (a, b) => Number(registry[b]?.label !== undefined) - Number(registry[a]?.label !== undefined),
  );
  for (const name of names) {
    const info = registry[name] as PlanetFieldInfo;
    const field = fields[name];
    const usable =
      field instanceof Float32Array
        ? info.array === 'f32'
        : field !== undefined && info.categorical === true;
    if (!usable) continue;
    let memo: OverlaySpec | null = null;
    out.push({
      id: fieldOverlayId(name),
      label: info.label ?? name,
      spec: () => (memo ??= overlayForPlanetField(name, info, field) as OverlaySpec),
    });
  }
  return out;
}
