/**
 * Message protocol between the main thread and the chunk workers (M1-07), plus the worker-side
 * message handler. The handler is a plain function over a `post` callback so it is unit-tested
 * in-process; `src/workers/chunkWorker.ts` only wires it to `self`. Pure, no three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkMeshData } from './faceMesh';
import { createTerrainChunkBuild, type TerrainChunkConfig } from './terrainChunk';

/**
 * One-time data every chunk worker needs besides the terrain config. Empty until M2-07, when it
 * carries the generated `PlanetData` (elevation correction, rivers, lakes) produced by the planet
 * worker; its typed arrays should then be transferred once per worker (or shared via
 * `SharedArrayBuffer` where available), never per chunk.
 */
export type ChunkWorkerSharedData = Readonly<Record<string, never>>;

/** First message to every worker: builds the terrain once. */
export interface ChunkWorkerInit {
  readonly type: 'init';
  readonly config: TerrainChunkConfig;
  /** The M2-07 seam for planet-scale data (see {@link ChunkWorkerSharedData}). */
  readonly shared?: ChunkWorkerSharedData;
}

/** Build one chunk. `key` is `chunkKey(id)` and identifies the job. */
export interface ChunkWorkerBuild {
  readonly type: 'build';
  readonly key: string;
  readonly id: ChunkId;
}

/** Main thread -> worker. */
export type ChunkWorkerRequest = ChunkWorkerInit | ChunkWorkerBuild;

/** A finished chunk; its buffers were transferred (zero-copy). */
export interface ChunkWorkerBuilt {
  readonly type: 'built';
  readonly key: string;
  readonly mesh: ChunkMeshData;
  /** Build time inside the worker (ms), for stats. */
  readonly ms: number;
}

/** A job failed (bad id, or a build before init). Fatal worker errors use the transport instead. */
export interface ChunkWorkerError {
  readonly type: 'error';
  /** The failed job, or null for an init failure. */
  readonly key: string | null;
  readonly message: string;
}

/** Worker -> main thread. */
export type ChunkWorkerResponse = ChunkWorkerBuilt | ChunkWorkerError;

/** How a handler sends a message back (`self.postMessage(msg, { transfer })` in a worker). */
export type ChunkWorkerPost = (msg: ChunkWorkerResponse, transfer: ArrayBuffer[]) => void;

/** The typed-array buffers of a mesh, for the transfer list. */
export function meshTransferables(mesh: ChunkMeshData): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const a of [mesh.positions, mesh.normals, mesh.colors, mesh.indices]) {
    if (a && a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  }
  return out;
}

/**
 * Creates the worker-side handler: `init` builds the terrain from the seed once; each `build`
 * posts back the mesh with its buffers in the transfer list. Never throws; failures are posted
 * as {@link ChunkWorkerError}.
 */
export function createChunkWorkerHandler(
  post: ChunkWorkerPost,
  now: () => number = () => performance.now(),
): (msg: ChunkWorkerRequest) => void {
  let build: ((id: ChunkId) => ChunkMeshData) | null = null;
  return (msg) => {
    switch (msg.type) {
      case 'init':
        try {
          build = createTerrainChunkBuild(msg.config);
        } catch (e) {
          post({ type: 'error', key: null, message: String(e) }, []);
        }
        return;
      case 'build': {
        if (!build) {
          post({ type: 'error', key: msg.key, message: 'build before init' }, []);
          return;
        }
        try {
          const t0 = now();
          const mesh = build(msg.id);
          if (chunkKey(mesh.id) !== msg.key) throw new Error(`key mismatch for ${msg.key}`);
          post({ type: 'built', key: msg.key, mesh, ms: now() - t0 }, meshTransferables(mesh));
        } catch (e) {
          post({ type: 'error', key: msg.key, message: String(e) }, []);
        }
        return;
      }
      default:
        // Unknown messages are ignored (the main thread only sends the types above).
        return;
    }
  };
}
