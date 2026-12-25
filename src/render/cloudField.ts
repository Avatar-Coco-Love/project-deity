/**
 * The clouds as a field on the cloud shell (M2-10), read by the cloud layer that draws them and by
 * the shadows they throw on the ground (M3-31), so the two always match: the weather texture, the
 * opening's thinning (M4-08), the drifting detail noise and the opacity. Pure TypeScript with the
 * GLSL beside it. See docs/ARCHITECTURE.md, "Weather" and "Light effects and the quality setting".
 */

import { glslFloat as f } from './atmosphere';

/** Cloud shell altitude (planet radii): above the highest terrain (`landRelief` 0.04). */
export const CLOUD_ALTITUDE = 0.045;
/** Spatial frequency of the cloud detail noise on the unit sphere. */
const CLOUD_DETAIL_FREQUENCY = 13;
/** Half-width of the soft cover threshold on the detail noise (wider = softer edges). */
const CLOUD_EDGE = 0.22;
/** Opacity of a fully covered pixel before the storm and rain bonus (at most 0.95 in all). */
const CLOUD_BASE_ALPHA = 0.8;
/** Cover below which there is no cloud at all. */
export const CLOUD_MIN_COVER = 0.03;
/** Weights of the two fine octaves of the detail noise; a shadow takes their mean. */
export const CLOUD_FINE_WEIGHTS = [0.14, 0.07] as const;
const CLOUD_FINE_MEAN = 0.5 * (CLOUD_FINE_WEIGHTS[0] + CLOUD_FINE_WEIGHTS[1]);

/** Share of the direct sunlight that the thickest cloud takes. */
export const CLOUD_SHADOW_STRENGTH = 0.8;
/** Sun elevations (sine) over which the shadows fade in: a low sun shines in under the clouds. */
export const CLOUD_SHADOW_SUN_START = 0.03;
export const CLOUD_SHADOW_SUN_FULL = 0.18;

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Covered fraction of a pixel with cloud cover `cover` and detail noise `d` in [0, 1]: a soft
 * threshold `1 - cover` on the noise, so roughly `cover` of the area is cloudy.
 */
export function cloudDensity(cover: number, d: number): number {
  const thr = 1 - Math.min(1, Math.max(0, cover));
  return smoothstep(thr - CLOUD_EDGE, thr + CLOUD_EDGE, d);
}

/** Opacity of solid cloud: thin cover is translucent; overcast, rain and storms are thick. */
export function cloudThickness(cover: number, rain: number, storm: number): number {
  const a = CLOUD_BASE_ALPHA * (0.45 + 0.55 * cover) + 0.3 * storm + 0.2 * rain;
  return Math.min(0.95, Math.max(0, a));
}

/**
 * Where the sunbeam to the ground point `p` comes through the shell of radius `shell`, as a unit
 * direction (`sun` unit, `p` inside the shell).
 */
export function shadowPoint(
  p: readonly [number, number, number],
  sun: readonly [number, number, number],
  shell: number,
): [number, number, number] {
  const b = p[0] * sun[0] + p[1] * sun[1] + p[2] * sun[2];
  const c = p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - shell * shell;
  const t = -b + Math.sqrt(Math.max(0, b * b - c));
  return [0, 1, 2].map((k) => ((p[k] as number) + (sun[k] as number) * t) / shell) as [
    number,
    number,
    number,
  ];
}

/** Share of the direct sunlight taken by cloud of `opacity` with the sun at `cosSun`. */
export function cloudShadow(opacity: number, cosSun: number): number {
  return (
    CLOUD_SHADOW_STRENGTH *
    opacity *
    smoothstep(CLOUD_SHADOW_SUN_START, CLOUD_SHADOW_SUN_FULL, cosSun)
  );
}

/**
 * The field itself: `cloudWeather(n)` = cover, rain, storm and snow share at the unit direction `n`
 * as drawn; `cloudCoarse(n, q)` = the two coarse octaves of the detail (4 noise samples), leaving
 * in `q` where the fine ones go on; `cloudContrast(d)`, `cloudDensity(cover, d)`,
 * `cloudThickness(cover, rain, storm)`.
 */
export const CLOUD_FIELD_GLSL = /* glsl */ `
uniform sampler2D uCloudA;
uniform sampler2D uCloudB;
uniform float uBlend;
uniform vec2 uKeep;
uniform float uDrift;
const mat3 CLOUD_TURN = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
highp float hash3(highp vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
mediump float vnoise(highp vec3 x) {
  highp vec3 i = floor(x);
  mediump vec3 u = fract(x);
  u = u * u * (3.0 - 2.0 * u);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z);
}
mediump vec4 cloudWeather(highp vec3 n) {
  highp vec2 uv = vec2(atan(n.x, n.z) * ${f(1 / (2 * Math.PI))} + 0.5,
    asin(clamp(n.y, -1.0, 1.0)) * ${f(1 / Math.PI)} + 0.5);
  mediump vec4 w = mix(textureLod(uCloudA, uv, 0.0), textureLod(uCloudB, uv, 0.0), uBlend);
  // The sky of the opening (M4-08): shares of the cloud, and of the rain and storms, left.
  w.rgb *= uKeep.xyy;
  return w;
}
mediump float cloudCoarse(highp vec3 n, out highp vec3 q) {
  // Value noise, each octave on a rotated lattice to hide the grid, the first domain-warped by 2
  // more samples, slowly drifting: the coarse cover reads as cloud fields with soft, wispy edges.
  q = n * ${f(CLOUD_DETAIL_FREQUENCY)} + vec3(uDrift, 0.0, -0.6 * uDrift);
  highp vec3 wq = CLOUD_TURN * q * 0.4;
  q.xz += (vec2(vnoise(wq + 1.7), vnoise(wq + 9.2)) - 0.5) * 1.6;
  mediump float d = vnoise(q) * 0.52;
  q = CLOUD_TURN * q * 2.03 + 7.1;
  d += vnoise(q) * 0.27;
  return d;
}
mediump float cloudContrast(mediump float d) {
  return clamp((d - 0.5) * 1.7 + 0.5, 0.0, 1.0);
}
mediump float cloudDensity(mediump float cover, mediump float d) {
  mediump float thr = 1.0 - clamp(cover, 0.0, 1.0);
  return smoothstep(thr - ${f(CLOUD_EDGE)}, thr + ${f(CLOUD_EDGE)}, d);
}
mediump float cloudThickness(mediump float cover, mediump float rain, mediump float storm) {
  return clamp(${f(CLOUD_BASE_ALPHA)} * (0.45 + 0.55 * cover) + 0.3 * storm + 0.2 * rain, 0.0, 0.95);
}
`;

/**
 * Shadows of the clouds, for vertex shaders (needs `FOG_GLSL`; declares `uSunDir`):
 * `cloudShade(p)` = the share of the direct sunlight the clouds take at the world position `p`.
 * Per vertex: the smallest detail taken is ~240 m wide, against 5-130 m between vertices. Costs 2
 * texture fetches, 1 fog lookup and 4 noise samples where there is cloud, nothing at night.
 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
uniform highp vec3 uSunDir;
${CLOUD_FIELD_GLSL}
highp vec3 shadowPoint(highp vec3 p, highp vec3 sun, highp float shell) {
  highp float b = dot(p, sun);
  highp float c = dot(p, p) - shell * shell;
  highp float t = -b + sqrt(max(0.0, b * b - c));
  return (p + sun * t) / shell;
}
mediump float cloudShadow(mediump float opacity, mediump float cosSun) {
  return ${f(CLOUD_SHADOW_STRENGTH)} * opacity *
    smoothstep(${f(CLOUD_SHADOW_SUN_START)}, ${f(CLOUD_SHADOW_SUN_FULL)}, cosSun);
}
float cloudShade(highp vec3 p) {
  highp float r = length(p);
  float cosSun = dot(p, uSunDir) / r;
  if (cosSun <= ${f(CLOUD_SHADOW_SUN_START)}) return 0.0;
  highp vec3 n = shadowPoint(p, uSunDir, uPlanetRadius * ${f(1 + CLOUD_ALTITUDE)});
  vec4 w = cloudWeather(n);
  if (w.r < ${f(CLOUD_MIN_COVER)}) return 0.0;
  highp vec3 q;
  float d = cloudContrast(cloudCoarse(n, q) + ${f(CLOUD_FINE_MEAN)});
  float cover = clamp(w.r, 0.0, 1.0);
  // Clouds over hidden ground are not drawn (M4-01) and throw no shadow.
  float opacity = cloudDensity(cover, d) * cloudThickness(cover, w.g, w.b) * fogLife(fogValue(n));
  return cloudShadow(opacity, cosSun);
}
`;
