/**
 * Pure mesh building for one cube-sphere chunk: typed arrays only, no three.js, no DOM.
 * Worker-ready (M1-07): the returned buffers are transferable as-is.
 *
 * Layout (see docs/ARCHITECTURE.md, "Chunk mesh data"):
 * - `resolution` x `resolution` vertices, row-major with `i` along u (fastest) and `j` along v:
 *   vertex index = j * resolution + i.
 * - Vertex (i, j) sits at face-local uv `lerp(uMin, uMax, i / (res - 1))`, likewise for v, mapped
 *   to the unit sphere with `faceUvToSphere`, then scaled to `radius + heightFn(dir)`.
 * - Triangles wind counter-clockwise seen from outside the planet (front faces point outward).
 *
 * Seams: an edge vertex's direction depends only on its cube point, which is bit-identical on both
 * faces sharing the edge, and normals depend only on the direction. So shared edges produce
 * identical positions and normals on both sides.
 */

import { chunkUvBounds, isValidChunkId, type ChunkId } from '../shared/chunk';
import { cubeToSphere, faceBasis, faceUvToSphere, type Face } from '../shared/cubeSphere';
import type { PlantInstances } from './vegetation/scatter';
import { riverShare } from './waterFlow';

/** Default vertices per chunk side (docs/ARCHITECTURE.md, "Planet representation"). */
export const DEFAULT_CHUNK_RESOLUTION = 33;

/**
 * Radial height offset (world units, added to the radius) for a unit direction from the planet
 * center. Must be a pure function of the direction so that seams stay closed.
 */
export type HeightFn = (x: number, y: number, z: number) => number;

/**
 * Per-vertex color hook: writes linear RGB (3 floats, nominally [0, 1]) for a unit direction into
 * `out[offset..offset+2]`. Like {@link HeightFn} it must depend only on the direction.
 */
export type ColorFn = (x: number, y: number, z: number, out: Float32Array, offset: number) => void;

/**
 * Per-vertex seasonal temperature hook (M2-08): writes the surface air temperature (C) at the
 * centre of each season (Spring, Summer, Autumn, Winter: year fractions 0, 0.25, 0.5, 0.75) for a
 * unit direction into `out[offset..offset+3]`. Like {@link HeightFn} it must depend only on the
 * direction. Called after the colour hook (a terrain may reuse the cached elevation).
 */
export type TemperatureFn = (
  x: number,
  y: number,
  z: number,
  out: Float32Array,
  offset: number,
) => void;

/**
 * Per-vertex water hook (M2-09): writes the water surface height (world units, like
 * {@link HeightFn}: a radial offset from the radius) and the flow (waterFlow.ts) for a
 * unit direction into `out[offset..offset+1]`. Like {@link HeightFn} it must depend only on the
 * direction. Called after the colour hook and before the temperature hook.
 */
export type WaterFn = (x: number, y: number, z: number, out: Float32Array, offset: number) => void;

/**
 * Per-vertex river ribbon hook (M3-10): writes the ribbon weight (0..1, a ramp falling linearly
 * with the distance from the nearest river centreline) and its opacity (0..1) for a unit direction
 * into `out[offset..offset+1]`. The shader paints a river where the interpolated weight crosses a
 * threshold, so thin rivers stay continuous between coarse vertices. Like {@link HeightFn} it
 * must depend only on the direction. Called after the water hook.
 */
export type RibbonFn = (x: number, y: number, z: number, out: Float32Array, offset: number) => void;

/**
 * Per-vertex shore hook (M3-02): writes the surf strength and the murk (both 0..1) for a unit
 * direction into `out[offset..offset+1]` (the water shader's shoreline foam and muddy water).
 * Like {@link HeightFn} it must depend only on the direction. Called after the ribbon hook.
 */
export type ShoreFn = (x: number, y: number, z: number, out: Float32Array, offset: number) => void;

/**
 * Per-vertex vegetation hook (M3-04): writes the plant cover and the tree cover (both 0..1) for a
 * unit direction into `out[offset..offset+1]` (terrain tint where no plant instances are drawn,
 * M3-05). Like {@link HeightFn} it must depend only on the direction. Called after the shore hook.
 */
export type VegetationFn = (
  x: number,
  y: number,
  z: number,
  out: Float32Array,
  offset: number,
) => void;

/**
 * Occlusion hook (M3-32, `world/occlusion.ts`): per grid vertex, row by row, how much of the sky the
 * land around takes (0..1), given the heights (planet radii) the mesh has already worked out. The
 * same for a place in every chunk and lod it is asked for.
 */
export type OcclusionFn = (
  id: ChunkId,
  resolution: number,
  heightAt: (i: number, j: number) => number,
) => Float32Array;

/** Fixed-point scale of {@link ChunkMeshData.temperatures}: stored value = round(C * 100). */
export const TEMPERATURE_SCALE = 100;

/** Options for {@link buildChunkMesh}. */
export interface ChunkMeshOptions {
  /** Vertices per side, >= 2. Default {@link DEFAULT_CHUNK_RESOLUTION}. */
  readonly resolution?: number;
  /** Planet radius in world units. Default 1. */
  readonly radius?: number;
  /** Terrain height hook. Default: flat sphere (normals are then the exact sphere directions). */
  readonly heightFn?: HeightFn;
  /** Vertex color hook. When set, {@link ChunkMeshData.colors} is filled. */
  readonly colorFn?: ColorFn;
  /** Water surface hook (M2-09). When set, {@link ChunkMeshData.water} is filled. */
  readonly waterFn?: WaterFn;
  /** River ribbon hook (M3-10). When set, {@link ChunkMeshData.ribbon} is filled. */
  readonly ribbonFn?: RibbonFn;
  /** Shore hook (M3-02). When set, {@link ChunkMeshData.shore} is filled. */
  readonly shoreFn?: ShoreFn;
  /** Vegetation hook (M3-04). When set, {@link ChunkMeshData.vegetation} is filled. */
  readonly vegetationFn?: VegetationFn;
  /** Ambient occlusion hook (M3-32). When set (with a height hook), {@link ChunkMeshData.occlusion} is filled. */
  readonly occlusionFn?: OcclusionFn;
  /** Seasonal temperature hook. When set, {@link ChunkMeshData.temperatures} is filled. */
  readonly temperatureFn?: TemperatureFn;
  /**
   * Skirt depth in world units (default 0 = no skirt). When > 0, a ring of `4 * resolution` extra
   * vertices is appended after the grid: a copy of each edge vertex moved radially inward by this
   * depth (same normal and color), plus triangles joining it to the edge. The top of the skirt is
   * the grid edge itself, so it stays a pure function of the direction; skirts only hide cracks
   * between chunks of different LOD.
   */
  readonly skirtDepth?: number;
  /**
   * Curvature shading (M3-10, default 0 = off): vertex colours are scaled by `1 - k * c`, `c` =
   * (mean radius of the 4 grid neighbours - own radius) / grid spacing, clamped to
   * +-{@link CURVATURE_SHADE_MAX} after the gain, so valley floors darken and crests lighten at the
   * chunk's own vertex spacing (a cheap ambient-occlusion accent; seam-identical like the normals).
   */
  readonly curvatureShade?: number;
}

/** Largest colour change of {@link ChunkMeshOptions.curvatureShade}. */
export const CURVATURE_SHADE_MAX = 0.3;

/** Mesh buffers for one chunk. Plain data, transferable to/from workers. */
export interface ChunkMeshData {
  readonly id: ChunkId;
  readonly resolution: number;
  /** xyz per vertex, world units, planet-centered. */
  readonly positions: Float32Array;
  /** Unit xyz per vertex, pointing outward. */
  readonly normals: Float32Array;
  /** Linear RGB per vertex (3 floats), present only when a `colorFn` was given. */
  readonly colors?: Float32Array;
  /**
   * Seasonal temperatures per vertex (M2-08): 4 values (Spring, Summer, Autumn, Winter) in
   * hundredths of a degree C ({@link TEMPERATURE_SCALE}, clamped to the Int16 range), present only
   * when a `temperatureFn` was given. 8 bytes per vertex.
   */
  readonly temperatures?: Int16Array;
  /**
   * Water per vertex (M2-09): surface height (world units, radial offset from the radius; below
   * the vertex where it is dry) and flow (0 lake, 1 river, 2 sea: waterFlow.ts), 2 floats; present only when a
   * `waterFn` was given. 8 bytes per vertex.
   */
  readonly water?: Float32Array;
  /**
   * River ribbon per vertex (M3-10): weight and opacity, 2 bytes (0..255 for 0..1, read as
   * normalized), present only when a `ribbonFn` was given.
   */
  readonly ribbon?: Uint8Array;
  /**
   * Shore per vertex (M3-02): surf strength and murk, 2 bytes (0..255 for 0..1, read as
   * normalized), present only when a `shoreFn` was given.
   */
  readonly shore?: Uint8Array;
  /**
   * Vegetation per vertex (M3-04): plant cover and tree cover, 2 bytes (0..255 for 0..1, read as
   * normalized), present only when a `vegetationFn` was given.
   */
  readonly vegetation?: Uint8Array;
  /**
   * Ambient occlusion per vertex (M3-32): how much of the sky the land around takes, 1 byte (0..255
   * for 0..1, read as normalized), present only when an `occlusionFn` was given.
   */
  readonly occlusion?: Uint8Array;
  /**
   * Plant instances of the chunk (M3-04, `world/vegetation` scatter; only at the finest lods),
   * present only on planet-aware chunks that carry plants.
   */
  readonly plants?: PlantInstances;
  /**
   * Triangle list, CCW from outside. Uint16 when the vertex count allows it. With a skirt, the
   * grid triangles come first ({@link chunkIndexCount}), then {@link skirtIndexCount}. Grid cells
   * are in Morton (Z) order when `resolution - 1` is a power of two (M3-19), so every aligned
   * sub-block of the chunk (the region of a descendant chunk) is one contiguous index range
   * ({@link chunkPartIndexRange}); otherwise row by row. Two triangles (6 indices) per cell.
   */
  readonly indices: Uint16Array | Uint32Array;
}

/** Number of triangle indices for a chunk of the given resolution. */
export function chunkIndexCount(resolution: number): number {
  return (resolution - 1) * (resolution - 1) * 6;
}

/** Number of extra vertices a skirt adds to a chunk of the given resolution. */
export function skirtVertexCount(resolution: number): number {
  return 4 * resolution;
}

/** Number of extra triangle indices a skirt adds to a chunk of the given resolution. */
export function skirtIndexCount(resolution: number): number {
  return 4 * (resolution - 1) * 6;
}

/** A sub-block of a chunk: the region of its descendant `depth` lods down at offset (x, y). */
export interface ChunkPart {
  /** Lods below the chunk (>= 1). */
  readonly depth: number;
  /** Offset of the descendant inside the chunk, in [0, 2^depth). */
  readonly x: number;
  readonly y: number;
}

/**
 * Deepest {@link ChunkPart} a chunk of this resolution can draw on its own (whole cells): log2 of
 * the cells per side when that is a power of two (5 for 33 x 33), else 0 (no parts).
 */
export function chunkPartMaxDepth(resolution: number): number {
  const cells = resolution - 1;
  if (cells < 1 || (cells & (cells - 1)) !== 0) return 0;
  return Math.round(Math.log2(cells));
}

/** Interleaves the low 16 bits of x (even bits) and y (odd bits). */
function morton2(x: number, y: number): number {
  const spread = (v: number): number => {
    v &= 0xffff;
    v = (v | (v << 8)) & 0x00ff00ff;
    v = (v | (v << 4)) & 0x0f0f0f0f;
    v = (v | (v << 2)) & 0x33333333;
    v = (v | (v << 1)) & 0x55555555;
    return v;
  };
  return (spread(x) | (spread(y) << 1)) >>> 0;
}

/** Row-major cell index (j * cells + i) of each Morton position, cached per resolution. */
const CELL_ORDERS = new Map<number, Uint32Array | null>();

function cellOrder(resolution: number): Uint32Array | null {
  let order = CELL_ORDERS.get(resolution);
  if (order === undefined) {
    const cells = resolution - 1;
    if (chunkPartMaxDepth(resolution) > 0) {
      order = new Uint32Array(cells * cells);
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) order[morton2(i, j)] = j * cells + i;
      }
    } else order = null;
    CELL_ORDERS.set(resolution, order);
  }
  return order;
}

/**
 * Index range (into `ChunkMeshData.indices`) of the grid triangles of `part`, or null if the
 * resolution cannot draw it ({@link chunkPartMaxDepth}). Skirt triangles are never included.
 */
export function chunkPartIndexRange(
  resolution: number,
  part: ChunkPart,
): { readonly start: number; readonly count: number } | null {
  const maxDepth = chunkPartMaxDepth(resolution);
  if (!(part.depth >= 1 && part.depth <= maxDepth)) return null;
  const n = 2 ** part.depth;
  if (!(part.x >= 0 && part.x < n && part.y >= 0 && part.y < n)) return null;
  const side = (resolution - 1) / n; // cells per side of the part, a power of two
  const cells = side * side;
  return { start: morton2(part.x, part.y) * cells * 6, count: cells * 6 };
}

/** Triangles of one chunk mesh, with or without a skirt. */
export function chunkTriangleCount(resolution: number, skirt: boolean): number {
  return (chunkIndexCount(resolution) + (skirt ? skirtIndexCount(resolution) : 0)) / 3;
}

/** Builds the vertex and index buffers of one chunk. Throws on an invalid id or resolution. */
export function buildChunkMesh(id: ChunkId, options: ChunkMeshOptions = {}): ChunkMeshData {
  const res = options.resolution ?? DEFAULT_CHUNK_RESOLUTION;
  const radius = options.radius ?? 1;
  const heightFn = options.heightFn;
  const colorFn = options.colorFn;
  if (!isValidChunkId(id)) throw new RangeError(`Invalid ChunkId: ${JSON.stringify(id)}`);
  if (!Number.isInteger(res) || res < 2) {
    throw new RangeError(`resolution must be an integer >= 2, got ${res}`);
  }
  if (!(radius > 0)) throw new RangeError(`radius must be > 0, got ${radius}`);
  const skirtDepth = options.skirtDepth ?? 0;
  if (!(skirtDepth >= 0) || !Number.isFinite(skirtDepth)) {
    throw new RangeError(`skirtDepth must be a finite number >= 0, got ${skirtDepth}`);
  }
  const skirt = skirtDepth > 0;

  const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
  const gridVertexCount = res * res;
  const vertexCount = gridVertexCount + (skirt ? skirtVertexCount(res) : 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = colorFn ? new Float32Array(vertexCount * 3) : undefined;
  const temperatureFn = options.temperatureFn;
  const temperatures = temperatureFn ? new Int16Array(vertexCount * 4) : undefined;
  const waterFn = options.waterFn;
  const water = waterFn ? new Float32Array(vertexCount * 2) : undefined;
  const ribbonFn = options.ribbonFn;
  const ribbon = ribbonFn ? new Uint8Array(vertexCount * 2) : undefined;
  const shoreFn = options.shoreFn;
  const shore = shoreFn ? new Uint8Array(vertexCount * 2) : undefined;
  const vegetationFn = options.vegetationFn;
  const vegetation = vegetationFn ? new Uint8Array(vertexCount * 2) : undefined;
  const occlusion = options.occlusionFn && heightFn ? new Uint8Array(vertexCount) : undefined;
  const last = res - 1;
  // Float64 grid positions with a one-vertex ring around the chunk (M3-10): normals are central
  // differences over the chunk's own vertex spacing, so they match the drawn geometry at every lod.
  const ext = heightFn ? new Float64Array((res + 2) * (res + 2) * 3) : undefined;
  const extRow = res + 2;

  for (let j = 0; j < res; j++) {
    const v = gridCoord(vMin, vMax, j, last);
    for (let i = 0; i < res; i++) {
      const u = gridCoord(uMin, uMax, i, last);
      const d = faceUvToSphere(id.face, u, v);
      const r = radius + (heightFn ? heightFn(d.x, d.y, d.z) : 0);
      const o = (j * res + i) * 3;
      positions[o] = d.x * r;
      positions[o + 1] = d.y * r;
      positions[o + 2] = d.z * r;
      if (ext) {
        const e = ((j + 1) * extRow + i + 1) * 3;
        ext[e] = d.x * r;
        ext[e + 1] = d.y * r;
        ext[e + 2] = d.z * r;
      } else {
        normals[o] = d.x;
        normals[o + 1] = d.y;
        normals[o + 2] = d.z;
      }
      if (colorFn) colorFn(d.x, d.y, d.z, colors as Float32Array, o);
      if (waterFn) waterFn(d.x, d.y, d.z, water as Float32Array, (j * res + i) * 2);
      if (ribbonFn) {
        ribbonFn(d.x, d.y, d.z, R_SCRATCH, 0);
        const t = (j * res + i) * 2;
        (ribbon as Uint8Array)[t] = quantizeUnit(R_SCRATCH[0] as number);
        (ribbon as Uint8Array)[t + 1] = quantizeUnit(R_SCRATCH[1] as number);
      }
      if (shoreFn) {
        shoreFn(d.x, d.y, d.z, R_SCRATCH, 0);
        const t = (j * res + i) * 2;
        (shore as Uint8Array)[t] = quantizeUnit(R_SCRATCH[0] as number);
        (shore as Uint8Array)[t + 1] = quantizeUnit(R_SCRATCH[1] as number);
      }
      if (vegetationFn) {
        vegetationFn(d.x, d.y, d.z, R_SCRATCH, 0);
        const t = (j * res + i) * 2;
        (vegetation as Uint8Array)[t] = quantizeUnit(R_SCRATCH[0] as number);
        (vegetation as Uint8Array)[t + 1] = quantizeUnit(R_SCRATCH[1] as number);
      }
      if (temperatureFn) {
        temperatureFn(d.x, d.y, d.z, T_SCRATCH, 0);
        const t = (j * res + i) * 4;
        for (let k = 0; k < 4; k++) {
          (temperatures as Int16Array)[t + k] = quantizeTemperature(T_SCRATCH[k] as number);
        }
      }
    }
  }
  if (ext && heightFn) {
    writeRing(id.face, uMin, uMax, vMin, vMax, res, radius, heightFn, ext);
    writeGridNormals(uMin, uMax, vMin, vMax, res, radius, heightFn, ext, normals);
    const shade = options.curvatureShade ?? 0;
    if (colors && shade !== 0) {
      writeCurvatureShade(uMin, uMax, vMin, vMax, res, ext, colors, shade);
    }
    if (occlusion && options.occlusionFn) {
      options
        .occlusionFn(id, res, (i, j) => {
          const e = ((j + 1) * extRow + i + 1) * 3;
          return (
            Math.hypot(ext[e] as number, ext[e + 1] as number, ext[e + 2] as number) / radius - 1
          );
        })
        .forEach((v, k) => (occlusion[k] = quantizeUnit(v)));
    }
  }

  const indexCount = chunkIndexCount(res) + (skirt ? skirtIndexCount(res) : 0);
  const indices =
    vertexCount <= 0x10000 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  // Morton cell order when the cells per side are a power of two (see `ChunkMeshData.indices`).
  const order = cellOrder(res);
  const cellCount = last * last;
  for (let n = 0; n < cellCount; n++) {
    const cell = order ? (order[n] as number) : n;
    const i = cell % last;
    const j = (cell - i) / last;
    const k = n * 6;
    const a = j * res + i; // (u0, v0)
    const b = a + 1; // (u1, v0)
    const c = a + res; // (u0, v1)
    const e = c + 1; // (u1, v1)
    // uAxis x vAxis = outward normal, so (a, b, e) and (a, e, c) are CCW from outside.
    indices[k] = a;
    indices[k + 1] = b;
    indices[k + 2] = e;
    indices[k + 3] = a;
    indices[k + 4] = e;
    indices[k + 5] = c;
  }

  if (skirt) {
    writeSkirt(
      res,
      skirtDepth,
      positions,
      normals,
      colors,
      temperatures,
      water,
      ribbon,
      shore,
      vegetation,
      occlusion,
      indices,
      cellCount * 6,
    );
  }

  return {
    id,
    resolution: res,
    positions,
    normals,
    ...(colors ? { colors } : {}),
    ...(temperatures ? { temperatures } : {}),
    ...(water ? { water } : {}),
    ...(ribbon ? { ribbon } : {}),
    ...(shore ? { shore } : {}),
    ...(vegetation ? { vegetation } : {}),
    ...(occlusion ? { occlusion } : {}),
    indices,
  };
}

/**
 * Signed depth (world units) of the drawn lake / river water at vertex `v` of `mesh` (M3-20):
 * `radius + level - |position|` with `level` = the water attribute's surface height plus
 * `riverRise * riverShare(flow)` (the shader's rain-swollen rivers, world units); > 0 under water, about
 * `-DRY_WATER_MARGIN_M` on dry land. The terrain vertex shader computes the same value
 * (`vWaterDepth`, render/planetMaterials) and the fragment shader tests the sign of its linear
 * interpolation across the triangle, so a triangle whose three vertices are dry is dry everywhere
 * (testing the fragment's radius against the sphere `radius + level` instead flooded the
 * interior of coarse triangles, which sag below the sphere through their vertices). NaN without
 * a water attribute.
 */
export function vertexWaterDepth(
  mesh: ChunkMeshData,
  v: number,
  radius = 1,
  riverRise = 0,
): number {
  const water = mesh.water;
  if (!water) return NaN;
  const p = mesh.positions;
  const r = Math.hypot(p[3 * v] as number, p[3 * v + 1] as number, p[3 * v + 2] as number);
  const level = (water[2 * v] as number) + riverRise * riverShare(water[2 * v + 1] as number);
  return radius + level - r;
}

/**
 * Whether the terrain shader draws lake / river water at the point with barycentric weights
 * (`wa`, `wb`, `wc`) of the grid triangle (`a`, `b`, `c`) of `mesh` (M3-20; skirts excluded):
 * the interpolated level is above the sea (`> 0`) and the interpolated
 * {@link vertexWaterDepth} is `> 0`, as in the fragment shader. M3-20 tests use it to check that
 * dry land is never drawn as water and that lakes are.
 */
export function drawnLocalWaterAt(
  mesh: ChunkMeshData,
  a: number,
  b: number,
  c: number,
  wa: number,
  wb: number,
  wc: number,
  radius = 1,
  riverRise = 0,
): boolean {
  const water = mesh.water;
  if (!water) return false;
  const level = (k: number): number =>
    (water[2 * k] as number) + riverRise * riverShare(water[2 * k + 1] as number);
  const l = wa * level(a) + wb * level(b) + wc * level(c);
  const d =
    wa * vertexWaterDepth(mesh, a, radius, riverRise) +
    wb * vertexWaterDepth(mesh, b, radius, riverRise) +
    wc * vertexWaterDepth(mesh, c, radius, riverRise);
  return l > 0 && d > 0;
}

/**
 * Per-vertex skirt drop (M3-11, world units): 0 on the grid, and on each skirt vertex how far it
 * hangs below its edge vertex (`|edge| - |skirt vertex|`), in the order {@link buildChunkMesh}
 * writes them. The renderer uploads it as the `skirt` attribute: interpolated across a skirt
 * triangle it is exactly the fragment's depth below the chunk edge (both are linear along the
 * radial skirt), so the shader recovers the edge's water depth, `vWaterDepth - vSkirt`, and
 * shades skirts under lake or river water as water.
 */
export function skirtDrops(mesh: ChunkMeshData): Float32Array {
  const res = mesh.resolution;
  const p = mesh.positions;
  const vertexCount = p.length / 3;
  const out = new Float32Array(vertexCount);
  const grid = res * res;
  if (vertexCount < grid + skirtVertexCount(res)) return out;
  const last = res - 1;
  const sides: ((k: number) => number)[] = [
    (k) => k,
    (k) => k * res + last,
    (k) => last * res + (last - k),
    (k) => (last - k) * res,
  ];
  let v = grid;
  for (const along of sides) {
    for (let k = 0; k < res; k++, v++) {
      const t = along(k);
      const top = Math.hypot(p[3 * t] as number, p[3 * t + 1] as number, p[3 * t + 2] as number);
      const bottom = Math.hypot(p[3 * v] as number, p[3 * v + 1] as number, p[3 * v + 2] as number);
      out[v] = top - bottom;
    }
  }
  return out;
}

/**
 * Whether the terrain shader draws lake / river water at the point with barycentric weights
 * (`wa`, `wb`, `wc`) of any triangle of `mesh`, skirts included (M3-11): as
 * {@link drawnLocalWaterAt} with the interpolated skirt drop ({@link skirtDrops}, `drops`)
 * subtracted from the interpolated depth, i.e. the water depth at the chunk edge above a skirt
 * fragment.
 */
export function drawnWaterWithSkirtAt(
  mesh: ChunkMeshData,
  drops: Float32Array,
  a: number,
  b: number,
  c: number,
  wa: number,
  wb: number,
  wc: number,
  radius = 1,
): boolean {
  const water = mesh.water;
  if (!water) return false;
  const l =
    wa * (water[2 * a] as number) + wb * (water[2 * b] as number) + wc * (water[2 * c] as number);
  const d =
    wa * (vertexWaterDepth(mesh, a, radius) - (drops[a] as number)) +
    wb * (vertexWaterDepth(mesh, b, radius) - (drops[b] as number)) +
    wc * (vertexWaterDepth(mesh, c, radius) - (drops[c] as number));
  return l > 0 && d > 0;
}

/** Scratch for one vertex's seasonal temperatures. */
const T_SCRATCH = new Float32Array(4);
/** Scratch for one vertex's ribbon. */
const R_SCRATCH = new Float32Array(2);

/** [0, 1] -> 0..255 (rounded, clamped; NaN -> 0). */
export function quantizeUnit(x: number): number {
  const v = Math.round(x * 255);
  return v > 255 ? 255 : v > 0 ? v : 0;
}

/** C -> Int16 hundredths of a degree (rounded, clamped; NaN -> 0). */
export function quantizeTemperature(c: number): number {
  const v = Math.round(c * TEMPERATURE_SCALE);
  return v > 32767 ? 32767 : v < -32768 ? -32768 : v === v ? v : 0;
}

/**
 * Appends the skirt: for each side (v0, u1, v1, u0, walked counter-clockwise seen from outside so
 * that the side runs `a -> b` with the chunk interior on its left), `res` bottom vertices at
 * `edge * (|edge| - depth) / |edge|` (same normal and color as the edge vertex), and two triangles
 * per edge segment facing away from the chunk interior.
 */
function writeSkirt(
  res: number,
  depth: number,
  positions: Float32Array,
  normals: Float32Array,
  colors: Float32Array | undefined,
  temperatures: Int16Array | undefined,
  water: Float32Array | undefined,
  ribbon: Uint8Array | undefined,
  shore: Uint8Array | undefined,
  vegetation: Uint8Array | undefined,
  occlusion: Uint8Array | undefined,
  indices: Uint16Array | Uint32Array,
  firstIndex: number,
): void {
  const last = res - 1;
  // Grid index of the k-th vertex along each side, in counter-clockwise order.
  const sides: ((k: number) => number)[] = [
    (k) => k, // v0: (k, 0), u increasing
    (k) => k * res + last, // u1: (last, k), v increasing
    (k) => last * res + (last - k), // v1: (last - k, last), u decreasing
    (k) => (last - k) * res, // u0: (0, last - k), v decreasing
  ];
  let next = res * res;
  let w = firstIndex;
  for (const along of sides) {
    const base = next;
    for (let k = 0; k < res; k++) {
      const src = along(k) * 3;
      const dst = next * 3;
      const px = positions[src] as number;
      const py = positions[src + 1] as number;
      const pz = positions[src + 2] as number;
      const len = Math.hypot(px, py, pz);
      const s = len > depth ? (len - depth) / len : 0;
      positions[dst] = px * s;
      positions[dst + 1] = py * s;
      positions[dst + 2] = pz * s;
      normals[dst] = normals[src] as number;
      normals[dst + 1] = normals[src + 1] as number;
      normals[dst + 2] = normals[src + 2] as number;
      if (colors) {
        colors[dst] = colors[src] as number;
        colors[dst + 1] = colors[src + 1] as number;
        colors[dst + 2] = colors[src + 2] as number;
      }
      if (temperatures) {
        const ts = (src / 3) * 4;
        const td = next * 4;
        for (let c = 0; c < 4; c++) temperatures[td + c] = temperatures[ts + c] as number;
      }
      if (water) {
        const ws = (src / 3) * 2;
        water[next * 2] = water[ws] as number;
        water[next * 2 + 1] = water[ws + 1] as number;
      }
      if (ribbon) {
        const rs = (src / 3) * 2;
        ribbon[next * 2] = ribbon[rs] as number;
        ribbon[next * 2 + 1] = ribbon[rs + 1] as number;
      }
      if (shore) {
        const ss = (src / 3) * 2;
        shore[next * 2] = shore[ss] as number;
        shore[next * 2 + 1] = shore[ss + 1] as number;
      }
      if (vegetation) {
        const vs = (src / 3) * 2;
        vegetation[next * 2] = vegetation[vs] as number;
        vegetation[next * 2 + 1] = vegetation[vs + 1] as number;
      }
      if (occlusion) occlusion[next] = occlusion[src / 3] as number;
      next++;
    }
    for (let k = 0; k < last; k++) {
      const a = along(k); // top, start of the segment
      const b = along(k + 1); // top, end
      const a2 = base + k; // bottom under a
      const b2 = base + k + 1; // bottom under b
      // Interior is on the left of a -> b, so (a, a2, b2) / (a, b2, b) face outward (away from it).
      indices[w++] = a;
      indices[w++] = a2;
      indices[w++] = b2;
      indices[w++] = a;
      indices[w++] = b2;
      indices[w++] = b;
    }
  }
}

/**
 * Grid coordinate `index / last` of the way from `min` to `max`. Endpoints are returned exactly so
 * that edges shared with neighbouring chunks/faces land on identical cube points.
 */
function gridCoord(min: number, max: number, index: number, last: number): number {
  if (index === 0) return min;
  if (index === last) return max;
  return min + ((max - min) * index) / last;
}

/**
 * Grid coordinate for any index, also one step outside the chunk (-1 and `res`), with the same
 * arithmetic as {@link gridCoord} so that a ring vertex equals the neighbouring chunk's grid
 * vertex (exactly when `res - 1` is a power of two: all coordinates are then dyadic).
 */
function ringCoord(min: number, max: number, index: number, last: number): number {
  if (index >= 0 && index <= last) return gridCoord(min, max, index, last);
  return min + ((max - min) * index) / last;
}

/** Scratch cube point for {@link ringDirection}. */
const CUBE = [0, 0, 0];

/**
 * Unit direction of the face-local point (u, v), where one of u, v may lie one step beyond the
 * face (|u| > 1 or |v| > 1). Such a point is folded over the cube edge onto the neighbouring face
 * at the same distance from the edge, i.e. exactly that face's own grid point (the coordinate
 * that overshoots is clamped to +-1 and the face-normal coordinate shrinks by the overshoot), so
 * normals of vertices on cube edges see the same neighbours from both faces.
 */
function ringDirection(face: Face, u: number, v: number, out: number[]): void {
  const { normal: n, uAxis: a, vAxis: b } = faceBasis(face);
  CUBE[0] = n.x + u * a.x + v * b.x;
  CUBE[1] = n.y + u * a.y + v * b.y;
  CUBE[2] = n.z + u * a.z + v * b.z;
  if (Math.abs(u) > 1 || Math.abs(v) > 1) {
    const na = n.x !== 0 ? 0 : n.y !== 0 ? 1 : 2;
    for (let k = 0; k < 3; k++) {
      const c = CUBE[k] as number;
      if (k === na || !(Math.abs(c) > 1)) continue;
      const excess = Math.abs(c) - 1;
      CUBE[k] = c > 0 ? 1 : -1;
      const cn = CUBE[na] as number;
      CUBE[na] = cn > 0 ? 1 - excess : -(1 - excess);
    }
  }
  const s = cubeToSphere({ x: CUBE[0] as number, y: CUBE[1] as number, z: CUBE[2] as number });
  out[0] = s.x;
  out[1] = s.y;
  out[2] = s.z;
}

const RING_DIR = [0, 0, 0];

/** Fills the one-vertex ring of `ext` (grid positions with a border, Float64) with heights. */
function writeRing(
  face: Face,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  res: number,
  radius: number,
  heightFn: HeightFn,
  ext: Float64Array,
): void {
  const last = res - 1;
  const row = res + 2;
  const put = (i: number, j: number): void => {
    ringDirection(face, ringCoord(uMin, uMax, i, last), ringCoord(vMin, vMax, j, last), RING_DIR);
    const x = RING_DIR[0] as number;
    const y = RING_DIR[1] as number;
    const z = RING_DIR[2] as number;
    const r = radius + heightFn(x, y, z);
    const e = ((j + 1) * row + i + 1) * 3;
    ext[e] = x * r;
    ext[e + 1] = y * r;
    ext[e + 2] = z * r;
  };
  for (let k = 0; k < res; k++) {
    put(k, -1);
    put(k, res);
    put(-1, k);
    put(res, k);
  }
}

/**
 * Vertex normals (M3-10) as central differences of the grid itself: `(P[i+1] - P[i-1]) x (P[j+1]
 * - P[j-1])` over the ring-extended positions, so they are filtered to the chunk's vertex spacing
 * and agree with the drawn triangles instead of sampling sub-vertex detail (which aliased into
 * streaks at coarse lods). Seam vertices see the same four neighbours from both chunks (and,
 * through {@link ringDirection}, from both faces), so their normals are bit-identical; the 8
 * cube-corner vertices, which have only three distinct neighbours, use a direction-only tangent
 * frame instead ({@link cornerNormal}).
 */
function writeGridNormals(
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  res: number,
  radius: number,
  heightFn: HeightFn,
  ext: Float64Array,
  normals: Float32Array,
): void {
  const last = res - 1;
  const row = res + 2;
  const cornerStep = (uMax - uMin) / last;
  for (let j = 0; j < res; j++) {
    const onV = (j === 0 && vMin === -1) || (j === last && vMax === 1);
    for (let i = 0; i < res; i++) {
      const o = (j * res + i) * 3;
      const c = ((j + 1) * row + i + 1) * 3;
      const px = ext[c] as number;
      const py = ext[c + 1] as number;
      const pz = ext[c + 2] as number;
      if (onV && ((i === 0 && uMin === -1) || (i === last && uMax === 1))) {
        cornerNormal(px, py, pz, cornerStep, radius, heightFn, normals, o);
        continue;
      }
      const l = c - 3;
      const r = c + 3;
      const b = c - row * 3;
      const t = c + row * 3;
      const ax = (ext[r] as number) - (ext[l] as number);
      const ay = (ext[r + 1] as number) - (ext[l + 1] as number);
      const az = (ext[r + 2] as number) - (ext[l + 2] as number);
      const bx = (ext[t] as number) - (ext[b] as number);
      const by = (ext[t + 1] as number) - (ext[b + 1] as number);
      const bz = (ext[t + 2] as number) - (ext[b + 2] as number);
      writeUnitCross(ax, ay, az, bx, by, bz, px, py, pz, normals, o);
    }
  }
}

/** See {@link ChunkMeshOptions.curvatureShade}; cube-corner vertices are left unshaded. */
function writeCurvatureShade(
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  res: number,
  ext: Float64Array,
  colors: Float32Array,
  gain: number,
): void {
  const last = res - 1;
  const row = res + 2;
  const rad = (e: number): number =>
    Math.hypot(ext[e] as number, ext[e + 1] as number, ext[e + 2] as number);
  const dist = (a: number, b: number): number =>
    Math.hypot(
      (ext[a] as number) - (ext[b] as number),
      (ext[a + 1] as number) - (ext[b + 1] as number),
      (ext[a + 2] as number) - (ext[b + 2] as number),
    );
  for (let j = 0; j < res; j++) {
    const onV = (j === 0 && vMin === -1) || (j === last && vMax === 1);
    for (let i = 0; i < res; i++) {
      if (onV && ((i === 0 && uMin === -1) || (i === last && uMax === 1))) continue;
      const c = ((j + 1) * row + i + 1) * 3;
      const l = c - 3;
      const r = c + 3;
      const b = c - row * 3;
      const t = c + row * 3;
      // Pairs and sums are symmetric, so both sides of a seam get the same bits.
      const mean = (rad(l) + rad(r) + (rad(b) + rad(t))) / 4;
      const h = (dist(r, l) + dist(t, b)) / 4;
      if (!(h > 0)) continue;
      let k = (gain * (mean - rad(c))) / h;
      k =
        k > CURVATURE_SHADE_MAX
          ? CURVATURE_SHADE_MAX
          : k < -CURVATURE_SHADE_MAX
            ? -CURVATURE_SHADE_MAX
            : k;
      const o = (j * res + i) * 3;
      const f = 1 - k;
      colors[o] = (colors[o] as number) * f;
      colors[o + 1] = (colors[o + 1] as number) * f;
      colors[o + 2] = (colors[o + 2] as number) * f;
    }
  }
}

/** Writes normalize(a x b) to `out[o..o+2]`, or the direction of p if degenerate. */
function writeUnitCross(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  px: number,
  py: number,
  pz: number,
  out: Float32Array,
  o: number,
): void {
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  const ln = Math.hypot(nx, ny, nz);
  if (ln === 0 || !Number.isFinite(ln)) {
    const lp = Math.hypot(px, py, pz);
    out[o] = px / lp;
    out[o + 1] = py / lp;
    out[o + 2] = pz / lp;
    return;
  }
  out[o] = nx / ln;
  out[o + 1] = ny / ln;
  out[o + 2] = nz / ln;
}

/** Scratch points for {@link cornerNormal} (no per-vertex allocation). */
const P1 = [0, 0, 0];
const P2 = [0, 0, 0];
const P3 = [0, 0, 0];
const P4 = [0, 0, 0];

/**
 * Normal at a cube-corner vertex (position p): central differences `step` radians apart along a
 * tangent frame that depends only on the direction, so all three faces' chunks agree.
 */
function cornerNormal(
  px: number,
  py: number,
  pz: number,
  step: number,
  radius: number,
  heightFn: HeightFn,
  out: Float32Array,
  o: number,
): void {
  const lp = Math.hypot(px, py, pz);
  const x = px / lp;
  const y = py / lp;
  const z = pz / lp;
  // Tangent t1 = normalize(ref x d), ref = +Y unless d is near the poles, then +X.
  let t1x: number;
  let t1y: number;
  let t1z: number;
  if (Math.abs(y) < 0.9) {
    t1x = z;
    t1y = 0;
    t1z = -x;
  } else {
    t1x = 0;
    t1y = -z;
    t1z = y;
  }
  const l1 = Math.hypot(t1x, t1y, t1z);
  t1x /= l1;
  t1y /= l1;
  t1z /= l1;
  // t2 = d x t1; (t1, t2, d) is right-handed.
  const t2x = y * t1z - z * t1y;
  const t2y = z * t1x - x * t1z;
  const t2z = x * t1y - y * t1x;
  const sample = (sx: number, sy: number, sz: number, p: number[]): void => {
    const l = Math.hypot(sx, sy, sz);
    const nx = sx / l;
    const ny = sy / l;
    const nz = sz / l;
    const rr = radius + heightFn(nx, ny, nz);
    p[0] = nx * rr;
    p[1] = ny * rr;
    p[2] = nz * rr;
  };
  const e = step;
  sample(x + e * t1x, y + e * t1y, z + e * t1z, P1);
  sample(x - e * t1x, y - e * t1y, z - e * t1z, P2);
  sample(x + e * t2x, y + e * t2y, z + e * t2z, P3);
  sample(x - e * t2x, y - e * t2y, z - e * t2z, P4);
  writeUnitCross(
    (P1[0] as number) - (P2[0] as number),
    (P1[1] as number) - (P2[1] as number),
    (P1[2] as number) - (P2[2] as number),
    (P3[0] as number) - (P4[0] as number),
    (P3[1] as number) - (P4[1] as number),
    (P3[2] as number) - (P4[2] as number),
    px,
    py,
    pz,
    out,
    o,
  );
}
