/**
 * Three.js adapter for the quadtree LOD (`world/quadtree.ts` + `world/chunkLod.ts`): one mesh per
 * cached chunk, all sharing one material, shown/hidden by the LOD manager. See
 * docs/ARCHITECTURE.md, "Rendering and camera" (LOD).
 */

import * as THREE from 'three';
import { chunkKey, type ChunkId } from '../shared/chunk';
import { sphereToFaceUvInto } from '../shared/cubeSphere';
import { createSyncChunkBuilder, type ChunkBuilder } from '../world/chunkBuilder';
import { ChunkLod, type ChunkLodStats } from '../world/chunkLod';
import {
  sampleChunkSurface,
  type ChunkSurfaceBuffers,
  type SeasonWeights,
  type SurfaceSample,
} from '../world/chunkSurface';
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
import {
  EdgeMorpher,
  applyEdgeMorph,
  morphUpdateRanges,
  sameEdgeMorph,
  type EdgeMorph,
  type AppliedEdgeMorph,
  type DrawnPiece,
  type MorphAttribute,
} from '../world/lodEdgeMorph';
import { skirtDepthForLod } from '../world/terrainChunk';
import { chunkMeshToGeometry, fogBoundingSphere } from './planetMesh';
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
 * Terrain leaf cap at the full ground view (M3-06 budget split): 40 chunks = 92,160 triangles, so
 * the vegetation is guaranteed `150k - 2k reserve - 92,160` = 55,840 triangles near the camera.
 */
export const LOD_GROUND_MAX_LEAVES = 40;

/**
 * Terrain leaf cap for a camera with ground blend `ground` (0 = orbit, 1 = ground view; the
 * orbit camera's `groundBlend`): {@link LOD_MAX_LEAVES} at orbit (>= 1.5R: unchanged), down to
 * {@link LOD_GROUND_MAX_LEAVES} at the ground view, linearly (M3-06).
 */
export function terrainLeafCap(ground: number): number {
  const g = Math.min(1, Math.max(0, Number.isFinite(ground) ? ground : 0));
  return Math.round(LOD_MAX_LEAVES - (LOD_MAX_LEAVES - LOD_GROUND_MAX_LEAVES) * g);
}

/**
 * Build-ahead (M3-19): a second selection with the horizon limit and view cone widened by this
 * factor; its leaves just outside the view are built (after every visible chunk) but not drawn.
 */
export const LOD_PREFETCH_CULL_SCALE = 1.2;
/** Leaf cap of the build-ahead selection (1.5x the drawn cap, for the wider area). */
export const LOD_PREFETCH_MAX_LEAVES = 96;
/**
 * Chunks whose LOD edge morph (M3-21) is applied per frame at most; the rest wait for the next
 * frames (each costs a partial re-upload of the chunk's vertex buffers).
 */
export const LOD_MORPH_MAX_PER_FRAME = 6;
/**
 * ... and no further chunk is started in a frame after this many buffer uploads (M3-23): a border
 * along the rows' ends is one small range per row and attribute, and many calls cost more than
 * their bytes.
 */
export const LOD_MORPH_MAX_UPLOADS_PER_FRAME = 200;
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
  /**
   * Runs LOD selection, chunk building (budgeted) and visibility for the camera. `maxLeaves`
   * lowers the leaf (and draw-call) cap for this frame (M3-06, {@link terrainLeafCap}).
   */
  update(
    camera: THREE.PerspectiveCamera,
    viewportHeightCss: number,
    maxLeaves?: number,
  ): ChunkLodStats;
  readonly stats: ChunkLodStats;
  /** Keys of the chunks drawn whole after the last `update` (debug and automation, M3-19). */
  readonly drawnKeys: ReadonlySet<string>;
  /** Keys of the chunks drawn in parts (fallbacks for missing leaves, M3-19). */
  readonly partialKeys: Iterable<string>;
  /**
   * Rebuilds every chunk (builder inputs changed), or those for which `affects` is true (M4-04);
   * old meshes stay drawn until replaced.
   */
  invalidate(affects?: (id: ChunkId) => boolean): void;
  /** Drawn chunks that wait to be rebuilt. */
  readonly staleDrawn: number;
  /**
   * Chunks (drawn whole) that use `plantMaterial` instead of the base material (M3-05); the rest
   * go back to the base material. No-op without `plantMaterial`.
   */
  setPlantChunks(keys: ReadonlySet<string>): void;
  /**
   * Whether the material may flatten chunks to sea level under the fog of war (M4-01): their
   * culling bounds then cover the flattened ground too. Default false: the true relief only.
   */
  setFogged(on: boolean): void;
  /**
   * Triangles of the drawn chunks and parts inside `camera`'s frustum: what three.js draws for the
   * terrain (it frustum-culls each mesh by its bounding sphere, as here). The camera's matrices
   * must be current.
   */
  visibleTriangles(camera: THREE.Camera): number;
  /**
   * The drawn terrain under a unit direction (M3-08): the triangle on screen, whatever its lod.
   * False (and `out` untouched) where nothing is drawn. Allocation-free after the first call per
   * lod-6 cell and cover.
   */
  surfaceAt(
    x: number,
    y: number,
    z: number,
    season: SeasonWeights,
    riverRise: number,
    out: SurfaceSample,
  ): boolean;
  dispose(): void;
}

/** A chunk drawn over a finest-lod cell: its buffers and uv rectangle. */
interface DrawnSurface extends ChunkSurfaceBuffers {
  readonly u0: number;
  readonly v0: number;
  /** 1 / side in uv. */
  readonly perSide: number;
}

const UV = new Float64Array(2);
const VIEW_DIR = new THREE.Vector3();
const PROJ = new THREE.Matrix4();
const FRUSTUM = new THREE.Frustum();

/** Converts a camera to the selector's plain {@link LodView}. */
export function lodViewForCamera(
  camera: THREE.PerspectiveCamera,
  viewportHeightCss: number,
  maxLeaves?: number,
): LodView {
  camera.getWorldDirection(VIEW_DIR);
  return {
    ...(maxLeaves !== undefined ? { maxLeaves } : {}),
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

  let fogged = false;
  const updateBounds = (g: THREE.BufferGeometry): void => {
    if (fogged) g.boundingSphere = fogBoundingSphere(g, radius);
    else g.computeBoundingSphere();
  };

  // LOD edge morph (M3-21): set when the drawn cover changed during an update.
  let coverChanged = false;
  const morpher = new EdgeMorpher(resolution, lodOptions.maxLod);
  /**
   * Moves the edge vertices of drawn chunks onto coarser neighbours' edges (no T-junctions), in
   * place in their buffers; only meshes next to a change of the cover are recomputed, and only
   * those whose morph changed are touched and re-uploaded.
   */
  const updateEdgeMorphs = (): void => {
    const pieces: DrawnPiece[] = [];
    for (const key of lod.drawnKeys) {
      const id = meshes.get(key)?.userData.id as ChunkId | undefined;
      if (id) pieces.push({ mesh: id, region: id });
    }
    for (const [key, parts] of lod.partialChunks) {
      const id = meshes.get(key)?.userData.id as ChunkId | undefined;
      if (!id) continue;
      for (const p of parts) {
        const s = 2 ** p.depth;
        pieces.push({
          mesh: id,
          region: { face: id.face, lod: id.lod + p.depth, x: id.x * s + p.x, y: id.y * s + p.y },
        });
      }
    }
    for (const [key, next] of morpher.update(pieces)) pendingMorphs.set(key, next);
  };
  /** Morphs computed but not applied yet (at most {@link LOD_MORPH_MAX_PER_FRAME} per frame). */
  const pendingMorphs = new Map<string, EdgeMorph | null>();
  const applyPendingMorphs = (): void => {
    let applied = 0;
    let uploads = 0;
    for (const [key, next] of pendingMorphs) {
      if (applied >= LOD_MORPH_MAX_PER_FRAME || uploads >= LOD_MORPH_MAX_UPLOADS_PER_FRAME) break;
      pendingMorphs.delete(key);
      const mesh = meshes.get(key);
      // A chunk no longer drawn is morphed again when it is (its region is new to the cover).
      if (!mesh || !mesh.visible) continue;
      const prev = (mesh.userData.edgeMorph as AppliedEdgeMorph | null | undefined) ?? null;
      if (sameEdgeMorph(prev?.morph, next)) continue;
      const attrs = Object.values(mesh.geometry.attributes) as THREE.BufferAttribute[];
      const now = applyEdgeMorph(attrs as unknown as MorphAttribute[], prev, next);
      mesh.userData.edgeMorph = now;
      attrs.forEach((a, i) => {
        if (!prev?.changed[i] && !now?.changed[i]) return;
        const bytes = a.itemSize * a.array.BYTES_PER_ELEMENT;
        const ranges = morphUpdateRanges(prev?.morph ?? null, next, bytes);
        for (const r of ranges) a.addUpdateRange(r.start * a.itemSize, r.count * a.itemSize);
        a.needsUpdate = true;
        uploads += ranges.length;
      });
      applied++;
    }
  };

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
        const geometry = chunkMeshToGeometry(data);
        if (fogged) updateBounds(geometry);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `chunk-${key}`;
        mesh.userData.key = key;
        mesh.userData.id = data.id;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        // A rebuilt chunk (invalidate) replaces a mesh that may be drawn: morph it afresh.
        if (meshes.has(key)) morpher.markDirty(key);
        meshes.set(key, mesh);
        coverChanged = true;
        onChunk?.created(key, data, mesh);
        return mesh;
      },
      setVisible(mesh, visible) {
        mesh.visible = visible;
        coverChanged = true;
      },
      setParts(mesh, parts) {
        coverChanged = true;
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

  // Surface queries (M3-08): the drawn chunk per finest-lod cell, until the cover changes.
  const cellsPerSide = 2 ** lodOptions.maxLod;
  const surfaces = new Map<number, DrawnSurface | null>();
  const surfaceOf = (mesh: THREE.Mesh): DrawnSurface => {
    const known = mesh.userData.surface as DrawnSurface | undefined;
    if (known) return known;
    const id = mesh.userData.id as ChunkId;
    const side = 2 / 2 ** id.lod;
    const a = mesh.geometry.attributes;
    const surface: DrawnSurface = {
      resolution,
      positions: (a.position as THREE.BufferAttribute).array,
      water: a.water?.array as Float32Array | undefined,
      ribbon: a.ribbon?.array as Uint8Array | undefined,
      temperatures: a.seasonT?.array as Int16Array | undefined,
      u0: -1 + id.x * side,
      v0: -1 + id.y * side,
      perSide: 1 / side,
    };
    mesh.userData.surface = surface;
    return surface;
  };
  /** The deepest visible chunk over a finest-lod cell is the one drawn there. */
  const findSurface = (face: number, x: number, y: number): DrawnSurface | null => {
    for (let l = lodOptions.maxLod, d = 0; l >= 0; l--, d++) {
      const mesh = meshes.get(`${face}/${l}/${x >> d}/${y >> d}`);
      if (mesh?.visible) return surfaceOf(mesh);
    }
    return null;
  };

  return {
    object: group,
    material,
    update(camera, viewportHeightCss, maxLeaves) {
      const stats = lod.update(lodViewForCamera(camera, viewportHeightCss, maxLeaves));
      if (coverChanged) {
        coverChanged = false;
        surfaces.clear();
        updateEdgeMorphs();
      }
      if (pendingMorphs.size > 0) applyPendingMorphs();
      return stats;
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
    invalidate(affects) {
      lod.invalidate(affects);
    },
    get staleDrawn() {
      return lod.staleDrawnCount;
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
    setFogged(on) {
      if (on === fogged) return;
      fogged = on;
      for (const child of group.children) updateBounds((child as THREE.Mesh).geometry);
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
    surfaceAt(x, y, z, season, riverRise, out) {
      const face = sphereToFaceUvInto(x, y, z, UV);
      const u = UV[0] as number;
      const v = UV[1] as number;
      const cx = Math.min(cellsPerSide - 1, Math.floor((u + 1) * 0.5 * cellsPerSide));
      const cy = Math.min(cellsPerSide - 1, Math.floor((v + 1) * 0.5 * cellsPerSide));
      const cell = (face * cellsPerSide + cy) * cellsPerSide + cx;
      let s = surfaces.get(cell);
      if (s === undefined) {
        s = findSurface(face, cx, cy);
        surfaces.set(cell, s);
      }
      if (!s) return false;
      const fu = (u - s.u0) * s.perSide;
      const fv = (v - s.v0) * s.perSide;
      sampleChunkSurface(s, fu, fv, x, y, z, radius, season, riverRise, out);
      return true;
    },
    dispose() {
      surfaces.clear();
      lod.dispose();
      material.dispose();
      plantMaterial?.dispose();
    },
  };
}
