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

/** GLSL mirror: `reliefTilt(distance, upDotView)`, `tiltNormal(n, up, k)`, `slopeRock(nUp)`, `ROCK_COLOR`. */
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
mediump float slopeRock(mediump float nUp) {
  return ${f(ROCK_SLOPE_STRENGTH)} * smoothstep(${f(ROCK_SLOPE_START)}, ${f(ROCK_SLOPE_FULL)}, 1.0 - nUp);
}
`;
