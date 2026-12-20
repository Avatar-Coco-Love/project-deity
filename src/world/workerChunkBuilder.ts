/**
 * Worker-pool {@link ChunkBuilder} (M1-07). Pure scheduling logic over an abstract
 * {@link ChunkWorkerTransport}, so the pool is unit-tested with an in-process fake; the real
 * transport (`new Worker(...)`) lives in `src/workers/chunkWorkerClient.ts`. No three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 *
 * - Priority: jobs are dispatched in `setWanted` order (the LOD manager's order: roots, then coarse
 *   to fine, then larger screen-space error). Nothing is queued inside the workers beyond
 *   `maxInFlightPerWorker` jobs each, so a new `setWanted` re-prioritises everything not started.
 * - Cancellation: ids dropped from the wanted list are never dispatched; jobs already in flight
 *   finish, and their result is discarded at the next `poll()` if the id is still unwanted.
 * - Upload cap: `poll()` returns at most `maxResultsPerPoll` meshes (wanted ones, in priority
 *   order); the rest wait for the next frame.
 * - Failure: a job error marks that chunk failed (never retried, reported via `onError`); if every
 *   worker dies, the pool switches to `fallback()` (the sync builder) when given.
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkBuilder } from './chunkBuilder';
import type {
  ChunkWorkerInit,
  ChunkWorkerRequest,
  ChunkWorkerResponse,
} from './chunkWorkerProtocol';
import type { ChunkMeshData } from './faceMesh';

/** A `postMessage`-like channel to one worker. */
export interface ChunkWorkerTransport {
  /** Sends a request (requests carry no transferables). */
  post(msg: ChunkWorkerRequest): void;
  /**
   * Registers the receivers: `onMessage` for protocol responses, `onFatal` when the worker itself
   * failed (script load or uncaught error) and will produce nothing more.
   */
  listen(onMessage: (msg: ChunkWorkerResponse) => void, onFatal: (reason: string) => void): void;
  /** Stops the worker; no more messages are delivered. */
  terminate(): void;
}

/** Options for {@link createWorkerChunkBuilder}. */
export interface WorkerChunkBuilderOptions {
  /** One transport per worker (at least one). */
  readonly transports: readonly ChunkWorkerTransport[];
  /** Sent to every worker first. */
  readonly init: ChunkWorkerInit;
  /** Jobs per worker at once. Default {@link WORKER_MAX_IN_FLIGHT}. */
  readonly maxInFlightPerWorker?: number;
  /** Meshes returned per `poll()` (the per-frame upload cap). Default {@link WORKER_MAX_RESULTS_PER_POLL}. */
  readonly maxResultsPerPoll?: number;
  /** Builder to switch to if every worker dies (e.g. the sync builder). */
  readonly fallback?: () => ChunkBuilder;
  /** Called for each failed job or dead worker. Default: `console.error`. */
  readonly onError?: (message: string) => void;
}

/** Counters for tests and the perf HUD. */
export interface WorkerChunkBuilderStats {
  readonly workers: number;
  /** Jobs posted and not yet answered. */
  readonly inFlight: number;
  /** Finished meshes waiting for `poll()`. */
  readonly ready: number;
  /** Wanted ids not yet dispatched. */
  readonly queued: number;
  /** Results discarded because their chunk was no longer wanted. */
  readonly discarded: number;
  /** Chunks whose build failed. */
  readonly failed: number;
  /** True once the pool switched to the fallback builder. */
  readonly usingFallback: boolean;
}

/** A {@link ChunkBuilder} with pool counters. */
export interface WorkerChunkBuilder extends ChunkBuilder {
  readonly stats: WorkerChunkBuilderStats;
}

/** Default jobs in flight per worker: one building, one waiting, so a worker never idles. */
export const WORKER_MAX_IN_FLIGHT = 2;
/** Default meshes handed to the LOD manager per `poll()` (per frame). */
export const WORKER_MAX_RESULTS_PER_POLL = 6;
/** Pool size limits for {@link chunkWorkerCount}. */
export const MIN_CHUNK_WORKERS = 1;
export const MAX_CHUNK_WORKERS = 4;

/**
 * Pool size: `hardwareConcurrency - 1` (leave a core for the main thread), clamped to
 * [{@link MIN_CHUNK_WORKERS}, {@link MAX_CHUNK_WORKERS}]; 1 when unknown.
 */
export function chunkWorkerCount(
  hardwareConcurrency: number | undefined,
  max = MAX_CHUNK_WORKERS,
): number {
  const hc =
    hardwareConcurrency !== undefined && Number.isFinite(hardwareConcurrency)
      ? Math.floor(hardwareConcurrency)
      : 2;
  return Math.max(MIN_CHUNK_WORKERS, Math.min(max, hc - 1));
}

interface Slot {
  readonly transport: ChunkWorkerTransport;
  readonly jobs: Set<string>;
  alive: boolean;
}

/** Creates the worker-pool builder over `options.transports` and sends `init` to each. */
export function createWorkerChunkBuilder(options: WorkerChunkBuilderOptions): WorkerChunkBuilder {
  if (options.transports.length === 0) throw new RangeError('need at least one transport');
  const maxInFlight = Math.max(1, options.maxInFlightPerWorker ?? WORKER_MAX_IN_FLIGHT);
  const maxResults = Math.max(1, options.maxResultsPerPoll ?? WORKER_MAX_RESULTS_PER_POLL);
  const onError = options.onError ?? ((m: string) => console.error(`[chunk worker] ${m}`));

  /** Wanted ids, most urgent first, deduped. */
  let wanted: ChunkId[] = [];
  let wantedKeys = new Set<string>();
  /** Key -> slot building it. */
  const inFlight = new Map<string, Slot>();
  const ready = new Map<string, ChunkMeshData>();
  const failed = new Set<string>();
  let discarded = 0;
  let disposed = false;
  let fallback: ChunkBuilder | null = null;

  const slots: Slot[] = options.transports.map((transport) => ({
    transport,
    jobs: new Set<string>(),
    alive: true,
  }));

  /** Posts wanted, not-yet-started jobs to the least busy live workers, in priority order. */
  const dispatch = (): void => {
    if (disposed || fallback) return;
    for (const id of wanted) {
      const key = chunkKey(id);
      if (inFlight.has(key) || ready.has(key) || failed.has(key)) continue;
      let best: Slot | null = null;
      for (const s of slots) {
        if (s.alive && s.jobs.size < maxInFlight && (!best || s.jobs.size < best.jobs.size)) {
          best = s;
        }
      }
      if (!best) return; // every worker is full
      best.jobs.add(key);
      inFlight.set(key, best);
      best.transport.post({ type: 'build', key, id });
    }
  };

  const finish = (slot: Slot, key: string): void => {
    slot.jobs.delete(key);
    if (inFlight.get(key) === slot) inFlight.delete(key);
  };

  const killSlot = (slot: Slot, reason: string): void => {
    if (!slot.alive) return;
    slot.alive = false;
    for (const key of slot.jobs) inFlight.delete(key); // re-dispatched to other workers
    slot.jobs.clear();
    slot.transport.terminate();
    onError(`worker died: ${reason}`);
    if (slots.every((s) => !s.alive) && options.fallback) {
      fallback = options.fallback();
      fallback.setWanted(wanted.filter((id) => !ready.has(chunkKey(id))));
    }
  };

  for (const slot of slots) {
    slot.transport.listen(
      (msg) => {
        if (disposed || !slot.alive) return;
        if (msg.type === 'built') {
          finish(slot, msg.key);
          // Keep every result until the next poll (the id may become wanted again before then).
          ready.set(msg.key, msg.mesh);
        } else if (msg.key === null) {
          killSlot(slot, `init failed: ${msg.message}`);
        } else {
          finish(slot, msg.key);
          failed.add(msg.key);
          onError(`chunk ${msg.key}: ${msg.message}`);
        }
        dispatch();
      },
      (reason) => {
        if (disposed) return;
        killSlot(slot, reason);
        dispatch();
      },
    );
    slot.transport.post(options.init);
  }

  return {
    setWanted(ids) {
      if (disposed) return;
      const keys = new Set<string>();
      const list: ChunkId[] = [];
      for (const id of ids) {
        const k = chunkKey(id);
        if (keys.has(k)) continue;
        keys.add(k);
        list.push(id);
      }
      wanted = list;
      wantedKeys = keys;
      if (fallback) fallback.setWanted(list.filter((id) => !ready.has(chunkKey(id))));
      else dispatch();
    },
    poll() {
      if (disposed) return [];
      const out: ChunkMeshData[] = [];
      for (const id of wanted) {
        if (out.length >= maxResults) break;
        const key = chunkKey(id);
        const mesh = ready.get(key);
        if (mesh) {
          ready.delete(key);
          out.push(mesh);
        }
      }
      if (out.length > 0) {
        // Delivered chunks are no longer wanted (the caller has them), so they are not rebuilt
        // before the next setWanted.
        for (const m of out) wantedKeys.delete(chunkKey(m.id));
        wanted = wanted.filter((id) => wantedKeys.has(chunkKey(id)));
      }
      // Drop results nobody wants any more (the camera moved on while they were being built).
      for (const key of ready.keys()) {
        if (!wantedKeys.has(key)) {
          ready.delete(key);
          discarded++;
        }
      }
      if (fallback) {
        const more = fallback.poll();
        for (const m of more) out.push(m);
        return out;
      }
      dispatch();
      return out;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of slots) {
        if (s.alive) s.transport.terminate();
        s.alive = false;
        s.jobs.clear();
      }
      inFlight.clear();
      ready.clear();
      wanted = [];
      wantedKeys = new Set();
      fallback?.dispose();
      fallback = null;
    },
    get stats(): WorkerChunkBuilderStats {
      let queued = 0;
      for (const id of wanted) {
        const k = chunkKey(id);
        if (!inFlight.has(k) && !ready.has(k) && !failed.has(k)) queued++;
      }
      return {
        workers: slots.filter((s) => s.alive).length,
        inFlight: inFlight.size,
        ready: ready.size,
        queued,
        discarded,
        failed: failed.size,
        usingFallback: fallback !== null,
      };
    },
  };
}
