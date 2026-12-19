/**
 * Procedural base terrain for the planet: elevation, moisture, temperature, biome and color as
 * pure functions of a unit direction from the planet center. No three.js, no DOM, no Math.random:
 * every field is seeded from the world seed, so the same seed always gives the same planet.
 *
 * Elevation model (normalized, sea level = 0, clamped to [-1, 1]):
 * 1. Domain warp: the sample point is displaced by a low-frequency fbm vector field, which bends
 *    coastlines and breaks up the blobby look of plain fbm.
 * 2. Continents: low-frequency fbm at the warped point, minus `seaLevel` (higher = less land).
 *    Land rises gently (`landSlope`), ocean floors fall faster (`oceanSlope`).
 * 3. Mountains: ridged multifractal, masked to land away from the coast, added on top.
 * 4. Detail: small high-frequency fbm for texture.
 *
 * Rendering offset ({@link Terrain.heightAt}): land is displaced by `elevation * landRelief`
 * world units; the ocean is drawn as a flat surface at sea level (offset 0) and colored by depth.
 * A separate water surface with visible bathymetry is M1-09.
 *
 * See docs/ARCHITECTURE.md, "Terrain and biomes".
 */

import { latLonToVec3 } from '../shared/cubeSphere';
import { clamp, smoothstep } from '../shared/math';
import { createRng } from '../shared/rng';
import { DEFAULT_LAND_RELIEF } from '../shared/scale';
import {
  BIOME_COLORS_LINEAR,
  Biome,
  MOUNTAIN_ELEVATION,
  classifyBiome,
  temperatureFor,
} from './biomes';
import { createFbm, createRidged, createSimplex3 } from './noise';

/** Tunable terrain parameters. All frequencies are per unit of planet radius. */
export interface TerrainParams {
  /** Continent fbm base frequency (lower = bigger continents). */
  readonly continentFrequency: number;
  readonly continentOctaves: number;
  /** Threshold on the continent field; raising it shrinks land. */
  readonly seaLevel: number;
  /** Elevation gained per unit of continent value above sea level. */
  readonly landSlope: number;
  /** Depth gained per unit of continent value below sea level. */
  readonly oceanSlope: number;
  readonly warpFrequency: number;
  readonly warpOctaves: number;
  /** Domain-warp displacement (unit-sphere units). */
  readonly warpStrength: number;
  readonly mountainFrequency: number;
  readonly mountainOctaves: number;
  /** Peak mountain contribution to normalized elevation. */
  readonly mountainStrength: number;
  /** Continent value above sea level where mountains reach full strength (coast -> interior). */
  readonly mountainInland: number;
  readonly detailFrequency: number;
  readonly detailOctaves: number;
  readonly detailStrength: number;
  readonly moistureFrequency: number;
  readonly moistureOctaves: number;
  /** Latitude jitter (radians) applied before temperature, so climate bands are not perfect rings. */
  readonly climateJitter: number;
  /**
   * World units of radial displacement at elevation 1 (planet radius = 1). Default
   * `DEFAULT_LAND_RELIEF` from `shared/scale.ts` (convert to metres there).
   */
  readonly landRelief: number;
}

/** Default parameters (tuned for ~30-45% land and stylized relief). */
export const DEFAULT_TERRAIN_PARAMS: TerrainParams = {
  continentFrequency: 1.1,
  continentOctaves: 5,
  seaLevel: 0.05,
  landSlope: 1.0,
  oceanSlope: 2.2,
  warpFrequency: 1.2,
  warpOctaves: 2,
  warpStrength: 0.3,
  mountainFrequency: 2.4,
  mountainOctaves: 5,
  mountainStrength: 0.65,
  mountainInland: 0.2,
  detailFrequency: 9,
  detailOctaves: 3,
  detailStrength: 0.06,
  moistureFrequency: 1.4,
  moistureOctaves: 4,
  climateJitter: 0.14,
  landRelief: DEFAULT_LAND_RELIEF,
};

/** Everything known about one surface point. */
export interface TerrainSample {
  /** Normalized elevation, sea level = 0, in [-1, 1]. */
  elevation: number;
  /** [0, 1], 0 = arid. */
  moisture: number;
  /** [0, 1], 0 = frozen. */
  temperature: number;
  biome: Biome;
}

/** Seeded terrain fields. All `(x, y, z)` arguments are a unit direction from the planet center. */
export interface Terrain {
  readonly params: TerrainParams;
  /** Normalized elevation in [-1, 1], sea level = 0. */
  elevationAt(x: number, y: number, z: number): number;
  /**
   * Radial render offset in world units for planet radius 1 (a `HeightFn`): `elevation *
   * landRelief` on land, 0 on the ocean (flat water surface).
   */
  heightAt(x: number, y: number, z: number): number;
  /** Moisture in [0, 1]. */
  moistureAt(x: number, y: number, z: number): number;
  /** Temperature in [0, 1] (latitude with jitter, minus a lapse rate). */
  temperatureAt(x: number, y: number, z: number): number;
  biomeAt(x: number, y: number, z: number): Biome;
  /** Full sample; writes into `out` (allocation-free when reused) and returns it. */
  sample(x: number, y: number, z: number, out?: TerrainSample): TerrainSample;
  /** Writes the linear-RGB vertex color (3 floats) at `out[offset..offset+2]` (a `ColorFn`). */
  colorAt(x: number, y: number, z: number, out: Float32Array, offset: number): void;
  /** {@link heightAt} by latitude/longitude in radians (the `World.getHeightAt(lat, lon)` base). */
  getHeightAt(lat: number, lon: number): number;
}

/** Linear-RGB ocean gradient endpoints (shallow -> deep). */
const SHALLOW = BIOME_COLORS_LINEAR.slice(Biome.Ocean * 3, Biome.Ocean * 3 + 3);
const DEEP = BIOME_COLORS_LINEAR.slice(Biome.DeepOcean * 3, Biome.DeepOcean * 3 + 3);
const ROCK = BIOME_COLORS_LINEAR.slice(Biome.Mountain * 3, Biome.Mountain * 3 + 3);
/** Elevation where land colors start fading toward rock (full rock at `MOUNTAIN_ELEVATION`). */
const ROCK_START = 0.35;

/**
 * Creates the terrain for a world seed. Each noise field gets its own RNG fork (by label), so
 * tweaking one field never changes the others.
 */
export function createTerrain(
  seed: number | string,
  overrides: Partial<TerrainParams> = {},
): Terrain {
  const params: TerrainParams = { ...DEFAULT_TERRAIN_PARAMS, ...overrides };
  const root = createRng(seed).fork('terrain');
  const noiseFor = (label: string): ReturnType<typeof createSimplex3> =>
    createSimplex3(root.fork(label).seed);

  const warp = createFbm(noiseFor('warp'), {
    octaves: params.warpOctaves,
    frequency: params.warpFrequency,
  });
  const continents = createFbm(noiseFor('continents'), {
    octaves: params.continentOctaves,
    frequency: params.continentFrequency,
  });
  const mountains = createRidged(noiseFor('mountains'), {
    octaves: params.mountainOctaves,
    frequency: params.mountainFrequency,
    gain: 0.5,
  });
  const detail = createFbm(noiseFor('detail'), {
    octaves: params.detailOctaves,
    frequency: params.detailFrequency,
  });
  const moistureNoise = createFbm(noiseFor('moisture'), {
    octaves: params.moistureOctaves,
    frequency: params.moistureFrequency,
  });
  const climateNoise = noiseFor('climate');

  // One-entry cache: mesh building asks for the elevation, then the color, of the same vertex.
  let cacheX = NaN;
  let cacheY = NaN;
  let cacheZ = NaN;
  let cacheE = 0;

  function computeElevation(x: number, y: number, z: number): number {
    const ws = params.warpStrength;
    const px = x + ws * warp(x + 31.7, y, z);
    const py = y + ws * warp(x, y + 47.3, z);
    const pz = z + ws * warp(x, y, z + 59.1);
    const c = continents(px, py, pz) - params.seaLevel;
    let e = c > 0 ? c * params.landSlope : c * params.oceanSlope;
    if (c > 0) {
      const mask = smoothstep(0, params.mountainInland, c);
      if (mask > 0) e += mask * params.mountainStrength * mountains(px, py, pz);
    }
    e += params.detailStrength * detail(x, y, z);
    return clamp(e, -1, 1);
  }

  function elevationAt(x: number, y: number, z: number): number {
    if (x === cacheX && y === cacheY && z === cacheZ) return cacheE;
    const e = computeElevation(x, y, z);
    cacheX = x;
    cacheY = y;
    cacheZ = z;
    cacheE = e;
    return e;
  }

  function heightAt(x: number, y: number, z: number): number {
    const e = elevationAt(x, y, z);
    return e > 0 ? e * params.landRelief : 0;
  }

  function moistureFrom(x: number, y: number, z: number, elevation: number): number {
    const m = 0.5 + 0.8 * moistureNoise(x, y, z);
    // Coasts are a little wetter than interiors.
    const coastal = 0.15 * (1 - smoothstep(0, 0.25, elevation));
    return clamp(m + coastal, 0, 1);
  }

  /** Latitude (radians) with low-frequency jitter, so climate bands are not perfect rings. */
  function climateLatitude(x: number, y: number, z: number): number {
    return Math.asin(clamp(y, -1, 1)) + params.climateJitter * climateNoise(2 * x, 2 * y, 2 * z);
  }

  function sample(x: number, y: number, z: number, out?: TerrainSample): TerrainSample {
    const elevation = elevationAt(x, y, z);
    const moisture = moistureFrom(x, y, z, elevation);
    const lat = climateLatitude(x, y, z);
    const temperature = temperatureFor(lat, elevation);
    const biome = classifyBiome(elevation, lat, moisture);
    if (out) {
      out.elevation = elevation;
      out.moisture = moisture;
      out.temperature = temperature;
      out.biome = biome;
      return out;
    }
    return { elevation, moisture, temperature, biome };
  }

  const scratch: TerrainSample = { elevation: 0, moisture: 0, temperature: 0, biome: Biome.Ocean };

  function colorAt(x: number, y: number, z: number, out: Float32Array, offset: number): void {
    const s = sample(x, y, z, scratch);
    if (s.biome === Biome.Ocean || s.biome === Biome.DeepOcean) {
      // Continuous shallow -> deep gradient instead of a hard two-tone step.
      const t = smoothstep(0, 0.7, -s.elevation);
      out[offset] = (SHALLOW[0] as number) + ((DEEP[0] as number) - (SHALLOW[0] as number)) * t;
      out[offset + 1] = (SHALLOW[1] as number) + ((DEEP[1] as number) - (SHALLOW[1] as number)) * t;
      out[offset + 2] = (SHALLOW[2] as number) + ((DEEP[2] as number) - (SHALLOW[2] as number)) * t;
      return;
    }
    const b = s.biome * 3;
    // Fade vegetation into bare rock with altitude, so mountain flanks blend instead of stepping.
    const rock =
      s.biome === Biome.Snow || s.biome === Biome.SeaIce
        ? 0
        : smoothstep(ROCK_START, MOUNTAIN_ELEVATION, s.elevation);
    for (let c = 0; c < 3; c++) {
      const base = BIOME_COLORS_LINEAR[b + c] as number;
      out[offset + c] = base + ((ROCK[c] as number) - base) * rock;
    }
  }

  return {
    params,
    elevationAt,
    heightAt,
    moistureAt: (x, y, z) => moistureFrom(x, y, z, elevationAt(x, y, z)),
    temperatureAt: (x, y, z) => temperatureFor(climateLatitude(x, y, z), elevationAt(x, y, z)),
    biomeAt: (x, y, z) => sample(x, y, z, scratch).biome,
    sample,
    colorAt,
    getHeightAt(lat: number, lon: number): number {
      const d = latLonToVec3(lat, lon);
      return heightAt(d.x, d.y, d.z);
    },
  };
}
