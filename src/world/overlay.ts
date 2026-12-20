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
import type { PlanetGrid } from './planetGrid';
import type { Terrain } from './terrain';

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
  readonly scale: 'linear' | 'log';
  /** Value range in the source's units (for log: `min > 0`). */
  readonly min: number;
  readonly max: number;
  /** Legend units text. */
  readonly units: string;
  /** Legend value = source value * `displayScale` (default 1; e.g. normalized elevation -> m). */
  readonly displayScale?: number;
}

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
  return (x, y, z, out, offset) => {
    const t = overlayT(spec, valueAt(x, y, z));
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

/** Values sampled (strided) to estimate a field overlay's range. */
export const OVERLAY_RANGE_SAMPLES = 8192;
/** Linear field overlays span this percentile to its complement (values beyond clamp). */
export const OVERLAY_RANGE_PERCENTILE = 0.01;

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
  const base = { id: `field:${name}`, label: name, source: 'field' as const, field: name };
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

/** An entry of the overlay selector; the spec (with the data range) is computed on first use. */
export interface OverlayChoice {
  readonly id: string;
  readonly label: string;
  /** The overlay (memoized; a field's range scan costs ~2 ms at n = 128, so only on demand). */
  spec(): OverlaySpec;
}

/**
 * Overlays the player can pick: terrain height always, plus one per Float32 field in
 * `registry` (default `PLANET_FIELD_INFO`) present in `data` (registry order) once the planet
 * data exists. Cheap: no field is scanned until its `spec()` is asked for.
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
  for (const name of Object.keys(registry)) {
    const info = registry[name] as PlanetFieldInfo;
    const field = fields[name];
    if (info.array !== 'f32' || !(field instanceof Float32Array)) continue;
    let memo: OverlaySpec | null = null;
    out.push({
      id: `field:${name}`,
      label: name,
      spec: () => (memo ??= overlayForPlanetField(name, info, field) as OverlaySpec),
    });
  }
  return out;
}
