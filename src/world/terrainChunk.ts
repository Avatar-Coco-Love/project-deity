/**
 * The terrain chunk build shared by the main-thread fallback and the chunk workers (M1-07), so a
 * chunk built in a worker is bit-identical to one built synchronously. Pure, no three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import type { ChunkId } from '../shared/chunk';
import { PLANET_RADIUS_M } from '../shared/scale';
import {
  buildChunkMesh,
  type ChunkMeshData,
  type ColorFn,
  type RibbonFn,
  type ShoreFn,
  type TemperatureFn,
  type VegetationFn,
  type WaterFn,
} from './faceMesh';
import { OCCLUSION_MIN_LOD, OCCLUSION_REACH_M, createOcclusion } from './occlusion';
import { createOverlayColorFn, type OverlaySpec } from './overlay';
import type { PlanetFieldArray } from './planet/planetData';
import type { PlanetGrid } from './planetGrid';
import {
  chunkVertexSpacing,
  createPlanetTerrain,
  isPlanetTerrain,
  type PlanetDetail,
  type PlanetTerrainOptions,
} from './planetTerrain';
import { nodeBounds } from './quadtree';
import { createTemperatureFn } from './seasonalTemperature';
import { createTerrain, type Terrain } from './terrain';
import type { TerrainEdit, TerrainEditField } from './terrainEdits';
import { createPlantScatter, type PlantScatter } from './vegetation/scatter';
import { snapPlantsToMesh } from './vegetation/snap';

/**
 * Planet fields the chunk vegetation reads (M3-04), sent to the chunk workers once with
 * `PLANET_DETAIL_FIELDS`.
 */
export const CHUNK_VEGETATION_FIELDS = ['vegetationCover', 'treeCover'] as const;

/**
 * Key in the chunk workers' `fields` of the encoded season rain (M3-05, `encodeSeasonRain`, 4
 * bytes per cell): the dry-season foliage of plants. Optional: without it dry-season plants
 * follow only the frost.
 */
export const CHUNK_SEASON_RAIN_FIELD = 'plantSeasonRain';

/** The two vegetation fields of `extras` if both are present and match the grid. */
function vegetationFields(
  extras: TerrainChunkExtras,
): { cover: Float32Array; tree: Float32Array } | null {
  const g = extras.grid;
  const cover = extras.fields?.vegetationCover;
  const tree = extras.fields?.treeCover;
  if (!g || !(cover instanceof Float32Array) || !(tree instanceof Float32Array)) return null;
  return cover.length === g.cellCount && tree.length === g.cellCount ? { cover, tree } : null;
}

/** The encoded season rain of `extras` (M3-05) if present and matching the grid. */
function seasonRainOf(
  extras: TerrainChunkExtras,
): { grid: PlanetGrid; encoded: Uint8Array } | null {
  const g = extras.grid;
  const rain = extras.fields?.[CHUNK_SEASON_RAIN_FIELD];
  if (!g || !(rain instanceof Uint8Array) || rain.length !== 4 * g.cellCount) return null;
  return { grid: g, encoded: rain };
}

/** Plain, structured-cloneable description of how terrain chunks are built for one planet. */
export interface TerrainChunkConfig {
  /** World seed (`createTerrain(seed)`). */
  readonly seed: number | string;
  /** Planet radius in world units; terrain heights scale with it. */
  readonly radius: number;
  /** Vertices per chunk side. */
  readonly resolution: number;
}

/**
 * Optional inputs beyond the seed: a map overlay and the planet data it reads (M2-04), and the
 * planet detail that refines heights and colours (M2-07). Resolved objects (a live `PlanetGrid`),
 * not wire data; see `resolveChunkShared` in `chunkWorkerProtocol`.
 */
export interface TerrainChunkExtras {
  /** Recolor by this overlay instead of biome colors (null/undefined = biome colors). */
  readonly overlay?: OverlaySpec | null;
  readonly grid?: PlanetGrid | null;
  readonly fields?: Readonly<Record<string, PlanetFieldArray | undefined>>;
  /** Planet detail (M2-07): when present, chunks use `createPlanetTerrain(terrain, detail)`. */
  readonly detail?: PlanetDetail | null;
  /**
   * Encoded sea-level seasonal temperatures on `grid` (M2-08, `encodeSeaLevelTemperatures`):
   * when present (with `grid`, and no overlay), chunks carry per-vertex seasonal temperatures.
   */
  readonly seasonTemperature?: Int8Array | null;
  /**
   * Options of the planet-aware terrain (M3-14); default: the fast, output-identical sampling.
   * Tests pass `{ fastSampling: false }` for the reference build.
   */
  readonly planetTerrain?: PlanetTerrainOptions;
  /**
   * Terrain edits (M4-04): read live, so setting its list changes what is built next. Default: none.
   */
  readonly terrainEdits?: TerrainEditField;
}

/** Reach (metres) of what a plant reads beside its place: its slope, within its lattice cells. */
const PLANT_REACH_M = 25;

/**
 * Whether a change of `edits` can change the mesh of chunk `id` (M4-04): its cap, widened by the
 * neighbour vertices its normals and curvature shading read and by the reach of the plants and, where
 * the chunk carries it, of the ambient occlusion (M3-32), touches one.
 */
export function chunkTouchesEdits(
  id: ChunkId,
  resolution: number,
  edits: readonly TerrainEdit[],
): boolean {
  if (edits.length === 0) return false;
  const { cx, cy, cz, angle } = nodeBounds(id);
  const reachM = id.lod >= OCCLUSION_MIN_LOD ? OCCLUSION_REACH_M : PLANT_REACH_M;
  const margin = 2 * chunkVertexSpacing(id.lod, resolution) + reachM / PLANET_RADIUS_M;
  return edits.some(({ center: c, radius }) => {
    const chord = Math.hypot(c.x - cx, c.y - cy, c.z - cz);
    return 2 * Math.asin(Math.min(1, chord / 2)) < angle + radius + margin;
  });
}

/**
 * Seasonal temperature (C) written for terrains without climate data (the M1-04 noise terrain
 * shown until the planet arrives): warm and constant, so no snow, sea ice or seasonal tint.
 */
export const NO_CLIMATE_TEMPERATURE = 40;

const noClimate: TemperatureFn = (_x, _y, _z, out, offset) => {
  out.fill(NO_CLIMATE_TEMPERATURE, offset, offset + 4);
};

/**
 * Curvature shading gain of planet-aware chunks (M3-10, `ChunkMeshOptions.curvatureShade`): valley
 * floors darken and crests lighten at each lod's own vertex spacing. Not used under overlays.
 */
const CHUNK_CURVATURE_SHADE = 1.5;

/** Skirt depth = this many grid cells of the chunk's own lod (world units), capped at 0.05 R. */
const SKIRT_CELLS = 8;
const SKIRT_MAX_FACTOR = 0.05;

/** Skirt depth (world units) for a chunk at `lod`. Deep enough to cover a few lods of mismatch. */
export function skirtDepthForLod(lod: number, resolution: number, radius: number): number {
  const cellAngle = Math.PI / 2 / 2 ** lod / (resolution - 1);
  return radius * Math.min(SKIRT_MAX_FACTOR, SKIRT_CELLS * cellAngle);
}

/**
 * Returns `id -> ChunkMeshData` for `config`: terrain heights (`radius * terrain.heightAt`),
 * biome vertex colors (or `extras.overlay` colors when its data is available), seasonal vertex
 * temperatures (M2-08; {@link NO_CLIMATE_TEMPERATURE} without climate data) and a lod-dependent
 * skirt. Pass `terrain` to reuse one already created for `config.seed` (the M1-04 noise terrain);
 * otherwise it is created here (once). With `extras.detail` the planet-aware terrain is used for
 * heights, colours and overlays; heights never depend on the overlay. Planet-aware chunks also
 * carry the M2-09 water attribute (lake and river surfaces, `PlanetTerrain.chunkSurface` at the
 * chunk's vertex spacing, so rivers too narrow for the lod stay painted); overlay chunks do not
 * (the shader draws no water under overlays).
 */
export function createTerrainChunkBuild(
  config: TerrainChunkConfig,
  baseTerrain: Terrain = createTerrain(config.seed),
  extras: TerrainChunkExtras = {},
): (id: ChunkId) => ChunkMeshData {
  const { radius, resolution } = config;
  const terrain = extras.detail
    ? createPlanetTerrain(baseTerrain, extras.detail, {
        ...extras.planetTerrain,
        ...(extras.terrainEdits ? { edits: extras.terrainEdits } : {}),
      })
    : baseTerrain;
  const heightFn = (x: number, y: number, z: number): number => radius * terrain.heightAt(x, y, z);
  const overlayColor = extras.overlay
    ? createOverlayColorFn(extras.overlay, {
        terrain,
        ...(extras.grid ? { grid: extras.grid } : {}),
        ...(extras.fields ? { fields: extras.fields } : {}),
      })
    : null;
  // Per-lod colour and water hooks (M2-09): a pure function of the direction within one lod.
  interface LodHooks {
    colorFn: ColorFn;
    waterFn?: WaterFn;
    ribbonFn?: RibbonFn;
    shoreFn?: ShoreFn;
    prepare?: (id: ChunkId) => void;
    curvatureShade?: number;
  }
  const perLod = new Map<number, LodHooks>();
  const hooksFor = (lod: number): LodHooks => {
    let h = perLod.get(lod);
    if (h) return h;
    if (isPlanetTerrain(terrain) && !extras.overlay) {
      const surface = terrain.chunkSurface(chunkVertexSpacing(lod, resolution));
      const waterAt = surface.waterAt;
      h = {
        colorFn: surface.colorAt,
        ribbonFn: surface.ribbonAt,
        shoreFn: surface.shoreAt,
        curvatureShade: CHUNK_CURVATURE_SHADE,
        prepare: (id) => {
          const b = nodeBounds(id);
          surface.prepareChunk(b.cx, b.cy, b.cz, b.angle);
        },
        waterFn:
          radius === 1
            ? waterAt
            : (x, y, z, out, offset) => {
                waterAt(x, y, z, out, offset);
                out[offset] = (out[offset] as number) * radius;
              },
      };
    } else {
      h = { colorFn: overlayColor ?? terrain.colorAt };
    }
    perLod.set(lod, h);
    return h;
  };
  // Seasonal visuals (M2-08) read these per vertex; the shader ignores them under an overlay.
  const temperatureFn: TemperatureFn =
    !extras.overlay && extras.grid && extras.seasonTemperature
      ? createTemperatureFn(extras.grid, extras.seasonTemperature, terrain)
      : noClimate;
  // Vegetation (M3-04): per-vertex cover at every lod, plant instances at the finest lods; only
  // on planet-aware chunks with the vegetation fields, and not under overlays.
  const veg = isPlanetTerrain(terrain) && !extras.overlay ? vegetationFields(extras) : null;
  let vegetationFn: VegetationFn | undefined;
  let scatter: PlantScatter | null = null;
  const seasonRain = seasonRainOf(extras);
  if (veg && extras.grid && isPlanetTerrain(terrain)) {
    const g = extras.grid;
    vegetationFn = (x, y, z, out, offset) => {
      if (!(terrain.elevationAt(x, y, z) > 0)) {
        out[offset] = 0;
        out[offset + 1] = 0;
        return;
      }
      out[offset] = g.sampleField(veg.cover, x, y, z);
      out[offset + 1] = g.sampleField(veg.tree, x, y, z);
    };
    scatter = createPlantScatter({
      seed: config.seed,
      radius,
      terrain,
      grid: g,
      vegetationCover: veg.cover,
      treeCover: veg.tree,
      temperatureFn: temperatureFn === noClimate ? null : temperatureFn,
    });
  }
  // Ambient occlusion (M3-32): the finer lods, planet-aware, not under overlays.
  const occlusionFn =
    isPlanetTerrain(terrain) && !extras.overlay
      ? createOcclusion((x, y, z) => terrain.heightAt(x, y, z))
      : undefined;
  return (id) => {
    const { colorFn, waterFn, ribbonFn, shoreFn, prepare, curvatureShade } = hooksFor(id.lod);
    prepare?.(id);
    const mesh = buildChunkMesh(id, {
      resolution,
      radius,
      skirtDepth: skirtDepthForLod(id.lod, resolution, radius),
      heightFn,
      colorFn,
      ...(waterFn ? { waterFn } : {}),
      ...(ribbonFn ? { ribbonFn } : {}),
      ...(shoreFn ? { shoreFn } : {}),
      ...(curvatureShade ? { curvatureShade } : {}),
      ...(vegetationFn ? { vegetationFn } : {}),
      ...(occlusionFn && id.lod >= OCCLUSION_MIN_LOD ? { occlusionFn } : {}),
      temperatureFn,
    });
    const plants = scatter?.chunk(id);
    // M3-05: plants sit on this chunk's drawn triangles and carry their climate and foliage.
    return plants
      ? {
          ...mesh,
          plants: snapPlantsToMesh(plants, mesh, {
            seasonRain,
            noClimateC: NO_CLIMATE_TEMPERATURE,
          }),
        }
      : mesh;
  };
}
