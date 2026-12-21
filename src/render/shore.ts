/**
 * Shore water (M3-02): what the terrain shader adds to the sea near coasts, per pixel, from the
 * sea-floor depth under the fragment (`R - |p|`) and the per-vertex `shore` attribute (surf
 * strength, murk) of the planet chunks:
 * - **depth tint**: shallow water glows a little turquoise (in-scattering over a light floor), on
 *   top of the M1-09 absorption, so shelves read lighter from far away;
 * - **murk**: marsh / delta water turns muddy green-brown;
 * - **foam**: a swash line at the waterline plus wave bands that travel toward the shore
 *   (crests where `depth * k + time * w` is a multiple of 2 pi: depth falls as time grows), in
 *   a band of depth that grows with the surf strength, broken up by value noise; the moving
 *   bands fade out where a pixel spans too much depth to resolve them (no shimmer), and all foam
 *   fades out from orbit.
 * TS mirrors of the GLSL are here for tests. See docs/ARCHITECTURE.md, "Coasts".
 */

import { glslFloat as f, glslVec3 as v3, type Rgb } from './atmosphere';

/** Depth (m) over which the shallow-water tint fades out, and its colour (x the surface light). */
export const SHALLOW_TINT_DEPTH_M = 10;
export const SHALLOW_TINT: Rgb = [0.012, 0.05, 0.045];
/** Murky water colour (x the surface light) and the most of the water it replaces. */
export const MURK_COLOR: Rgb = [0.05, 0.05, 0.025];
export const MURK_STRENGTH = 0.45;
/** Foam albedo. */
export const FOAM_ALBEDO = 0.8;
/** Depth (m) of the surf band at surf strength 1 (0.4 of it at 0), wave spacing in depth (m). */
export const FOAM_DEPTH_M = 1.6;
export const FOAM_SPACING_M = 0.55;
/** Seconds between wave crests at one place. */
export const FOAM_PERIOD_S = 6;
/** Swash line: depth (m) of the always-on foam at the waterline. */
export const SWASH_DEPTH_M = 0.18;
/** Foam fades out from orbit between these camera distances (planet radii). */
export const FOAM_NEAR = 1.3;
export const FOAM_FAR = 2.0;
/** Wave time wraps after this many seconds (a whole number of periods: no jump). */
export const WAVE_TIME_WRAP_S = 100 * FOAM_PERIOD_S;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Wave time uniform value for a clock in seconds (wrapped to {@link WAVE_TIME_WRAP_S}). */
export function waveTime(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  const t = seconds % WAVE_TIME_WRAP_S;
  return t < 0 ? t + WAVE_TIME_WRAP_S : t;
}

/**
 * Foam cover in [0, 1] at sea-floor depth `depthM` (>= 0) with surf strength `surf`, wave time
 * `time` (s), depth change across the pixel `pixelDepthM` (fwidth), break-up noise `noise` in
 * [-1, 1] and camera distance `camDist` (planet radii). Mirrors `shoreFoam` in the GLSL.
 */
export function shoreFoam(
  depthM: number,
  surf: number,
  time: number,
  pixelDepthM: number,
  noise: number,
  camDist: number,
): number {
  if (surf <= 0 || depthM < 0) return 0;
  const band = FOAM_DEPTH_M * (0.4 + 0.6 * surf);
  const cover = 1 - smoothstep(0.5 * band, band + pixelDepthM, depthM);
  const phase =
    (depthM * 2 * Math.PI) / FOAM_SPACING_M + (time * 2 * Math.PI) / FOAM_PERIOD_S + 2.5 * noise;
  const crest = smoothstep(0.55, 0.9, 0.5 + 0.5 * Math.sin(phase));
  const resolved = 1 - smoothstep(0.15 * FOAM_SPACING_M, 0.45 * FOAM_SPACING_M, pixelDepthM);
  const swash = 1 - smoothstep(SWASH_DEPTH_M, 2 * SWASH_DEPTH_M + pixelDepthM, depthM);
  const patchy = smoothstep(-0.6, 0.4, noise);
  const waves = crest * cover * resolved * patchy;
  const foam = surf * Math.max(waves, 0.85 * swash * (0.5 + 0.5 * patchy));
  return foam * (1 - smoothstep(FOAM_NEAR, FOAM_FAR, camDist));
}

/**
 * Lake shores (M3-11): the shallow tint fades out over this depth (m) of drawn lake water
 * (lakes are shallower than shelves: their beds reach ~5 m within ~80 m of the shore), and the
 * calm swash line (no surf bands: small sheltered water) has this strength.
 */
export const LAKE_TINT_DEPTH_M = 4;
export const LAKE_FOAM = 0.55;

/** Shallow tint weight at lake water depth `depthM` (M3-11). */
export function lakeTint(depthM: number): number {
  return depthM <= 0 ? 0 : 1 - smoothstep(0, LAKE_TINT_DEPTH_M, depthM);
}

/**
 * Calm lake foam (M3-11) at drawn water depth `depthM` with the depth change across the pixel
 * `pixelDepthM`, break-up noise `noise` in [-1, 1] and camera distance `camDist` (planet radii):
 * the swash line of {@link shoreFoam} only (widened by the pixel span so it never breaks up),
 * {@link LAKE_FOAM} strong, faded out from orbit like the sea's. Mirrors `lakeFoam` in the GLSL.
 */
export function lakeFoam(
  depthM: number,
  pixelDepthM: number,
  noise: number,
  camDist: number,
): number {
  if (depthM < 0) return 0;
  const swash = 1 - smoothstep(SWASH_DEPTH_M, 2 * SWASH_DEPTH_M + pixelDepthM, depthM);
  const patchy = smoothstep(-0.6, 0.4, noise);
  return (
    LAKE_FOAM * 0.85 * swash * (0.5 + 0.5 * patchy) * (1 - smoothstep(FOAM_NEAR, FOAM_FAR, camDist))
  );
}

/** Shallow-water tint weight at sea-floor depth `depthM`. */
export function shallowTint(depthM: number): number {
  return depthM <= 0 ? 0 : 1 - smoothstep(0, SHALLOW_TINT_DEPTH_M, depthM);
}

/**
 * GLSL mirror (needs `RELIEF_GLSL` for `grainNoise` and `uSunDir`): `shoreFoam(depthM, surf,
 * time, pixelDepthM, noise, camDist)`, `shallowTint(depthM)`, `lakeTint(depthM)`,
 * `lakeFoam(depthM, pixelDepthM, noise, camDist)` (M3-11), `SHALLOW_TINT`, `MURK_COLOR`,
 * `FOAM_ALBEDO`.
 */
export const SHORE_GLSL = /* glsl */ `
const mediump vec3 SHALLOW_TINT = ${v3(SHALLOW_TINT)};
const mediump vec3 MURK_COLOR = ${v3(MURK_COLOR)};
mediump float shallowTint(mediump float depthM) {
  return depthM <= 0.0 ? 0.0 : 1.0 - smoothstep(0.0, ${f(SHALLOW_TINT_DEPTH_M)}, depthM);
}
mediump float shoreFoam(highp float depthM, mediump float surf, highp float time,
    highp float pixelDepthM, mediump float noise, highp float camDist) {
  if (surf <= 0.0 || depthM < 0.0) return 0.0;
  mediump float band = ${f(FOAM_DEPTH_M)} * (0.4 + 0.6 * surf);
  mediump float cover = 1.0 - smoothstep(0.5 * band, band + pixelDepthM, depthM);
  highp float phase = depthM * ${f((2 * Math.PI) / FOAM_SPACING_M)} +
    time * ${f((2 * Math.PI) / FOAM_PERIOD_S)} + 2.5 * noise;
  mediump float crest = smoothstep(0.55, 0.9, 0.5 + 0.5 * sin(phase));
  mediump float resolved = 1.0 - smoothstep(${f(0.15 * FOAM_SPACING_M)}, ${f(0.45 * FOAM_SPACING_M)}, pixelDepthM);
  mediump float swash = 1.0 - smoothstep(${f(SWASH_DEPTH_M)}, ${f(2 * SWASH_DEPTH_M)} + pixelDepthM, depthM);
  mediump float patchy = smoothstep(-0.6, 0.4, noise);
  mediump float waves = crest * cover * resolved * patchy;
  mediump float foam = surf * max(waves, 0.85 * swash * (0.5 + 0.5 * patchy));
  return foam * (1.0 - smoothstep(${f(FOAM_NEAR)}, ${f(FOAM_FAR)}, camDist));
}
mediump float lakeTint(highp float depthM) {
  return depthM <= 0.0 ? 0.0 : 1.0 - smoothstep(0.0, ${f(LAKE_TINT_DEPTH_M)}, depthM);
}
mediump float lakeFoam(highp float depthM, highp float pixelDepthM, mediump float noise,
    highp float camDist) {
  if (depthM < 0.0) return 0.0;
  mediump float swash = 1.0 - smoothstep(${f(SWASH_DEPTH_M)}, ${f(2 * SWASH_DEPTH_M)} + pixelDepthM, depthM);
  mediump float patchy = smoothstep(-0.6, 0.4, noise);
  return ${f(LAKE_FOAM * 0.85)} * swash * (0.5 + 0.5 * patchy) *
    (1.0 - smoothstep(${f(FOAM_NEAR)}, ${f(FOAM_FAR)}, camDist));
}
`;
