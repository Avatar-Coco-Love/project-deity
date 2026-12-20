/**
 * Lighting and atmosphere model (M1-09, visual only): sunlight, ambient and sky/haze colours as
 * functions of the local sun elevation, the haze amount along a view ray, and the display sun
 * direction. Pure TypeScript (no three.js) so the curves are unit-tested; {@link ATMOSPHERE_GLSL}
 * is the shader mirror built from the same constants (keep the two in step). Colours are linear
 * RGB. See docs/ARCHITECTURE.md, "Water and atmosphere".
 */

import type { Vec3 } from '../shared/math';
import { TICKS_PER_DAY, TICKS_PER_YEAR, sunDirection } from '../sim/clock';

/** Linear-RGB triple. */
export type Rgb = readonly [number, number, number];

/**
 * Display time until M2-08 drives the sun from the clock: northern summer solstice (year
 * fraction 0.25, declination +23.4 degrees), time of day 0.32, so the subsolar point is ~65
 * degrees east of the home camera (lon 0) and the terminator crosses the home view's left half.
 */
export const DISPLAY_TICK = Math.round(0.25 * TICKS_PER_YEAR + 0.32 * TICKS_PER_DAY);

/** The sun direction (unit, world space) drawn until M2-08 (`sunDirection(DISPLAY_TICK)`). */
export function displaySunDirection(): Vec3 {
  return sunDirection(DISPLAY_TICK);
}

/** Direct sunlight at noon and at sunset (linear RGB, intensity included). */
export const SUN_NOON: Rgb = [1.15, 1.1, 1.0];
export const SUN_SET: Rgb = [1.1, 0.5, 0.22];
/** Sun elevation (sine) over which direct light fades in at the terminator (sun disc rising). */
export const SUN_RISE_START = -0.04;
export const SUN_RISE_END = 0.08;
/** Sun elevation (sine) below which sunlight is reddened (fully at the horizon). */
export const SUN_WARM_END = 0.35;
/** Sky (ambient) light by day and by night: night stays dim and cool, but readable. */
export const AMBIENT_DAY: Rgb = [0.3, 0.34, 0.4];
export const AMBIENT_NIGHT: Rgb = [0.045, 0.06, 0.11];
/** Sun elevation band over which ambient light goes from night to day (twilight). */
export const AMBIENT_NIGHT_END = -0.25;
export const AMBIENT_DAY_START = 0.2;
/** Atmosphere colour (haze, rim glow, water reflections) by day, at sunset and by night. */
export const SKY_DAY: Rgb = [0.24, 0.45, 0.95];
export const SKY_SUNSET: Rgb = [0.95, 0.38, 0.12];
export const SKY_NIGHT: Rgb = [0.012, 0.018, 0.045];
/** Width (in sun-elevation sine) and strength of the sunset band around the terminator. */
export const SUNSET_WIDTH = 0.12;
export const SUNSET_STRENGTH = 0.4;
/** Sun elevation band over which the sky goes from night to day. */
export const SKY_NIGHT_END = -0.3;
export const SKY_DAY_START = 0.25;
/**
 * Haze along a view ray: `1 - exp(-HAZE_DENSITY / (mu + HAZE_BIAS))`, `mu` = cosine between the
 * ray (reversed) and the local up. ~3% looking straight down, ~45% at grazing angles: the planet's
 * limb glows, close-ups (looking down) stay clear.
 */
export const HAZE_DENSITY = 0.03;
export const HAZE_BIAS = 0.04;
/** Haze multiplier while a data overlay is shown (keep the overlay's colours readable). */
export const OVERLAY_HAZE = 0.3;
/** Atmosphere rim above the planet: thickness (radii), glow falloff exponent and brightness. */
export const ATMOSPHERE_HEIGHT = 0.06;
export const ATMOSPHERE_FALLOFF = 2.2;
export const ATMOSPHERE_GLOW = 0.9;
/** Background (space) colour, linear RGB of sRGB #0b0d17. */
export const SPACE_COLOR: Rgb = [0.0033, 0.004, 0.0086];
/** Overlay lighting: a headlight (ambient + diffuse toward the camera), independent of the sun. */
export const OVERLAY_AMBIENT = 0.55;
export const OVERLAY_DIFFUSE = 0.5;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const mix = (a: Rgb, b: Rgb, t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Direct sunlight colour at a surface point whose up vector makes `cosSun` with the sun. */
export function sunlightColor(cosSun: number): [number, number, number] {
  const day = smoothstep(SUN_RISE_START, SUN_RISE_END, cosSun);
  const warm = 1 - smoothstep(0, SUN_WARM_END, cosSun);
  const c = mix(SUN_NOON, SUN_SET, warm);
  return [c[0] * day, c[1] * day, c[2] * day];
}

/** Ambient (sky) light colour at sun elevation `cosSun`. */
export function ambientColor(cosSun: number): [number, number, number] {
  return mix(AMBIENT_NIGHT, AMBIENT_DAY, smoothstep(AMBIENT_NIGHT_END, AMBIENT_DAY_START, cosSun));
}

/** Atmosphere colour (haze, rim, reflected sky) at sun elevation `cosSun`. */
export function skyColor(cosSun: number): [number, number, number] {
  const base = mix(SKY_NIGHT, SKY_DAY, smoothstep(SKY_NIGHT_END, SKY_DAY_START, cosSun));
  const s = Math.exp(-((cosSun / SUNSET_WIDTH) ** 2));
  const k = s * SUNSET_STRENGTH;
  return [base[0] + SKY_SUNSET[0] * k, base[1] + SKY_SUNSET[1] * k, base[2] + SKY_SUNSET[2] * k];
}

/** Haze fraction in [0, 1) for a view ray meeting the surface at cosine `mu` to the local up. */
export function hazeAmount(mu: number): number {
  return 1 - Math.exp(-HAZE_DENSITY / (Math.max(0, mu) + HAZE_BIAS));
}

/** Rim glow in [0, 1] for a sky ray passing `height` (radii) above the surface at its lowest. */
export function atmosphereGlow(height: number): number {
  const x = Math.min(1, Math.max(0, height / ATMOSPHERE_HEIGHT));
  return (1 - x) ** ATMOSPHERE_FALLOFF;
}

const f = (v: number): string => {
  const s = String(v);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};
const v3 = (c: Rgb): string => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;

/**
 * GLSL mirror of the functions above (declares `uniform vec3 uSunDir`): `sunlightColor`,
 * `ambientColor`, `skyColor`, `hazeAmount`, `atmosphereGlow`. Colour maths in mediump.
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
uniform vec3 uSunDir;
mediump vec3 sunlightColor(mediump float cosSun) {
  mediump float day = smoothstep(${f(SUN_RISE_START)}, ${f(SUN_RISE_END)}, cosSun);
  mediump float warm = 1.0 - smoothstep(0.0, ${f(SUN_WARM_END)}, cosSun);
  return mix(${v3(SUN_NOON)}, ${v3(SUN_SET)}, warm) * day;
}
mediump vec3 ambientColor(mediump float cosSun) {
  return mix(${v3(AMBIENT_NIGHT)}, ${v3(AMBIENT_DAY)},
    smoothstep(${f(AMBIENT_NIGHT_END)}, ${f(AMBIENT_DAY_START)}, cosSun));
}
mediump vec3 skyColor(mediump float cosSun) {
  mediump vec3 base = mix(${v3(SKY_NIGHT)}, ${v3(SKY_DAY)},
    smoothstep(${f(SKY_NIGHT_END)}, ${f(SKY_DAY_START)}, cosSun));
  mediump float k = cosSun / ${f(SUNSET_WIDTH)};
  return base + ${v3(SKY_SUNSET)} * (exp(-k * k) * ${f(SUNSET_STRENGTH)});
}
mediump float hazeAmount(mediump float mu) {
  return 1.0 - exp(-${f(HAZE_DENSITY)} / (max(mu, 0.0) + ${f(HAZE_BIAS)}));
}
mediump float atmosphereGlow(mediump float height) {
  mediump float x = clamp(height / ${f(ATMOSPHERE_HEIGHT)}, 0.0, 1.0);
  return pow(1.0 - x, ${f(ATMOSPHERE_FALLOFF)});
}
`;

/** GLSL float literal / vec3 helpers for the other shader modules. */
export const glslFloat = f;
export const glslVec3 = v3;
