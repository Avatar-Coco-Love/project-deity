/**
 * Sunlight on and through things (M3-31, quality `high`): the shine of snow, ice and wet sand, each
 * from one roughness value, and leaves that glow with the sun behind them. Pure TypeScript for the
 * tested maths with its GLSL mirror. See docs/ARCHITECTURE.md, "Light effects and the quality
 * setting".
 */

import { glslFloat as f, glslVec3 as v3, type Rgb } from './atmosphere';

/** Roughness, 0 = mirror, 1 = matt. */
export const SNOW_ROUGHNESS = 0.6;
export const ICE_ROUGHNESS = 0.36;
export const WET_SAND_ROUGHNESS = 0.45;
/** Reflectance looking straight on (water, ice, wet stone: 2-4%). */
const SHINE_F0 = 0.04;

/** Sand is wet up to this height (m) above the water, dry from the second one on. */
export const WET_SAND_M: readonly [number, number] = [0.15, 0.9];
/** Height (m) across a pixel over which the wet band is too narrow to draw. */
const WET_SAND_PIXEL_M: readonly [number, number] = [0.3, 0.9];
/** How much darker wet sand is. */
export const WET_SAND_DARKER = 0.25;

/** Light through a leaf (x its colour and the sunlight): the leaf's green filters it warmer. */
const LEAF_LIGHT: Rgb = [0.95, 1, 0.35];
/** Share seen from every side, and what the eye gets on top when it looks toward the sun. */
const LEAF_SPREAD = 0.2;
const LEAF_FORWARD = 0.9;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Blinn-Phong exponent and peak of a surface of `roughness`: the rougher, the broader and dimmer. */
export function shineOf(roughness: number): { exponent: number; peak: number } {
  const exponent = 2 / roughness ** 4 - 2;
  return { exponent, peak: (SHINE_F0 * (exponent + 8)) / 8 };
}

/** Shine for the cosines of the normal with the half vector and with the sun. */
export function shine(cosHalf: number, cosSunOnFace: number, roughness: number): number {
  const { exponent, peak } = shineOf(roughness);
  return peak * Math.max(0, cosHalf) ** exponent * clamp01(4 * cosSunOnFace);
}

/** How wet sand is `heightM` above the water, on a pixel spanning `pixelHeightM` of height. */
export function wetSand(heightM: number, pixelHeightM: number): number {
  return (
    (1 - smoothstep(WET_SAND_M[0], WET_SAND_M[1], heightM)) *
    (1 - smoothstep(WET_SAND_PIXEL_M[0], WET_SAND_PIXEL_M[1], pixelHeightM))
  );
}

/**
 * Light coming through a leaf: `cosFace` = cosine of the seen side's normal with the sun (< 0: the
 * sun is on the other side), `cosAhead` = cosine between the line of sight and the sun.
 */
export function leafLight(cosFace: number, cosAhead: number): number {
  const ahead = Math.max(0, cosAhead) ** 2;
  return Math.max(0, -cosFace) * (LEAF_SPREAD + LEAF_FORWARD * ahead * ahead);
}

const glslShine = (name: string, roughness: number): string => {
  const { exponent, peak } = shineOf(roughness);
  return `const mediump vec2 ${name} = vec2(${f(exponent)}, ${f(peak)});`;
};

/** GLSL mirror: `shine(cosHalf, cosSunOnFace, SNOW_SHINE | ICE_SHINE | WET_SHINE)`, `wetSand`. */
export const SHINE_GLSL = /* glsl */ `
${glslShine('SNOW_SHINE', SNOW_ROUGHNESS)}
${glslShine('ICE_SHINE', ICE_ROUGHNESS)}
${glslShine('WET_SHINE', WET_SAND_ROUGHNESS)}
mediump float shine(mediump float cosHalf, mediump float cosSunOnFace, mediump vec2 surface) {
  return surface.y * pow(max(cosHalf, 0.0), surface.x) * clamp(4.0 * cosSunOnFace, 0.0, 1.0);
}
mediump float wetSand(highp float heightM, highp float pixelHeightM) {
  return (1.0 - smoothstep(${f(WET_SAND_M[0])}, ${f(WET_SAND_M[1])}, heightM)) *
    (1.0 - smoothstep(${f(WET_SAND_PIXEL_M[0])}, ${f(WET_SAND_PIXEL_M[1])}, pixelHeightM));
}
`;

/** GLSL mirror: `leafLight(cosFace, cosAhead)`, `LEAF_LIGHT`. */
export const LEAF_GLSL = /* glsl */ `
const mediump vec3 LEAF_LIGHT = ${v3(LEAF_LIGHT)};
mediump float leafLight(mediump float cosFace, mediump float cosAhead) {
  mediump float ahead = max(cosAhead, 0.0) * max(cosAhead, 0.0);
  return max(-cosFace, 0.0) * (${f(LEAF_SPREAD)} + ${f(LEAF_FORWARD)} * ahead * ahead);
}
`;
