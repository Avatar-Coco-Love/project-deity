/**
 * Chunk addressing on the cube-sphere (the `chunkId` of `WorldGenerator.generateChunk`).
 *
 * Each face is a quadtree. At `lod` L the face is split into 2^L x 2^L chunks; `x` indexes along
 * the face's u axis and `y` along its v axis, both in [0, 2^L). lod 0 is the whole face.
 * Chunk (x, y) covers u in [-1 + x*s, -1 + (x+1)*s] and v likewise, with s = 2 / 2^L.
 */

import { FACES, type Face } from './cubeSphere';

/** Largest supported lod (2^24 chunks per side keeps indices exact and keys short). */
export const MAX_CHUNK_LOD = 24;

/** Address of one chunk. Plain JSON-serializable data. */
export interface ChunkId {
  readonly face: Face;
  readonly lod: number;
  readonly x: number;
  readonly y: number;
}

/** Face-local uv rectangle covered by a chunk. */
export interface UvBounds {
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
}

/** True if `id` is a well-formed chunk address. */
export function isValidChunkId(id: ChunkId): boolean {
  const { face, lod, x, y } = id;
  if (!FACES.includes(face)) return false;
  if (!Number.isInteger(lod) || lod < 0 || lod > MAX_CHUNK_LOD) return false;
  const n = 2 ** lod;
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < n && y < n;
}

/** Stable string key, `"face/lod/x/y"`, for maps and caches. Throws on an invalid id. */
export function chunkKey(id: ChunkId): string {
  if (!isValidChunkId(id)) throw new RangeError(`Invalid ChunkId: ${JSON.stringify(id)}`);
  return `${id.face}/${id.lod}/${id.x}/${id.y}`;
}

/** Inverse of {@link chunkKey}. Throws on malformed keys. */
export function parseChunkKey(key: string): ChunkId {
  const m = /^(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(key);
  if (!m) throw new RangeError(`Invalid chunk key: ${key}`);
  const id = { face: Number(m[1]) as Face, lod: Number(m[2]), x: Number(m[3]), y: Number(m[4]) };
  if (!isValidChunkId(id)) throw new RangeError(`Invalid chunk key: ${key}`);
  return id;
}

/** Face-local uv rectangle of a chunk. Neighbouring chunks share edges exactly. */
export function chunkUvBounds(id: ChunkId): UvBounds {
  const s = 2 / 2 ** id.lod;
  return {
    uMin: -1 + id.x * s,
    uMax: -1 + (id.x + 1) * s,
    vMin: -1 + id.y * s,
    vMax: -1 + (id.y + 1) * s,
  };
}
