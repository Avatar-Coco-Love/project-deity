/**
 * The terrain chunk build shared by the main-thread fallback and the chunk workers (M1-07), so a
 * chunk built in a worker is bit-identical to one built synchronously. Pure, no three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import type { ChunkId } from '../shared/chunk';
import { buildChunkMesh, type ChunkMeshData } from './faceMesh';
import { createOverlayColorFn, type OverlaySpec } from './overlay';
import type { PlanetFieldArray } from './planet/planetData';
import type { PlanetGrid } from './planetGrid';
import { createPlanetTerrain, type PlanetDetail } from './planetTerrain';
import { createTerrain, type Terrain } from './terrain';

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
}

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
 * biome vertex colors (or `extras.overlay` colors when its data is available) and a lod-dependent
 * skirt. Pass `terrain` to reuse one already created for `config.seed` (the M1-04 noise terrain);
 * otherwise it is created here (once). With `extras.detail` the planet-aware terrain is used for
 * heights, colours and overlays; heights never depend on the overlay.
 */
export function createTerrainChunkBuild(
  config: TerrainChunkConfig,
  baseTerrain: Terrain = createTerrain(config.seed),
  extras: TerrainChunkExtras = {},
): (id: ChunkId) => ChunkMeshData {
  const { radius, resolution } = config;
  const terrain = extras.detail ? createPlanetTerrain(baseTerrain, extras.detail) : baseTerrain;
  const heightFn = (x: number, y: number, z: number): number => radius * terrain.heightAt(x, y, z);
  const overlayColor = extras.overlay
    ? createOverlayColorFn(extras.overlay, {
        terrain,
        ...(extras.grid ? { grid: extras.grid } : {}),
        ...(extras.fields ? { fields: extras.fields } : {}),
      })
    : null;
  const colorFn = overlayColor ?? terrain.colorAt;
  return (id) =>
    buildChunkMesh(id, {
      resolution,
      radius,
      skirtDepth: skirtDepthForLod(id.lod, resolution, radius),
      heightFn,
      colorFn,
    });
}
