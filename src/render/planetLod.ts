/**
 * Three.js adapter for the quadtree LOD (`world/quadtree.ts` + `world/chunkLod.ts`): one mesh per
 * cached chunk, all sharing one material, shown/hidden by the LOD manager. See
 * docs/ARCHITECTURE.md, "Rendering and camera" (LOD).
 */

import * as THREE from 'three';
import { chunkKey, type ChunkId } from '../shared/chunk';
import { createSyncChunkBuilder, type ChunkBuilder } from '../world/chunkBuilder';
import { ChunkLod, type ChunkLodStats } from '../world/chunkLod';
import { buildChunkMesh, chunkTriangleCount, type ColorFn, type HeightFn } from '../world/faceMesh';
import { LodSelector, type LodOptions, type LodView } from '../world/quadtree';
import { chunkMeshToGeometry } from './planetMesh';

/** Vertices per chunk side. */
export const LOD_CHUNK_RESOLUTION = 33;
/** Deepest chunk lod (lod 6: ~1.4 degrees per chunk, ~0.044 degrees between vertices). */
export const LOD_MAX_LEVEL = 6;
/** Split a chunk when one of its grid cells projects larger than this many CSS pixels. */
export const LOD_SPLIT_ERROR_PX = 10;
/** Merge back only below this error (hysteresis band 10 -> 7 px). */
export const LOD_MERGE_ERROR_PX = 7;
/** Triangle budget for the terrain (docs/ARCHITECTURE.md, "Performance budgets": 150k total). */
export const TERRAIN_TRIANGLE_BUDGET = 150_000;
/** Draw-call budget (one per chunk). */
export const TERRAIN_DRAW_CALL_BUDGET = 150;
/** Triangles per chunk including its skirt (33 x 33: 2048 + 256 = 2304). */
export const LOD_TRIANGLES_PER_CHUNK = chunkTriangleCount(LOD_CHUNK_RESOLUTION, true);
/**
 * Leaf cap: 64 chunks = 147,456 triangles and 64 draw calls (the most that fits the 150k triangle
 * budget is 65; one chunk of headroom). The drawn set never exceeds the selection.
 */
export const LOD_MAX_LEAVES = 64;
/** LRU capacity (chunks); ~45 KB of buffers each, so ~9 MB. */
export const LOD_CACHE_CAPACITY = 192;
/** Skirt depth = this many grid cells of the chunk's own lod (world units), capped at 0.05 R. */
const SKIRT_CELLS = 8;
const SKIRT_MAX_FACTOR = 0.05;

/** Skirt depth (world units) for a chunk at `lod`. Deep enough to cover a few lods of mismatch. */
export function skirtDepthForLod(lod: number, resolution: number, radius: number): number {
  const cellAngle = Math.PI / 2 / 2 ** lod / (resolution - 1);
  return radius * Math.min(SKIRT_MAX_FACTOR, SKIRT_CELLS * cellAngle);
}

/** Options for {@link createPlanetLod}. */
export interface PlanetLodOptions {
  readonly radius: number;
  /** Highest terrain above `radius` (world units), for culling bounds. */
  readonly maxHeight: number;
  readonly heightFn?: HeightFn;
  readonly colorFn?: ColorFn;
  /** Overrides for the selector (tests, tuning). */
  readonly lod?: Partial<LodOptions>;
  /** Custom builder (M1-07: worker-backed). Default: synchronous, budgeted per frame. */
  readonly builder?: ChunkBuilder;
  readonly cacheCapacity?: number;
}

/** A quadtree-LOD planet. Call `update` once per frame before rendering. */
export interface PlanetLod {
  readonly object: THREE.Group;
  readonly material: THREE.Material;
  /** Runs LOD selection, chunk building (budgeted) and visibility for the camera. */
  update(camera: THREE.PerspectiveCamera, viewportHeightCss: number): ChunkLodStats;
  readonly stats: ChunkLodStats;
  dispose(): void;
}

const VIEW_DIR = new THREE.Vector3();

/** Converts a camera to the selector's plain {@link LodView}. */
export function lodViewForCamera(
  camera: THREE.PerspectiveCamera,
  viewportHeightCss: number,
): LodView {
  camera.getWorldDirection(VIEW_DIR);
  return {
    x: camera.position.x,
    y: camera.position.y,
    z: camera.position.z,
    dirX: VIEW_DIR.x,
    dirY: VIEW_DIR.y,
    dirZ: VIEW_DIR.z,
    fovY: THREE.MathUtils.degToRad(camera.fov),
    aspect: camera.aspect,
    viewportHeight: viewportHeightCss,
  };
}

/** Creates the LOD planet. Meshes are added to `object` as chunks are built. */
export function createPlanetLod(options: PlanetLodOptions): PlanetLod {
  const { radius, heightFn, colorFn } = options;
  const lodOptions: LodOptions = {
    radius,
    maxHeight: options.maxHeight,
    resolution: LOD_CHUNK_RESOLUTION,
    maxLod: LOD_MAX_LEVEL,
    splitErrorPx: LOD_SPLIT_ERROR_PX,
    mergeErrorPx: LOD_MERGE_ERROR_PX,
    maxLeaves: LOD_MAX_LEAVES,
    ...options.lod,
  };
  const resolution = lodOptions.resolution;
  const group = new THREE.Group();
  group.name = 'planet';
  const material = new THREE.MeshStandardMaterial({
    color: colorFn ? 0xffffff : 0x5f8f5a,
    vertexColors: colorFn !== undefined,
    roughness: 0.9,
    metalness: 0,
  });
  const build = (id: ChunkId) =>
    buildChunkMesh(id, {
      resolution,
      radius,
      skirtDepth: skirtDepthForLod(id.lod, resolution, radius),
      ...(heightFn ? { heightFn } : {}),
      ...(colorFn ? { colorFn } : {}),
    });
  const builder = options.builder ?? createSyncChunkBuilder(build);

  const lod = new ChunkLod<THREE.Mesh>({
    selector: new LodSelector(lodOptions),
    builder,
    cacheCapacity: options.cacheCapacity ?? LOD_CACHE_CAPACITY,
    hooks: {
      create(data) {
        const mesh = new THREE.Mesh(chunkMeshToGeometry(data), material);
        mesh.name = `chunk-${chunkKey(data.id)}`;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        return mesh;
      },
      setVisible(mesh, visible) {
        mesh.visible = visible;
      },
      dispose(mesh) {
        group.remove(mesh);
        mesh.geometry.dispose();
      },
    },
  });

  return {
    object: group,
    material,
    update(camera, viewportHeightCss) {
      return lod.update(lodViewForCamera(camera, viewportHeightCss));
    },
    get stats() {
      return lod.stats;
    },
    dispose() {
      lod.dispose();
      material.dispose();
    },
  };
}
