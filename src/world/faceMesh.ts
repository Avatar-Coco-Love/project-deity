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
import { faceUvToSphere } from '../shared/cubeSphere';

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
 * {@link HeightFn}: a radial offset from the radius) and the flow (0 still water, 1 river) for a
 * unit direction into `out[offset..offset+1]`. Like {@link HeightFn} it must depend only on the
 * direction. Called after the colour hook and before the temperature hook.
 */
export type WaterFn = (x: number, y: number, z: number, out: Float32Array, offset: number) => void;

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
}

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
   * the vertex where it is dry) and flow (0 lake, 1 river), 2 floats; present only when a
   * `waterFn` was given. 8 bytes per vertex.
   */
  readonly water?: Float32Array;
  /**
   * Triangle list, CCW from outside. Uint16 when the vertex count allows it. With a skirt, the
   * grid triangles come first ({@link chunkIndexCount}), then {@link skirtIndexCount}.
   */
  readonly indices: Uint16Array | Uint32Array;
}

/** Angular step (radians) for finite-difference normals when a height function is used. */
const NORMAL_EPS = 1e-4;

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
  const last = res - 1;
  const normal = [0, 0, 0];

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
      // Color before the normal samples, so a terrain can reuse the elevation it just computed.
      if (colorFn) colorFn(d.x, d.y, d.z, colors as Float32Array, o);
      if (waterFn) waterFn(d.x, d.y, d.z, water as Float32Array, (j * res + i) * 2);
      if (temperatureFn) {
        temperatureFn(d.x, d.y, d.z, T_SCRATCH, 0);
        const t = (j * res + i) * 4;
        for (let k = 0; k < 4; k++) {
          (temperatures as Int16Array)[t + k] = quantizeTemperature(T_SCRATCH[k] as number);
        }
      }
      if (heightFn) {
        surfaceNormal(d.x, d.y, d.z, r, radius, heightFn, normal);
        normals[o] = normal[0] as number;
        normals[o + 1] = normal[1] as number;
        normals[o + 2] = normal[2] as number;
      } else {
        normals[o] = d.x;
        normals[o + 1] = d.y;
        normals[o + 2] = d.z;
      }
    }
  }

  const indexCount = chunkIndexCount(res) + (skirt ? skirtIndexCount(res) : 0);
  const indices =
    vertexCount <= 0x10000 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let k = 0;
  for (let j = 0; j < last; j++) {
    for (let i = 0; i < last; i++) {
      const a = j * res + i; // (u0, v0)
      const b = a + 1; // (u1, v0)
      const c = a + res; // (u0, v1)
      const e = c + 1; // (u1, v1)
      // uAxis x vAxis = outward normal, so (a, b, e) and (a, e, c) are CCW from outside.
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = e;
      indices[k++] = a;
      indices[k++] = e;
      indices[k++] = c;
    }
  }

  if (skirt) {
    writeSkirt(res, skirtDepth, positions, normals, colors, temperatures, water, indices, k);
  }

  return {
    id,
    resolution: res,
    positions,
    normals,
    ...(colors ? { colors } : {}),
    ...(temperatures ? { temperatures } : {}),
    ...(water ? { water } : {}),
    indices,
  };
}

/** Scratch for one vertex's seasonal temperatures. */
const T_SCRATCH = new Float32Array(4);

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

/** Scratch points for {@link surfaceNormal} (no per-vertex allocation). */
const P1 = [0, 0, 0];
const P2 = [0, 0, 0];

/**
 * Outward unit normal of the displaced surface at unit direction (x, y, z), by forward
 * differences over a tangent frame that depends only on the direction (seam-consistent). `r` is
 * the already-computed displaced radius at the direction itself, so only two extra height samples
 * are needed per vertex. Writes into `out`.
 */
function surfaceNormal(
  x: number,
  y: number,
  z: number,
  r: number,
  radius: number,
  heightFn: HeightFn,
  out: number[],
): void {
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
  // t2 = d x t1 (unit, since d and t1 are orthonormal); (t1, t2, d) is right-handed.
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
  const e = NORMAL_EPS;
  sample(x + e * t1x, y + e * t1y, z + e * t1z, P1);
  sample(x + e * t2x, y + e * t2y, z + e * t2z, P2);
  const ax = (P1[0] as number) - x * r;
  const ay = (P1[1] as number) - y * r;
  const az = (P1[2] as number) - z * r;
  const bx = (P2[0] as number) - x * r;
  const by = (P2[1] as number) - y * r;
  const bz = (P2[2] as number) - z * r;
  // a x b points along t1 x t2 = d (outward) for a gently displaced surface.
  let nx = ay * bz - az * by;
  let ny = az * bx - ax * bz;
  let nz = ax * by - ay * bx;
  const ln = Math.hypot(nx, ny, nz);
  if (ln === 0 || !Number.isFinite(ln)) {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return;
  }
  nx /= ln;
  ny /= ln;
  nz /= ln;
  out[0] = nx;
  out[1] = ny;
  out[2] = nz;
}
