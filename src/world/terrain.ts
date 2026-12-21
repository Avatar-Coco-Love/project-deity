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
 * 3. Mountains: ridged multifractal, masked to land away from the coast, added on top. Its creases
 *    are band-limited against the finest drawn vertex spacing (M3-13, {@link RIDGE_CREASE_WIDTH}).
 * 4. Detail: small high-frequency fbm for texture.
 *
 * Rendering offset ({@link Terrain.heightAt}): land is displaced by `elevation * landRelief`
 * world units, the sea floor by `elevation * oceanRelief` (below sea level; M1-09: the renderer
 * draws the water surface at sea level over it), except under sea ice, which is a flat shelf just
 * above sea level ({@link oceanFloorHeight}).
 *
 * See docs/ARCHITECTURE.md, "Terrain and biomes".
 */

import { latLonToVec3 } from '../shared/cubeSphere';
import { clamp, smoothstep } from '../shared/math';
import { createRng } from '../shared/rng';
import {
  DEFAULT_LAND_RELIEF,
  DEFAULT_OCEAN_RELIEF,
  metresToElevation,
  metresToRenderUnits,
} from '../shared/scale';
import {
  BIOME_COLORS_LINEAR,
  Biome,
  MOUNTAIN_ELEVATION,
  classifyBiome,
  temperatureFor,
} from './biomes';
import { DEFAULT_CHUNK_RESOLUTION } from './faceMesh';
import { createBandLimitedRidged, createFbm, createSimplex3, createSimplex3Grad } from './noise';
import { DRAWN_MAX_LOD } from './quadtree';

/**
 * Mean angle (radians, = unit-sphere distance) between neighbouring vertices of the finest drawn
 * chunks: a face spans pi/2, split into 2^DRAWN_MAX_LOD chunks of (resolution - 1) cells
 * (~7.7e-4, ~0.044 degrees, ~4.9 km; the spherified-cube spacing ranges ~0.69e-3 at face centres
 * to ~0.98e-3 at face edges).
 */
export const FINEST_VERTEX_SPACING =
  Math.PI / 2 / (2 ** DRAWN_MAX_LOD * (DEFAULT_CHUNK_RESOLUTION - 1));

/**
 * Median stretch of the M1-04 domain warp (warped-point distance per unit-sphere distance;
 * measured: p10 ~0.66, p50 ~1.28, p90 ~1.93). The ridges are evaluated at the warped point.
 */
const WARP_STRETCH = 1.28;

/**
 * Crease rounding of the ridged mountains, in finest vertex spacings on the sphere (M3-13): the
 * `w` of `sqrt(n^2 + w^2) - w` corresponds to this distance from the crest.
 */
export const RIDGE_CREASE_SPACINGS = 2;

/**
 * `creaseWidth` of the mountains' `createBandLimitedRidged` (warped-point units): every octave's
 * crease is rounded over ~`RIDGE_CREASE_SPACINGS` finest vertex spacings either side, so it
 * cannot alias into zigzags at lod 6, while coarser lods (>= 4x the spacing) still see a sharp
 * crest.
 */
export const RIDGE_CREASE_WIDTH = RIDGE_CREASE_SPACINGS * FINEST_VERTEX_SPACING * WARP_STRETCH;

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
  /**
   * World units of radial displacement at elevation -1 (the sea floor; M1-09). Default
   * `DEFAULT_OCEAN_RELIEF` (= the land relief, so the inspector's metres match the drawn depth).
   */
  readonly oceanRelief: number;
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
  oceanRelief: DEFAULT_OCEAN_RELIEF,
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
   * Radial render offset of the ground in world units for planet radius 1 (a `HeightFn`):
   * `elevation * landRelief` on land, the sea floor below sea level ({@link oceanFloorHeight}:
   * `elevation * oceanRelief`, flattened to a shelf under sea ice). In `[-oceanRelief,
   * landRelief]`. The water surface (radius 1) is drawn by the renderer.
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
  /** {@link heightAt} by latitude/longitude in radians (render height; world queries use `World.elevationM`). */
  getHeightAt(lat: number, lon: number): number;
}

/** Linear-RGB ocean gradient endpoints (shallow -> deep). */
const SHALLOW = BIOME_COLORS_LINEAR.slice(Biome.Ocean * 3, Biome.Ocean * 3 + 3);
const DEEP = BIOME_COLORS_LINEAR.slice(Biome.DeepOcean * 3, Biome.DeepOcean * 3 + 3);
const SAND = BIOME_COLORS_LINEAR.slice(Biome.Beach * 3, Biome.Beach * 3 + 3);

/** Sea-ice shelf height above sea level (render units for radius 1): 1 m of freeboard. */
export const SEA_ICE_FREEBOARD = metresToRenderUnits(1);
/** Sea-floor depth (metres) down to which the floor is bare sand (seen through shallow water). */
export const SEABED_SAND_M = 4;
/** Sea-floor depth (metres) where the floor has faded from sand to the ocean-floor gradient. */
export const SEABED_SILT_M = 20;
const SAND_ELEVATION = metresToElevation(SEABED_SAND_M);
const SILT_ELEVATION = metresToElevation(SEABED_SILT_M);

/**
 * Render height of the sea floor (M1-09) at normalized elevation `e` <= 0: `e * oceanRelief`,
 * blended by the sea-ice weight `ice` in [0, 1] to a flat shelf {@link SEA_ICE_FREEBOARD} above
 * sea level (ice floats on the water surface, so it must not be drawn under it).
 */
export function oceanFloorHeight(e: number, oceanRelief: number, ice: number): number {
  const floor = e * oceanRelief;
  return ice > 0 ? floor + (SEA_ICE_FREEBOARD - floor) * ice : floor;
}

/**
 * Sea-floor colour (linear RGB) at normalized elevation `e` <= 0, written to `out[offset..+2]`:
 * sand down to {@link SEABED_SAND_M}, fading by {@link SEABED_SILT_M} to the M1-04 shallow-to-deep
 * ocean gradient (what overlays show where they have no data; under the drawn water only the
 * shallow sand is visible).
 */
export function seabedColor(e: number, out: Float32Array, offset: number): void {
  const d = -e;
  const t = smoothstep(0, 0.7, d);
  const s = smoothstep(SAND_ELEVATION, SILT_ELEVATION, d);
  for (let c = 0; c < 3; c++) {
    const ocean = (SHALLOW[c] as number) + ((DEEP[c] as number) - (SHALLOW[c] as number)) * t;
    out[offset + c] = (SAND[c] as number) + (ocean - (SAND[c] as number)) * s;
  }
}

/** Sea-ice weight of the M1-04 terrain from its temperature (SeaIce below 0.1, fading out by 0.12). */
const ICE_TEMPERATURE_FULL = 0.1;
const ICE_TEMPERATURE_NONE = 0.12;
const ROCK = BIOME_COLORS_LINEAR.slice(Biome.Mountain * 3, Biome.Mountain * 3 + 3);
/** Elevation where land colors start fading toward rock (full rock at `MOUNTAIN_ELEVATION`). */
const ROCK_START = 0.35;

/** The M1-04 noise components at one point (see {@link createTerrainNoise}). */
export interface TerrainNoiseSample {
  /** Continent fbm at the domain-warped point, minus `seaLevel` (> 0 = M1-04 land). */
  continent: number;
  /** Ridged multifractal at the warped point, in [0, 1]. */
  ridge: number;
  /** Small high-frequency detail fbm at the point itself, in [-1, 1]. */
  detail: number;
}

/** The seeded M1-04 noise fields, sampled per point. */
export interface TerrainNoise {
  readonly params: TerrainParams;
  /**
   * Writes the noise components at unit direction (x, y, z) into `out` and returns it. `ridges`:
   * evaluate the ridged noise (else `ridge` = 0); default: where `continent > 0` (M1-04 masks
   * it to land). `warped`: if given, receives the domain-warped point (xyz at `warpedOffset`), so
   * the ridges can be evaluated later with {@link TerrainNoise.ridgeAt} without redoing the warp.
   */
  sample(
    x: number,
    y: number,
    z: number,
    out: TerrainNoiseSample,
    ridges?: boolean,
    warped?: Float64Array,
    warpedOffset?: number,
  ): TerrainNoiseSample;
  /** The ridged noise at an already-warped point (bit-identical to `sample`'s `ridge`). */
  ridgeAt(px: number, py: number, pz: number): number;
}

/**
 * The M1-04 noise fields of a world seed (warp, continents, ridged mountains, detail), each
 * seeded from `createRng(seed).fork('terrain').fork(label)`. {@link createTerrain} combines them
 * with {@link noiseElevation}; the M3-01 planet elevation reuses them as detail on top of the
 * tectonic relief.
 */
export function createTerrainNoise(
  seed: number | string,
  overrides: Partial<TerrainParams> = {},
): TerrainNoise {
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
  const mountains = createBandLimitedRidged(
    createSimplex3Grad(root.fork('mountains').seed),
    { octaves: params.mountainOctaves, frequency: params.mountainFrequency, gain: 0.5 },
    RIDGE_CREASE_WIDTH,
  );
  const detail = createFbm(noiseFor('detail'), {
    octaves: params.detailOctaves,
    frequency: params.detailFrequency,
  });
  return {
    params,
    sample(x, y, z, out, ridges, warped, warpedOffset = 0) {
      const ws = params.warpStrength;
      const px = x + ws * warp(x + 31.7, y, z);
      const py = y + ws * warp(x, y + 47.3, z);
      const pz = z + ws * warp(x, y, z + 59.1);
      if (warped) {
        warped[warpedOffset] = px;
        warped[warpedOffset + 1] = py;
        warped[warpedOffset + 2] = pz;
      }
      const c = continents(px, py, pz) - params.seaLevel;
      out.continent = c;
      // Ridges only matter on M1-04 land (masked below); skip them on the sea for speed.
      out.ridge = (ridges ?? c > 0) ? mountains(px, py, pz) : 0;
      out.detail = detail(x, y, z);
      return out;
    },
    ridgeAt: mountains,
  };
}

/**
 * The M1-04 elevation from its noise components: continents (land slope `landSlope`, ocean
 * `oceanSlope`), ridged mountains masked to land inland of the coast, detail; clamped to [-1, 1].
 */
export function noiseElevation(s: TerrainNoiseSample, params: TerrainParams): number {
  const c = s.continent;
  let e = c > 0 ? c * params.landSlope : c * params.oceanSlope;
  if (c > 0) {
    const mask = smoothstep(0, params.mountainInland, c);
    if (mask > 0) e += mask * params.mountainStrength * s.ridge;
  }
  e += params.detailStrength * s.detail;
  return clamp(e, -1, 1);
}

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
  const noise = createTerrainNoise(seed, params);
  const noiseSample: TerrainNoiseSample = { continent: 0, ridge: 0, detail: 0 };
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
    return noiseElevation(noise.sample(x, y, z, noiseSample), params);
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
    if (e > 0) return e * params.landRelief;
    const t = temperatureFor(climateLatitude(x, y, z), e);
    const ice = 1 - smoothstep(ICE_TEMPERATURE_FULL, ICE_TEMPERATURE_NONE, t);
    return oceanFloorHeight(e, params.oceanRelief, ice);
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
      // The sea floor (M1-09: the renderer draws the water over it).
      seabedColor(s.elevation, out, offset);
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
