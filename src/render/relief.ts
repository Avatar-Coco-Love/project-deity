/**
 * Relief accent (M3-01a): makes mountain belts readable from orbit without touching geometry.
 * The terrain's true relief is a few per mille of the radius, so from the home view its slopes
 * barely change the lighting, worst under a high sun. The terrain shader therefore
 * - tilts the **lighting normal** away from the local up by a factor that grows with the camera
 *   distance (1 near the surface, {@link RELIEF_ORBIT_TILT} at orbit), so slopes shade as if
 *   steeper; positions, picking and seams are unchanged (only shading);
 * - paints **bare rock on steep slopes** (from the true normal, so it does not depend on the
 *   distance) before the seasonal snow, which keeps the high peaks white.
 * TS mirrors of the GLSL are below for tests. See docs/ARCHITECTURE.md, "Water and atmosphere".
 */

import { BIOME_COLORS_LINEAR, Biome } from '../world/biomes';
import { glslFloat as f, glslVec3 as v3 } from './atmosphere';

/** Lighting-normal tilt factor at orbit distance (1 = true relief). */
export const RELIEF_ORBIT_TILT = 3;
/** Camera distance (planet radii) where the tilt starts to grow, and where it is full. */
export const RELIEF_NEAR = 1.15;
export const RELIEF_FAR = 2.2;
/** Steepness `1 - n.up` (true normal) where rock starts to show and where it is full. */
export const ROCK_SLOPE_START = 0.06;
export const ROCK_SLOPE_FULL = 0.22;
/** Most of the colour that slope rock replaces. */
export const ROCK_SLOPE_STRENGTH = 0.75;

/** Linear-RGB rock colour (the Mountain biome's). */
export const ROCK_LINEAR: readonly [number, number, number] = [
  BIOME_COLORS_LINEAR[3 * Biome.Mountain] as number,
  BIOME_COLORS_LINEAR[3 * Biome.Mountain + 1] as number,
  BIOME_COLORS_LINEAR[3 * Biome.Mountain + 2] as number,
];

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * The tilt fades out toward the limb, where the view grazes the surface (`dot(up, view)` below
 * {@link RELIEF_LIMB_FULL}): there foreshortening already exaggerates slopes, and coarse chunk
 * normals would turn into streaks.
 */
export const RELIEF_LIMB_START = 0.15;
export const RELIEF_LIMB_FULL = 0.45;

/**
 * Lighting-normal tilt factor for a camera at `distance` planet radii from the centre, at a point
 * seen at `upDotView` = dot(local up, direction to the camera) (default: straight down).
 */
export function reliefTilt(distance: number, upDotView = 1): number {
  return (
    1 +
    (RELIEF_ORBIT_TILT - 1) *
      smoothstep(RELIEF_NEAR, RELIEF_FAR, distance) *
      smoothstep(RELIEF_LIMB_START, RELIEF_LIMB_FULL, upDotView)
  );
}

/**
 * `n` with its tangential part (relative to the unit `up`) scaled by `k`, renormalized: the
 * lighting normal. Never points below the horizon if `n` does not.
 */
export function tiltNormal(
  n: readonly [number, number, number],
  up: readonly [number, number, number],
  k: number,
): [number, number, number] {
  const d = n[0] * up[0] + n[1] * up[1] + n[2] * up[2];
  const x = up[0] * d + (n[0] - up[0] * d) * k;
  const y = up[1] * d + (n[1] - up[1] * d) * k;
  const z = up[2] * d + (n[2] - up[2] * d) * k;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Share of rock on a slope with `nUp` = dot(true normal, up). */
export function slopeRock(nUp: number): number {
  return ROCK_SLOPE_STRENGTH * smoothstep(ROCK_SLOPE_START, ROCK_SLOPE_FULL, 1 - nUp);
}

/**
 * Facets (M3-10): near the surface the lighting normal leans toward the triangle's own (flat)
 * normal by up to {@link FACET_STRENGTH}, so close-up ground reads as crisp low-poly facets
 * instead of soft Gouraud blobs; the share fades out between {@link FACET_NEAR} and
 * {@link FACET_FAR} planet radii of camera distance (at orbit triangles are a few pixels wide and
 * the smooth normals read better).
 */
export const FACET_STRENGTH = 0.6;
export const FACET_NEAR = 1.2;
export const FACET_FAR = 1.8;

/**
 * Ground grain (M3-10): per-pixel value noise (2 octaves, {@link GRAIN_WAVELENGTH_M} and a third of
 * it) scales the albedo by up to +-{@link GRAIN_STRENGTH} near the surface, so ground seen from
 * a few hundred metres has texture-like detail below the vertex spacing. Each octave fades out
 * where it would be finer than {@link GRAIN_MIN_PIXELS} pixels (screen derivatives, no shimmer)
 * and with the facets' distance fade; the branch is skipped from orbit.
 */
export const GRAIN_WAVELENGTH_M = 9;
export const GRAIN_STRENGTH = 0.1;
export const GRAIN_MIN_PIXELS = 3;

/**
 * Ground detail by biome (M3-06, ground view): a procedural micro-relief (2 octaves of value noise
 * with analytic gradients, {@link DETAIL_WAVELENGTH_M} and a third of it) perturbs the lighting
 * normal, with an amplitude from the ground's signals ({@link detailAmplitude}: bare rock and
 * sparse cover are rough, meadows smooth, forest floors in between), and the albedo gets a
 * biome-dependent pattern: meadow patches (cover), leaf litter (tree cover), pebbles (sparse
 * ground) and cracks (rock). Each octave fades out below {@link GRAIN_MIN_PIXELS} pixels per
 * wavelength, and the whole term with the facet fade (skipped from orbit and under overlays).
 */
export const DETAIL_WAVELENGTH_M = 2.4;
/** Micro-relief amplitude (metres): base, plus bare rock, sparse cover and forest floor. */
export const DETAIL_BASE_M = 0.06;
export const DETAIL_ROCK_M = 0.3;
export const DETAIL_SPARSE_M = 0.12;
export const DETAIL_FOREST_M = 0.08;
/** Albedo pattern strengths: meadow patches, leaf litter, pebbles, rock cracks. */
export const DETAIL_MEADOW = 0.14;
export const DETAIL_LITTER = 0.22;
export const DETAIL_PEBBLES = 0.16;
export const DETAIL_CRACKS = 0.25;

/**
 * Micro-relief amplitude (metres) of land with plant cover `cover`, tree cover `canopy` (both
 * 0..1, the M3-04 `vegetation` attribute) and slope-rock share `rock` (0..1).
 */
export function detailAmplitude(cover: number, canopy: number, rock: number): number {
  const c = Math.min(1, Math.max(0, cover));
  return (
    DETAIL_BASE_M +
    DETAIL_ROCK_M * Math.min(1, Math.max(0, rock)) +
    DETAIL_SPARSE_M * (1 - c) +
    DETAIL_FOREST_M * Math.min(1, Math.max(0, canopy))
  );
}

/** Facet share of the lighting normal for a camera at `distance` planet radii. */
export function facetAmount(distance: number): number {
  return FACET_STRENGTH * (1 - smoothstep(FACET_NEAR, FACET_FAR, distance));
}

/**
 * GLSL mirror: `reliefTilt(distance, upDotView)`, `tiltNormal(n, up, k)`, `facetAmount(distance)`,
 * `groundGrain(p, metresPerUnit, fade)`, `slopeRock(nUp)`, `ROCK_COLOR`.
 */
export const RELIEF_GLSL = /* glsl */ `
const mediump vec3 ROCK_COLOR = ${v3(ROCK_LINEAR)};
mediump float reliefTilt(highp float distance, mediump float upDotView) {
  return 1.0 + ${f(RELIEF_ORBIT_TILT - 1)} * smoothstep(${f(RELIEF_NEAR)}, ${f(RELIEF_FAR)}, distance) *
    smoothstep(${f(RELIEF_LIMB_START)}, ${f(RELIEF_LIMB_FULL)}, upDotView);
}
mediump vec3 tiltNormal(mediump vec3 n, mediump vec3 up, mediump float k) {
  mediump float d = dot(n, up);
  return normalize(up * d + (n - up * d) * k);
}
mediump float facetAmount(highp float distance) {
  return ${f(FACET_STRENGTH)} * (1.0 - smoothstep(${f(FACET_NEAR)}, ${f(FACET_FAR)}, distance));
}
highp float grainHash(highp vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
highp float grainNoise(highp vec3 p) {
  highp vec3 i = floor(p);
  highp vec3 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  highp float a = mix(grainHash(i), grainHash(i + vec3(1.0, 0.0, 0.0)), f.x);
  highp float b = mix(grainHash(i + vec3(0.0, 1.0, 0.0)), grainHash(i + vec3(1.0, 1.0, 0.0)), f.x);
  highp float c = mix(grainHash(i + vec3(0.0, 0.0, 1.0)), grainHash(i + vec3(1.0, 0.0, 1.0)), f.x);
  highp float d = mix(grainHash(i + vec3(0.0, 1.0, 1.0)), grainHash(i + vec3(1.0, 1.0, 1.0)), f.x);
  return mix(mix(a, b, f.y), mix(c, d, f.y), f.z) * 2.0 - 1.0;
}
// Brightness factor of the ground grain at world position p (world units; metresPerUnit converts).
mediump float groundGrain(highp vec3 p, highp float metresPerUnit, mediump float fade) {
  highp vec3 q = p * (metresPerUnit * ${f(1 / GRAIN_WAVELENGTH_M)});
  highp float px = length(fwidth(q));
  mediump float w0 = 1.0 - smoothstep(${f(1 / (2 * GRAIN_MIN_PIXELS))}, ${f(1 / GRAIN_MIN_PIXELS)}, px);
  mediump float w1 = 1.0 - smoothstep(${f(1 / (6 * GRAIN_MIN_PIXELS))}, ${f(1 / (3 * GRAIN_MIN_PIXELS))}, px);
  mediump float g = 0.0;
  if (w0 > 0.0) g += 0.65 * w0 * grainNoise(q);
  if (w1 > 0.0) g += 0.35 * w1 * grainNoise(q * 3.0 + 17.0);
  // A contrast curve: grains with crisp edges rather than soft blobs.
  g = smoothstep(-0.3, 0.3, g) * 2.0 - 1.0;
  return 1.0 + ${f(GRAIN_STRENGTH)} * fade * g;
}
// Value noise with its analytic gradient: (d/dx, d/dy, d/dz, value), value in [-1, 1].
highp vec4 grainNoiseD(highp vec3 p) {
  highp vec3 i = floor(p);
  highp vec3 f = p - i;
  highp vec3 u = f * f * (3.0 - 2.0 * f);
  highp vec3 du = 6.0 * f * (1.0 - f);
  highp float a = grainHash(i);
  highp float b = grainHash(i + vec3(1.0, 0.0, 0.0));
  highp float c = grainHash(i + vec3(0.0, 1.0, 0.0));
  highp float d = grainHash(i + vec3(1.0, 1.0, 0.0));
  highp float e = grainHash(i + vec3(0.0, 0.0, 1.0));
  highp float g = grainHash(i + vec3(1.0, 0.0, 1.0));
  highp float h = grainHash(i + vec3(0.0, 1.0, 1.0));
  highp float k = grainHash(i + vec3(1.0, 1.0, 1.0));
  highp float k1 = b - a;
  highp float k2 = c - a;
  highp float k3 = e - a;
  highp float k4 = a - b - c + d;
  highp float k5 = a - c - e + h;
  highp float k6 = a - b - e + g;
  highp float k7 = -a + b + c - d + e - g - h + k;
  highp float v = a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z +
    k6 * u.z * u.x + k7 * u.x * u.y * u.z;
  highp vec3 grad = du * vec3(
    k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,
    k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,
    k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y);
  return vec4(grad * 2.0, v * 2.0 - 1.0);
}
// Ground detail by biome (M3-06): perturbs the lighting normal n (micro-relief of amplitude
// detailAmplitude) and returns the albedo factor. pm: position in metres; pxM: metres per pixel;
// fade: 0..1 (the facet fade); cover, canopy, rock: the ground's signals (0..1).
mediump vec3 groundDetail(highp vec3 pm, highp float pxM, mediump float fade, mediump float cover,
    mediump float canopy, mediump float rock, inout mediump vec3 n) {
  mediump float amp = ${f(DETAIL_BASE_M)} + ${f(DETAIL_ROCK_M)} * rock +
    ${f(DETAIL_SPARSE_M)} * (1.0 - cover) + ${f(DETAIL_FOREST_M)} * canopy;
  highp float l0 = ${f(DETAIL_WAVELENGTH_M)};
  highp float l1 = l0 / 3.0;
  mediump float w0 = fade * (1.0 - smoothstep(l0 / ${f(2 * GRAIN_MIN_PIXELS)}, l0 / ${f(GRAIN_MIN_PIXELS)}, pxM));
  mediump float w1 = fade * (1.0 - smoothstep(l1 / ${f(2 * GRAIN_MIN_PIXELS)}, l1 / ${f(GRAIN_MIN_PIXELS)}, pxM));
  mediump vec3 col = vec3(1.0);
  if (w0 <= 0.0) return col;
  highp vec4 o0 = grainNoiseD(pm / l0 + 5.3);
  highp vec3 grad = o0.xyz * (w0 * amp / l0);
  highp vec4 o1 = vec4(0.0);
  if (w1 > 0.0) {
    o1 = grainNoiseD(pm / l1 - 11.7);
    grad += o1.xyz * (w1 * 0.45 * amp / l1);
  }
  // Slope of the micro-relief, tangential to n.
  grad -= n * dot(grad, n);
  n = normalize(n - grad);
  // Albedo patterns: meadow patches (warm / cool), leaf litter under trees, pebbles on sparse
  // ground, cracks in rock.
  mediump float meadow = cover * (1.0 - canopy) * (1.0 - rock);
  col *= 1.0 + ${f(DETAIL_MEADOW)} * w0 * meadow * o0.w * vec3(1.0, 0.45, -0.6);
  col *= 1.0 - ${f(DETAIL_LITTER)} * w0 * canopy * smoothstep(0.1, 0.6, o0.w);
  mediump float speck = smoothstep(0.35, 0.7, abs(o1.w)) * sign(o1.w);
  col *= 1.0 + ${f(DETAIL_PEBBLES)} * w1 * (1.0 - cover) * (1.0 - rock) * speck;
  mediump float crack = 1.0 - smoothstep(0.0, 0.06, abs(o0.w));
  col *= 1.0 - ${f(DETAIL_CRACKS)} * w0 * rock * crack;
  return col;
}
mediump float slopeRock(mediump float nUp) {
  return ${f(ROCK_SLOPE_STRENGTH)} * smoothstep(${f(ROCK_SLOPE_START)}, ${f(ROCK_SLOPE_FULL)}, 1.0 - nUp);
}
`;
