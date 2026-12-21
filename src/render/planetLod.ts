/**
 * Three.js adapter for the quadtree LOD (`world/quadtree.ts` + `world/chunkLod.ts`): one mesh per
 * cached chunk, all sharing one material, shown/hidden by the LOD manager. See
 * docs/ARCHITECTURE.md, "Rendering and camera" (LOD).
 */

import * as THREE from 'three';
import { chunkKey, type ChunkId } from '../shared/chunk';
import { createSyncChunkBuilder, type ChunkBuilder } from '../world/chunkBuilder';
import { ChunkLod, type ChunkLodStats } from '../world/chunkLod';
import {
  DEFAULT_CHUNK_RESOLUTION,
  buildChunkMesh,
  chunkPartIndexRange,
  chunkPartMaxDepth,
  chunkTriangleCount,
  type ColorFn,
  type HeightFn,
} from '../world/faceMesh';
import { DRAWN_MAX_LOD, LodSelector, type LodOptions, type LodView } from '../world/quadtree';
import { skirtDepthForLod } from '../world/terrainChunk';
import { chunkMeshToGeometry } from './planetMesh';
import type { ChunkMeshData } from '../world/faceMesh';

/** Vertices per chunk side. */
export const LOD_CHUNK_RESOLUTION = DEFAULT_CHUNK_RESOLUTION;
/** Deepest chunk lod (lod 6: ~1.4 degrees per chunk, ~0.044 degrees between vertices). */
export const LOD_MAX_LEVEL = DRAWN_MAX_LOD;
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
 * budget is 65; one chunk of headroom). Chunks and fallback parts drawn never exceed it (M3-19).
 */
export const LOD_MAX_LEAVES = 64;
/**
 * Build-ahead (M3-19): a second selection with the horizon limit and view cone widened by this
 * factor; its leaves just outside the view are built (after every visible chunk) but not drawn.
 */
export const LOD_PREFETCH_CULL_SCALE = 1.2;
/** Leaf cap of the build-ahead selection (1.5x the drawn cap, for the wider area). */
export const LOD_PREFETCH_MAX_LEAVES = 96;
/** LRU capacity (chunks); ~45 KB of buffers each, so ~9 MB. */
export const LOD_CACHE_CAPACITY = 192;
// Moved to `world/terrainChunk.ts` (M1-07: shared with the chunk workers); re-exported here.
export { skirtDepthForLod };

/** Options for {@link createPlanetLod}. */
export interface PlanetLodOptions {
  readonly radius: number;
  /** Highest terrain above `radius` (world units), for culling bounds. */
  readonly maxHeight: number;
  /** Lowest terrain relative to `radius` (world units, <= 0: the sea floor, M1-09). Default 0. */
  readonly minHeight?: number;
  readonly heightFn?: HeightFn;
  readonly colorFn?: ColorFn;
  /** Overrides for the selector (tests, tuning). */
  readonly lod?: Partial<LodOptions>;
  /**
   * Custom builder (e.g. `createTerrainChunkBuilder`, worker-backed). Default: synchronous over
   * `heightFn`/`colorFn`, budgeted per frame.
   */
  readonly builder?: ChunkBuilder;
  readonly cacheCapacity?: number;
  /** Build-ahead of chunks just outside the view (M3-19). Default true. */
  readonly prefetch?: boolean;
  /**
   * Material shared by every chunk (M1-09: the terrain shader of `render/planetMaterials.ts`).
   * Default: a `MeshStandardMaterial` (vertex colours when `colorFn` is set). Disposed with the LOD.
   */
  readonly material?: THREE.Material;
  /**
   * Material of the chunks named by {@link PlanetLod.setPlantChunks} (M3-05: the terrain shader
   * with its canopy tint faded where plant instances are drawn). Disposed with the LOD.
   */
  readonly plantMaterial?: THREE.Material;
  /**
   * Chunk lifecycle (M3-05: the vegetation layer keeps each chunk's plants). `mesh` identifies the
   * resource: a rebuilt chunk (`invalidate`) is created before its predecessor is disposed.
   */
  readonly onChunk?: {
    created(key: string, data: ChunkMeshData, mesh: THREE.Mesh): void;
    disposed(key: string, mesh: THREE.Mesh): void;
  };
}

/** A quadtree-LOD planet. Call `update` once per frame before rendering. */
export interface PlanetLod {
  readonly object: THREE.Group;
  readonly material: THREE.Material;
  /** Runs LOD selection, chunk building (budgeted) and visibility for the camera. */
  update(camera: THREE.PerspectiveCamera, viewportHeightCss: number): ChunkLodStats;
  readonly stats: ChunkLodStats;
  /** Keys of the chunks drawn whole after the last `update` (debug and automation, M3-19). */
  readonly drawnKeys: ReadonlySet<string>;
  /** Keys of the chunks drawn in parts (fallbacks for missing leaves, M3-19). */
  readonly partialKeys: Iterable<string>;
  /** Rebuilds every chunk (builder inputs changed); old meshes stay drawn until replaced. */
  invalidate(): void;
  /**
   * Chunks (drawn whole) that use `plantMaterial` instead of the base material (M3-05); the rest
   * go back to the base material. No-op without `plantMaterial`.
   */
  setPlantChunks(keys: ReadonlySet<string>): void;
  /**
   * Triangles of the drawn chunks and parts inside `camera`'s frustum: what three.js draws for the
   * terrain (it frustum-culls each mesh by its bounding sphere, as here). The camera's matrices
   * must be current.
   */
  visibleTriangles(camera: THREE.Camera): number;
  dispose(): void;
}

const VIEW_DIR = new THREE.Vector3();
const PROJ = new THREE.Matrix4();
const FRUSTUM = new THREE.Frustum();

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
    ...(options.minHeight !== undefined ? { minHeight: options.minHeight } : {}),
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
  const material =
    options.material ??
    new THREE.MeshStandardMaterial({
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
  // A chunk drawn in parts (M3-19 fallback for missing descendants) uses geometry groups, which
  // three.js draws only with a material array (one draw call per group).
  const partMaterials = [material];
  const plantMaterial = options.plantMaterial;
  const onChunk = options.onChunk;
  /** Live mesh per chunk key (the newest one while a rebuilt chunk replaces its predecessor). */
  const meshes = new Map<string, THREE.Mesh>();
  /** Own copy of the plant chunk keys (the caller may mutate the set it passes). */
  const plantKeys = new Set<string>();
  const wholeMaterial = (mesh: THREE.Mesh): THREE.Material =>
    plantMaterial && plantKeys.has(mesh.userData.key as string) ? plantMaterial : material;

  const lod = new ChunkLod<THREE.Mesh>({
    selector: new LodSelector(lodOptions),
    builder,
    cacheCapacity: options.cacheCapacity ?? LOD_CACHE_CAPACITY,
    partDepth: chunkPartMaxDepth(resolution),
    ...(options.prefetch === false
      ? {}
      : {
          prefetch: {
            selector: new LodSelector({ ...lodOptions, maxLeaves: LOD_PREFETCH_MAX_LEAVES }),
            cullScale: LOD_PREFETCH_CULL_SCALE,
          },
        }),
    hooks: {
      create(data) {
        const key = chunkKey(data.id);
        const mesh = new THREE.Mesh(chunkMeshToGeometry(data), material);
        mesh.name = `chunk-${key}`;
        mesh.userData.key = key;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        meshes.set(key, mesh);
        onChunk?.created(key, data, mesh);
        return mesh;
      },
      setVisible(mesh, visible) {
        mesh.visible = visible;
      },
      setParts(mesh, parts) {
        const g = mesh.geometry;
        g.clearGroups();
        if (!parts) {
          mesh.material = wholeMaterial(mesh);
          return;
        }
        // Morton-ordered cells: each part is one index range; merge ranges that touch.
        const ranges: { start: number; count: number }[] = [];
        for (const p of parts) {
          const r = chunkPartIndexRange(resolution, p);
          if (r) ranges.push({ start: r.start, count: r.count });
        }
        ranges.sort((a, b) => a.start - b.start);
        let open: { start: number; count: number } | undefined;
        for (const r of ranges) {
          if (open && open.start + open.count === r.start) open.count += r.count;
          else {
            if (open) g.addGroup(open.start, open.count, 0);
            open = r;
          }
        }
        if (open) g.addGroup(open.start, open.count, 0);
        mesh.material = partMaterials;
      },
      dispose(mesh) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const key = mesh.userData.key as string;
        if (meshes.get(key) === mesh) meshes.delete(key);
        onChunk?.disposed(key, mesh);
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
    get drawnKeys() {
      return lod.drawnKeys;
    },
    get partialKeys() {
      return lod.partialChunks.keys();
    },
    invalidate() {
      lod.invalidate();
    },
    setPlantChunks(keys) {
      if (!plantMaterial) return;
      for (const key of plantKeys) {
        if (keys.has(key)) continue;
        plantKeys.delete(key);
        const m = meshes.get(key);
        if (m && m.material === plantMaterial) m.material = material;
      }
      for (const key of keys) {
        plantKeys.add(key);
        const m = meshes.get(key);
        if (m && m.material === material) m.material = plantMaterial;
      }
    },
    visibleTriangles(camera) {
      PROJ.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      FRUSTUM.setFromProjectionMatrix(PROJ);
      let n = 0;
      for (const child of group.children) {
        const mesh = child as THREE.Mesh;
        if (!mesh.visible || !mesh.geometry || !FRUSTUM.intersectsObject(mesh)) continue;
        const g = mesh.geometry;
        if (Array.isArray(mesh.material)) {
          for (const gr of g.groups) n += gr.count / 3;
        } else {
          n += (g.index?.count ?? 0) / 3;
        }
      }
      return n;
    },
    dispose() {
      lod.dispose();
      material.dispose();
      plantMaterial?.dispose();
    },
  };
}
