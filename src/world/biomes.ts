/**
 * Biome classification and colors. Pure data and functions (no three.js, no DOM).
 *
 * Inputs (see docs/ARCHITECTURE.md, "Terrain and biomes"):
 * - `elevation`: normalized terrain elevation, sea level = 0, roughly [-1, 1].
 * - `latitude`: radians from the equator, [-pi/2, pi/2] (only |latitude| matters).
 * - `moisture`: [0, 1], 0 = arid.
 *
 * Temperature is derived from latitude and elevation ({@link temperatureFor}); classification is a
 * small Whittaker-style table over temperature and moisture, with elevation bands for water,
 * beaches and high mountains.
 */

import { clamp } from '../shared/math';

/** Biome ids. A `const` object rather than an enum (isolatedModules). */
export const Biome = {
  DeepOcean: 0,
  Ocean: 1,
  SeaIce: 2,
  Beach: 3,
  Desert: 4,
  Savanna: 5,
  Grassland: 6,
  Forest: 7,
  Rainforest: 8,
  Taiga: 9,
  Tundra: 10,
  Snow: 11,
  Mountain: 12,
} as const;

/** A biome id. */
export type Biome = (typeof Biome)[keyof typeof Biome];

/** Number of biomes (ids are 0..BIOME_COUNT-1). */
export const BIOME_COUNT = 13;

/** Display names indexed by biome id. */
export const BIOME_NAMES: readonly string[] = [
  'Deep ocean',
  'Ocean',
  'Sea ice',
  'Beach',
  'Desert',
  'Savanna',
  'Grassland',
  'Forest',
  'Rainforest',
  'Taiga',
  'Tundra',
  'Snow',
  'Mountain',
];

/** Base colors as sRGB 0xRRGGBB, indexed by biome id. Stylized, readable when zoomed out. */
export const BIOME_COLORS: readonly number[] = [
  0x163563, // DeepOcean
  0x2c64a3, // Ocean
  0xd8e6ef, // SeaIce
  0xdccb8e, // Beach
  0xd4b26c, // Desert
  0xa8a554, // Savanna
  0x78a94a, // Grassland
  0x3e7a36, // Forest
  0x2a6a32, // Rainforest
  0x4d6f55, // Taiga
  0x8e9a7d, // Tundra
  0xf1f4f6, // Snow
  0x7d7166, // Mountain
];

/** Elevation thresholds (normalized; sea level = 0). */
export const DEEP_OCEAN_ELEVATION = -0.35;
export const BEACH_ELEVATION = 0.05;
export const MOUNTAIN_ELEVATION = 0.62;

/** Temperature drop per unit of (positive) elevation. */
const LAPSE_RATE = 0.55;

/**
 * Temperature in [0, 1] (0 = polar/frozen, 1 = equatorial) from latitude (radians) and elevation:
 * `cos`-shaped falloff toward the poles, minus a lapse rate above sea level.
 */
export function temperatureFor(latitude: number, elevation: number): number {
  const base = Math.cos(clamp(latitude, -Math.PI / 2, Math.PI / 2));
  return clamp(base - LAPSE_RATE * Math.max(0, elevation), 0, 1);
}

/** Classifies a surface point. See the file header for the input ranges. */
export function classifyBiome(elevation: number, latitude: number, moisture: number): Biome {
  const t = temperatureFor(latitude, elevation);
  if (elevation < 0) {
    if (t < 0.1) return Biome.SeaIce;
    return elevation < DEEP_OCEAN_ELEVATION ? Biome.DeepOcean : Biome.Ocean;
  }
  if (elevation > MOUNTAIN_ELEVATION) return t < 0.35 ? Biome.Snow : Biome.Mountain;
  if (t < 0.15) return Biome.Snow;
  if (elevation < BEACH_ELEVATION && t > 0.3) return Biome.Beach;
  if (t < 0.3) return Biome.Tundra;
  if (t < 0.5) return moisture < 0.3 ? Biome.Grassland : Biome.Taiga;
  if (t < 0.8)
    return moisture < 0.25 ? Biome.Desert : moisture < 0.55 ? Biome.Grassland : Biome.Forest;
  return moisture < 0.3 ? Biome.Desert : moisture < 0.55 ? Biome.Savanna : Biome.Rainforest;
}

/** sRGB channel (0..1) to linear. */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Converts 0xRRGGBB (sRGB) to linear RGB floats, as expected by three.js vertex colors. */
export function hexToLinearRgb(hex: number): [number, number, number] {
  return [
    srgbToLinear(((hex >> 16) & 0xff) / 255),
    srgbToLinear(((hex >> 8) & 0xff) / 255),
    srgbToLinear((hex & 0xff) / 255),
  ];
}

/** {@link BIOME_COLORS} in linear RGB, flattened (3 floats per biome). */
export const BIOME_COLORS_LINEAR: Float32Array = new Float32Array(
  BIOME_COLORS.flatMap((c) => hexToLinearRgb(c)),
);
