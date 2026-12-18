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

/** Options for {@link buildChunkMesh}. */
export interface ChunkMeshOptions {
  /** Vertices per side, >= 2. Default {@link DEFAULT_CHUNK_RESOLUTION}. */
  readonly resolution?: number;
  /** Planet radius in world units. Default 1. */
  readonly radius?: number;
  /** Terrain height hook. Default: flat sphere (normals are then the exact sphere directions). */
  readonly heightFn?: HeightFn;
}

/** Mesh buffers for one chunk. Plain data, transferable to/from workers. */
export interface ChunkMeshData {
  readonly id: ChunkId;
  readonly resolution: number;
  /** xyz per vertex, world units, planet-centered. */
  readonly positions: Float32Array;
  /** Unit xyz per vertex, pointing outward. */
  readonly normals: Float32Array;
  /** Triangle list, CCW from outside. Uint16 when the vertex count allows it. */
  readonly indices: Uint16Array | Uint32Array;
}

/** Angular step (radians) for finite-difference normals when a height function is used. */
const NORMAL_EPS = 1e-4;

/** Number of triangle indices for a chunk of the given resolution. */
export function chunkIndexCount(resolution: number): number {
  return (resolution - 1) * (resolution - 1) * 6;
}

/** Builds the vertex and index buffers of one chunk. Throws on an invalid id or resolution. */
export function buildChunkMesh(id: ChunkId, options: ChunkMeshOptions = {}): ChunkMeshData {
  const res = options.resolution ?? DEFAULT_CHUNK_RESOLUTION;
  const radius = options.radius ?? 1;
  const heightFn = options.heightFn;
  if (!isValidChunkId(id)) throw new RangeError(`Invalid ChunkId: ${JSON.stringify(id)}`);
  if (!Number.isInteger(res) || res < 2) {
    throw new RangeError(`resolution must be an integer >= 2, got ${res}`);
  }
  if (!(radius > 0)) throw new RangeError(`radius must be > 0, got ${radius}`);

  const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
  const vertexCount = res * res;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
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
      if (heightFn) {
        surfaceNormal(d.x, d.y, d.z, radius, heightFn, normal);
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

  const indices =
    vertexCount <= 0x10000
      ? new Uint16Array(chunkIndexCount(res))
      : new Uint32Array(chunkIndexCount(res));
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

  return { id, resolution: res, positions, normals, indices };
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
 * Outward unit normal of the displaced surface at unit direction (x, y, z), by central
 * differences over a tangent frame that depends only on the direction (seam-consistent).
 * Writes into `out`.
 */
function surfaceNormal(
  x: number,
  y: number,
  z: number,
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
    const r = radius + heightFn(nx, ny, nz);
    p[0] = nx * r;
    p[1] = ny * r;
    p[2] = nz * r;
  };
  const e = NORMAL_EPS;
  const p1 = [0, 0, 0];
  const p2 = [0, 0, 0];
  const p3 = [0, 0, 0];
  const p4 = [0, 0, 0];
  sample(x + e * t1x, y + e * t1y, z + e * t1z, p1);
  sample(x - e * t1x, y - e * t1y, z - e * t1z, p2);
  sample(x + e * t2x, y + e * t2y, z + e * t2z, p3);
  sample(x - e * t2x, y - e * t2y, z - e * t2z, p4);
  const ax = (p1[0] as number) - (p2[0] as number);
  const ay = (p1[1] as number) - (p2[1] as number);
  const az = (p1[2] as number) - (p2[2] as number);
  const bx = (p3[0] as number) - (p4[0] as number);
  const by = (p3[1] as number) - (p4[1] as number);
  const bz = (p3[2] as number) - (p4[2] as number);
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
