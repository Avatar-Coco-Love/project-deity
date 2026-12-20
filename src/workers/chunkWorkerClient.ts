/**
 * Main-thread side of the chunk workers (M1-07): spawns the pool and picks the builder. The
 * scheduling logic is pure and lives in `world/workerChunkBuilder.ts`; this file holds the only
 * code that touches `Worker`. See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import { createSyncChunkBuilder, type ChunkBuilder } from '../world/chunkBuilder';
import type { ChunkWorkerResponse, ChunkWorkerSharedData } from '../world/chunkWorkerProtocol';
import { createTerrainChunkBuild, type TerrainChunkConfig } from '../world/terrainChunk';
import type { Terrain } from '../world/terrain';
import {
  chunkWorkerCount,
  createWorkerChunkBuilder,
  type ChunkWorkerTransport,
} from '../world/workerChunkBuilder';

/** Wraps one module worker running `chunkWorker.ts` as a {@link ChunkWorkerTransport}. */
export function createChunkWorkerTransport(): ChunkWorkerTransport {
  const worker = new Worker(new URL('./chunkWorker.ts', import.meta.url), {
    type: 'module',
    name: 'chunk-worker',
  });
  return {
    post(msg) {
      worker.postMessage(msg);
    },
    listen(onMessage, onFatal) {
      worker.onmessage = (e: MessageEvent<ChunkWorkerResponse>) => onMessage(e.data);
      worker.onerror = (e: ErrorEvent) => {
        e.preventDefault();
        onFatal(e.message || 'worker error');
      };
      worker.onmessageerror = () => onFatal('message could not be deserialized');
    },
    terminate() {
      worker.terminate();
    },
  };
}

/** Options for {@link createTerrainChunkBuilder}. */
export interface TerrainChunkBuilderOptions {
  /** Pool size. Default {@link chunkWorkerCount}(`navigator.hardwareConcurrency`). 0 = no workers. */
  readonly workers?: number;
  readonly maxInFlightPerWorker?: number;
  readonly maxResultsPerPoll?: number;
  /** Terrain for the main-thread fallback (avoids creating it twice). */
  readonly terrain?: Terrain;
  /** One-time data for every worker (the M2-07 `PlanetData` seam). */
  readonly shared?: ChunkWorkerSharedData;
}

/**
 * The terrain chunk builder for a planet: a worker pool when `Worker` exists (falling back to the
 * main-thread builder if every worker dies), else the synchronous builder.
 */
export function createTerrainChunkBuilder(
  config: TerrainChunkConfig,
  options: TerrainChunkBuilderOptions = {},
): ChunkBuilder {
  const sync = (): ChunkBuilder =>
    createSyncChunkBuilder(createTerrainChunkBuild(config, options.terrain));
  const count =
    options.workers ??
    chunkWorkerCount(typeof navigator === 'undefined' ? undefined : navigator.hardwareConcurrency);
  if (typeof Worker === 'undefined' || count <= 0) return sync();
  const transports: ChunkWorkerTransport[] = [];
  try {
    for (let i = 0; i < count; i++) transports.push(createChunkWorkerTransport());
  } catch (e) {
    for (const t of transports) t.terminate();
    console.error('[chunk worker] could not start workers, building on the main thread', e);
    return sync();
  }
  return createWorkerChunkBuilder({
    transports,
    init: { type: 'init', config, ...(options.shared ? { shared: options.shared } : {}) },
    ...(options.maxInFlightPerWorker !== undefined
      ? { maxInFlightPerWorker: options.maxInFlightPerWorker }
      : {}),
    ...(options.maxResultsPerPoll !== undefined
      ? { maxResultsPerPoll: options.maxResultsPerPoll }
      : {}),
    fallback: sync,
  });
}

/**
 * Reads `?workers=N` (debug/perf toggle; `0` = main-thread builder). Returns undefined when absent
 * or not a small non-negative integer.
 */
export function parseChunkWorkers(search: string): number | undefined {
  const raw = new URLSearchParams(search).get('workers');
  if (raw === null || !/^\d{1,2}$/.test(raw)) return undefined;
  return Number(raw);
}
