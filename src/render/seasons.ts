/**
 * Seasonal surface look (M2-08, visual only): snow cover, sea ice and the vegetation tint as
 * functions of the per-vertex seasonal temperature blended to the current year fraction. Pure
 * TypeScript (no three.js) so the curves are unit-tested; {@link SEASONS_GLSL} is the shader
 * mirror built from the same constants (keep the two in step). Colours are linear RGB.
 *
 * Inputs per pixel (interpolated from the vertices, see `planetMaterials.ts`):
 * - `t`: temperature (C) now: the 4 season-centre temperatures of the vertex blended with
 *   `seasonBlendWeights(yearFraction)` (linear between the two nearest season centres);
 * - `trend`: change over the quarter year around now (`seasonTrendWeights`), C; < 0 while cooling;
 * - `amp`: seasonal amplitude, max - min of the 4 (C): ~1-3 in the tropics, 10-25 temperate/boreal.
 * See docs/ARCHITECTURE.md, "Day/night and seasons".
 */

import { hexToLinearRgb } from '../world/biomes';
import { glslFloat as f, glslVec3 as v3, type Rgb } from './atmosphere';

/** Snow albedo (sRGB #f1f4f6, the climate Snow biome colour). */
export const SNOW_ALBEDO: Rgb = hexToLinearRgb(0xf1f4f6);
/** Snow fades in as the temperature falls from {@link SNOW_START_C} to {@link SNOW_FULL_C}. */
export const SNOW_START_C = 1.5;
export const SNOW_FULL_C = -1.5;
/**
 * Steep slopes hold less snow: full cover where the surface normal's `n . up` is above
 * {@link SNOW_FLAT}, down to {@link SNOW_STEEP_SHARE} of it at {@link SNOW_STEEP} and steeper.
 */
const SNOW_FLAT = 0.9;
const SNOW_STEEP = 0.6;
const SNOW_STEEP_SHARE = 0.35;

/** Sea-ice albedo (sRGB #d8e6ef, the SeaIce biome colour). */
export const SEA_ICE_ALBEDO: Rgb = hexToLinearRgb(0xd8e6ef);
/**
 * Sea ice over the ocean as the seasonal air temperature falls from {@link SEA_ICE_START_C} to
 * {@link SEA_ICE_FULL_C}. Tuned for the M2-06 climate, whose polar summer air over the ocean is
 * colder than Earth's (-11 C at 70-80 N): with these, the northern ice covers 2.8% of the ocean in
 * northern summer and 6.4% in winter (seed deity), instead of hardly changing.
 */
export const SEA_ICE_START_C = -5;
export const SEA_ICE_FULL_C = -11;

/**
 * Fresh-water ice (M2-09) on drawn lakes and rivers: still water ({@link stillWater}) freezes as the seasonal
 * temperature falls from {@link LAKE_ICE_START_C} to {@link LAKE_ICE_FULL_C}; flowing water
 * (flow 1) needs it colder, {@link RIVER_ICE_START_C} to {@link RIVER_ICE_FULL_C}; in between
 * the thresholds blend.
 */
export const LAKE_ICE_START_C = -1;
export const LAKE_ICE_FULL_C = -6;
export const RIVER_ICE_START_C = -5;
export const RIVER_ICE_FULL_C = -11;
/** Fresh ice albedo: a little greyer than sea ice (thin, clear ice over dark water). */
export const LAKE_ICE_ALBEDO: Rgb = hexToLinearRgb(0xc9d9e3);

/**
 * Vegetation weight from the vertex colour's greenness `(g - max(r, b)) / g` (linear RGB): 0 for
 * desert, sand, rock, snow and water, ~0.45 taiga, ~0.5 grassland, ~0.75 forest.
 */
const GREEN_START = 0.05;
const GREEN_FULL = 0.45;

/** Autumn foliage colour (sRGB #ac6a2c) and the most of it mixed in. */
export const AUTUMN_COLOR: Rgb = hexToLinearRgb(0xac6a2c);
const AUTUMN_STRENGTH = 0.65;
/** Autumn needs cooling of at least {@link AUTUMN_TREND_START} C per quarter year (full at FULL). */
export const AUTUMN_TREND_START = 1;
export const AUTUMN_TREND_FULL = 4;
/** ... and a temperature in the leaf-turning window: from WARM down to PEAK, gone by COLD. */
export const AUTUMN_WARM_C = 16;
export const AUTUMN_PEAK_C = 10;
export const AUTUMN_COLD_C = -1;
export const AUTUMN_COLD_FULL_C = 4;

/** Winter dullness: vegetation turns toward a dry brownish grey as it gets cold. */
const WINTER_TINT: Rgb = [0.95, 0.82, 0.62];
const WINTER_STRENGTH = 0.6;
const WINTER_START_C = 7;
const WINTER_FULL_C = 0;
/** Only where the seasons are marked: amplitude from START (none) to FULL (full) C. */
const SEASONAL_AMP_START = 4;
const SEASONAL_AMP_FULL = 10;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Interpolated vertex flow (negated, inverse) from which water is all lake. */
const STILL_GAIN = 2;

/** Snow cover in [0, 1] at temperature `t` (C) on a surface with `nUp` = n . up. */
export function snowCover(t: number, nUp: number): number {
  const cold = 1 - smoothstep(SNOW_FULL_C, SNOW_START_C, t);
  const flat = SNOW_STEEP_SHARE + (1 - SNOW_STEEP_SHARE) * smoothstep(SNOW_STEEP, SNOW_FLAT, nUp);
  return cold * flat;
}

/** Sea-ice cover in [0, 1] over the ocean at seasonal temperature `t` (C). */
export function seaIceCover(t: number): number {
  return 1 - smoothstep(SEA_ICE_FULL_C, SEA_ICE_START_C, t);
}

/**
 * Lake share in [0, 1] of water with the interpolated vertex `flow` (M3-25): only lakes are below
 * 0, so a river whose flow ends at the sea (1 to 0) is not taken for one. The gain keeps lakes whole
 * up to their shore, where the flow is interpolated to the 0 of dry vertices.
 */
export function stillWater(flow: number): number {
  return Math.min(1, Math.max(0, -STILL_GAIN * flow));
}

/** Fresh-water ice cover in [0, 1] at temperature `t` (C) on water with `flow` (-1 lake, 1 river). */
export function freshIceCover(t: number, flow: number): number {
  const k = 1 - stillWater(flow);
  const start = LAKE_ICE_START_C + (RIVER_ICE_START_C - LAKE_ICE_START_C) * k;
  const full = LAKE_ICE_FULL_C + (RIVER_ICE_FULL_C - LAKE_ICE_FULL_C) * k;
  return 1 - smoothstep(full, start, t);
}

/** Vegetation weight in [0, 1] of a linear-RGB colour (its relative greenness). */
export function vegetationWeight(r: number, g: number, b: number): number {
  const green = (g - Math.max(r, b)) / Math.max(g, 1e-3);
  return smoothstep(GREEN_START, GREEN_FULL, green);
}

/** Autumn amount in [0, 1] (before the vegetation weight) at temperature `t` and trend. */
export function autumnAmount(t: number, trend: number): number {
  const cooling = smoothstep(AUTUMN_TREND_START, AUTUMN_TREND_FULL, -trend);
  const leafWindow =
    (1 - smoothstep(AUTUMN_PEAK_C, AUTUMN_WARM_C, t)) *
    smoothstep(AUTUMN_COLD_C, AUTUMN_COLD_FULL_C, t);
  return cooling * leafWindow;
}

/** Winter dullness in [0, 1] (before the vegetation weight) at temperature `t`, amplitude `amp`. */
export function winterAmount(t: number, amp: number): number {
  return (
    (1 - smoothstep(WINTER_FULL_C, WINTER_START_C, t)) *
    smoothstep(SEASONAL_AMP_START, SEASONAL_AMP_FULL, amp)
  );
}

/**
 * The seasonal albedo of a surface colour `c` (linear RGB): vegetation tinted toward autumn
 * colours while cooling and dulled in the cold, then snow on land (`land` 1 above sea level, 0
 * for the sea floor, whose ice is drawn on the water surface). Writes into and returns `out`.
 */
export function seasonalAlbedo(
  c: Rgb,
  t: number,
  trend: number,
  amp: number,
  nUp: number,
  land: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const veg = vegetationWeight(c[0], c[1], c[2]);
  const autumn = veg * autumnAmount(t, trend) * AUTUMN_STRENGTH;
  const winter = veg * winterAmount(t, amp) * WINTER_STRENGTH;
  const luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const snow = land * snowCover(t, nUp);
  for (let k = 0; k < 3; k++) {
    let v = (c[k] as number) + ((AUTUMN_COLOR[k] as number) - (c[k] as number)) * autumn;
    v += (luma * (WINTER_TINT[k] as number) - v) * winter;
    out[k] = v + ((SNOW_ALBEDO[k] as number) - v) * snow;
  }
  return out;
}

/**
 * GLSL mirror: `stillWater(flow)`, `snowCover(t, nUp)`, `seaIceCover(t)`, `freshIceCover(t, flow)`, `seasonalAlbedo(c, climate, nUp, land)` with
 * `climate = vec3(t, trend, amp)`. GLSL `smoothstep` needs edge0 < edge1, hence the `1.0 -` forms.
 */
export const SEASONS_GLSL = /* glsl */ `
mediump float snowCover(mediump float t, mediump float nUp) {
  mediump float cold = 1.0 - smoothstep(${f(SNOW_FULL_C)}, ${f(SNOW_START_C)}, t);
  mediump float level = ${f(SNOW_STEEP_SHARE)} + ${f(1 - SNOW_STEEP_SHARE)} *
    smoothstep(${f(SNOW_STEEP)}, ${f(SNOW_FLAT)}, nUp);
  return cold * level;
}
mediump float seaIceCover(mediump float t) {
  return 1.0 - smoothstep(${f(SEA_ICE_FULL_C)}, ${f(SEA_ICE_START_C)}, t);
}
mediump float stillWater(mediump float flow) {
  return clamp(${f(-STILL_GAIN)} * flow, 0.0, 1.0);
}
mediump float freshIceCover(mediump float t, mediump float flow) {
  mediump float k = 1.0 - stillWater(flow);
  mediump float start = mix(${f(LAKE_ICE_START_C)}, ${f(RIVER_ICE_START_C)}, k);
  mediump float full = mix(${f(LAKE_ICE_FULL_C)}, ${f(RIVER_ICE_FULL_C)}, k);
  return 1.0 - smoothstep(full, start, t);
}
mediump vec3 seasonalAlbedo(mediump vec3 c, mediump vec3 climate, mediump float nUp,
    mediump float land) {
  mediump float t = climate.x;
  mediump float green = (c.g - max(c.r, c.b)) / max(c.g, 0.001);
  mediump float veg = smoothstep(${f(GREEN_START)}, ${f(GREEN_FULL)}, green);
  mediump float cooling = smoothstep(${f(AUTUMN_TREND_START)}, ${f(AUTUMN_TREND_FULL)}, -climate.y);
  mediump float leafWindow = (1.0 - smoothstep(${f(AUTUMN_PEAK_C)}, ${f(AUTUMN_WARM_C)}, t)) *
    smoothstep(${f(AUTUMN_COLD_C)}, ${f(AUTUMN_COLD_FULL_C)}, t);
  mediump float autumn = veg * cooling * leafWindow * ${f(AUTUMN_STRENGTH)};
  mediump float winter = veg * (1.0 - smoothstep(${f(WINTER_FULL_C)}, ${f(WINTER_START_C)}, t)) *
    smoothstep(${f(SEASONAL_AMP_START)}, ${f(SEASONAL_AMP_FULL)}, climate.z) * ${f(WINTER_STRENGTH)};
  mediump float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  mediump vec3 v = mix(c, ${v3(AUTUMN_COLOR)}, autumn);
  v = mix(v, luma * ${v3(WINTER_TINT)}, winter);
  return mix(v, ${v3(SNOW_ALBEDO)}, land * snowCover(t, nUp));
}
`;
