/**
 * Stylized water (M1-09): the ocean is a perfect sphere at sea level (radius R), shaded
 * analytically per pixel instead of drawn as extra geometry. The terrain shader intersects each
 * view ray with that sphere and, for the part of the ray inside the water before it reaches the
 * terrain, absorbs the (lit) sea floor with depth, adds in-scattered water colour, sky reflection
 * (Fresnel) and a sun glint at the entry point; the sky pass shades the sea where no terrain was
 * drawn (the limb). Coastlines are where the terrain crosses the sphere, so they are smooth per
 * pixel and cannot z-fight; the surface terms fade in over the first {@link WATER_EDGE_M} of path.
 *
 * Pure TypeScript (no three.js) for the tested maths; {@link WATER_GLSL} mirrors it. `waterShade`
 * takes a surface normal and a path length, so lake and river surfaces (M2-09, flat at their own
 * level) can reuse it with a path from their depth. See docs/ARCHITECTURE.md, "Water and
 * atmosphere".
 */

import { PLANET_RADIUS_M } from '../shared/scale';
import { FLOW_RIVER } from '../world/waterFlow';
import { glslFloat as f, glslVec3 as v3, type Rgb } from './atmosphere';

/**
 * Absorption per metre of path (linear RGB): red goes first, so shallow water over sand is
 * turquoise; 1% of blue light is left after ~40 m, by when the floor is hidden.
 */
export const WATER_EXTINCTION: Rgb = [0.45, 0.17, 0.11];
/** Colour of light scattered inside the water (multiplied by the light at the surface). */
const WATER_BODY: Rgb = [0.012, 0.055, 0.13];
/** Fresnel reflectance at normal incidence (water ~0.02). */
export const WATER_F0 = 0.02;
/** Share of the sky colour that the surface reflects (stylized; < 1 keeps the sea dark-blue). */
const WATER_SKY_REFLECT = 0.75;
/** Sun glint exponent (Blinn-Phong) and strength: broad, so it reads from orbit. */
const WATER_SHININESS = 160;
const WATER_SPECULAR = 0.45;
/** Path length (metres) over which the surface terms fade in at the shoreline. */
export const WATER_EDGE_M = 0.6;

/**
 * Length of the part of the ray `origin + t * dir` (`dir` unit, `t` in `[0, tEnd]`) inside the
 * sphere of radius `radius` centred at the origin; 0 if it misses. `tEnd` is the distance to the
 * terrain fragment (Infinity for the sky). Same units as the inputs.
 */
export function waterPathLength(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tEnd: number,
  radius: number,
): number {
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const h = b * b - c;
  if (h <= 0) return 0;
  const s = Math.sqrt(h);
  const t0 = Math.max(-b - s, 0);
  const t1 = Math.min(-b + s, tEnd);
  return Math.max(0, t1 - t0);
}

/** Fraction of light (per channel) left after `pathM` metres of water. */
export function waterTransmittance(pathM: number): [number, number, number] {
  const p = Math.max(0, pathM);
  return [
    Math.exp(-WATER_EXTINCTION[0] * p),
    Math.exp(-WATER_EXTINCTION[1] * p),
    Math.exp(-WATER_EXTINCTION[2] * p),
  ];
}

/** Schlick Fresnel reflectance for the cosine between the surface normal and the view ray. */
export function waterFresnel(cosView: number): number {
  const c = Math.min(1, Math.max(0, cosView));
  return WATER_F0 + (1 - WATER_F0) * (1 - c) ** 5;
}

/** Shoreline fade of the surface terms (0 at the waterline, 1 from {@link WATER_EDGE_M}). */
export function waterEdge(pathM: number): number {
  const t = Math.min(1, Math.max(0, pathM / WATER_EDGE_M));
  return t * t * (3 - 2 * t);
}

/**
 * GLSL mirror (needs `ATMOSPHERE_GLSL` first): `waterShade(floorLit, pathM, n, V, sun, ambient,
 * sky)` = the colour seen through `pathM` metres of water over a lit floor colour, with surface
 * normal `n`, unit vector `V` toward the viewer and the light at the surface (`sunlightColor`,
 * `ambientColor`, `skyColor` of its sun elevation, computed once by the caller); `oceanPath(ro, rd, tEnd, radius)` = the ray's path inside the sea
 * sphere before `tEnd`, and `oceanEntry` its entry distance (highp: ray-sphere maths).
 */
/** GLSL mirror of world/waterFlow.ts: `riverShare(flow)`, `lakeShare(flow)`. */
export const WATER_FLOW_GLSL = /* glsl */ `
mediump float riverShare(mediump float flow) {
  return max(0.0, 1.0 - abs(flow - ${f(FLOW_RIVER)}));
}
mediump float lakeShare(mediump float flow) {
  return clamp(${f(FLOW_RIVER)} - flow, 0.0, 1.0);
}
`;

export const WATER_GLSL = /* glsl */ `
const float PLANET_RADIUS_M = ${f(PLANET_RADIUS_M)};
float oceanEntry;
float oceanPath(highp vec3 ro, highp vec3 rd, highp float tEnd, highp float radius) {
  highp float b = dot(ro, rd);
  highp float c = dot(ro, ro) - radius * radius;
  highp float h = b * b - c;
  oceanEntry = 0.0;
  if (h <= 0.0) return 0.0;
  highp float s = sqrt(h);
  oceanEntry = max(-b - s, 0.0);
  return max(0.0, min(-b + s, tEnd) - oceanEntry);
}
// glint: exponent and strength of the sun's reflection.
mediump vec3 waterShadeGlint(mediump vec3 floorLit, highp float pathM, mediump vec3 n, mediump vec3 V,
    mediump vec3 sun, mediump vec3 ambient, mediump vec3 sky, mediump vec2 glint) {
  mediump vec3 T = exp(-${v3(WATER_EXTINCTION)} * min(pathM, 1000.0));
  mediump vec3 light = sun * max(dot(n, uSunDir), 0.0) + ambient;
  mediump vec3 col = floorLit * T + ${v3(WATER_BODY)} * light * (1.0 - T);
  mediump float edge = smoothstep(0.0, ${f(WATER_EDGE_M)}, pathM);
  mediump float cosV = clamp(dot(n, V), 0.0, 1.0);
  mediump float m = 1.0 - cosV;
  mediump float m2 = m * m;
  mediump float F = ${f(WATER_F0)} + ${f(1 - WATER_F0)} * (m2 * m2 * m);
  col = mix(col, sky * ${f(WATER_SKY_REFLECT)}, F * edge);
  mediump vec3 H = normalize(uSunDir + V);
  mediump float spec = pow(max(dot(n, H), 0.0), glint.x);
  return col + sun * (spec * glint.y * edge);
}
const mediump vec2 WATER_GLINT = vec2(${f(WATER_SHININESS)}, ${f(WATER_SPECULAR)});
mediump vec3 waterShade(mediump vec3 floorLit, highp float pathM, mediump vec3 n, mediump vec3 V,
    mediump vec3 sun, mediump vec3 ambient, mediump vec3 sky) {
  return waterShadeGlint(floorLit, pathM, n, V, sun, ambient, sky, WATER_GLINT);
}
`;
