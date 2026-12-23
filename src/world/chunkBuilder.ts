/**
 * The seam between LOD management and chunk generation (docs/ARCHITECTURE.md, "Chunk generation
 * pipeline"). The LOD manager tells a {@link ChunkBuilder} which chunks it is missing, most urgent
 * first, and collects finished meshes with `poll()`. This file has the synchronous builder (work
 * inside `poll()` under a per-frame budget; the fallback without workers, and for tests); the
 * worker pool is `workerChunkBuilder.ts` (M1-07). Pure, no three.js.
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkMeshData } from './faceMesh';

/** Produces chunk meshes asynchronously or within a per-call budget. */
export interface ChunkBuilder {
  /**
   * Replaces the queue with `ids`, most urgent first. Ids no longer wanted are dropped (work
   * already in flight may still be returned by `poll`, and the caller may cache or ignore it).
   */
  setWanted(ids: readonly ChunkId[]): void;
  /** Returns meshes finished since the last call (possibly none). */
  poll(): ChunkMeshData[];
  /** Releases resources (workers). */
  dispose(): void;
}

/** Budget for {@link createSyncChunkBuilder}. */
export interface SyncBuilderOptions {
  /** Max chunks built per `poll()`. Default 4. */
  readonly maxPerPoll?: number;
  /** Stop starting new chunks once this many ms have passed in a `poll()` (at least one is built). Default 6. */
  readonly budgetMs?: number;
  /** Clock in ms. Default `performance.now`. */
  readonly now?: () => number;
}

/** Default chunks per `poll()` for the synchronous builder. */
const SYNC_BUILD_MAX_PER_POLL = 4;
/** Default time budget (ms) per `poll()` for the synchronous builder. */
const SYNC_BUILD_BUDGET_MS = 6;

/**
 * Builds chunks on the calling thread inside `poll()`: in queue order, at least one per call when
 * the queue is not empty, then more while under `budgetMs` and `maxPerPoll`.
 */
export function createSyncChunkBuilder(
  build: (id: ChunkId) => ChunkMeshData,
  options: SyncBuilderOptions = {},
): ChunkBuilder {
  const maxPerPoll = options.maxPerPoll ?? SYNC_BUILD_MAX_PER_POLL;
  const budgetMs = options.budgetMs ?? SYNC_BUILD_BUDGET_MS;
  // eslint-disable-next-line no-restricted-globals -- how much is built per call, never what
  const now = options.now ?? (() => performance.now());
  let queue: ChunkId[] = [];
  return {
    setWanted(ids) {
      const seen = new Set<string>();
      queue = [];
      for (const id of ids) {
        const k = chunkKey(id);
        if (seen.has(k)) continue;
        seen.add(k);
        queue.push(id);
      }
    },
    poll() {
      const out: ChunkMeshData[] = [];
      const start = now();
      while (queue.length > 0 && out.length < maxPerPoll) {
        if (out.length > 0 && now() - start >= budgetMs) break;
        out.push(build(queue.shift() as ChunkId));
      }
      return out;
    },
    dispose() {
      queue = [];
    },
  };
}
