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
 *   worker dies, the pool switches to `fallback(shared)` (the sync builder) when given.
 * - Reconfiguration (M2-04): `configure(update)` sends the shared-data update to every worker and
 *   starts a new epoch: results of jobs dispatched before it are dropped on arrival, and ready
 *   and failed results are cleared, so everything returned afterwards uses the new data.
 * - Terrain edits (M4-04): `setTerrainEdits(packed, affects)` also starts a new epoch, but only the
 *   jobs and results of the chunks it affects are dropped; the others stay valid.
 */

import { chunkKey, parseChunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkBuilder } from './chunkBuilder';
import {
  copySharedForTransfer,
  mergeChunkShared,
  type ChunkWorkerInit,
  type ChunkWorkerRequest,
  type ChunkWorkerResponse,
  type ChunkWorkerSharedData,
} from './chunkWorkerProtocol';
import type { ChunkMeshData } from './faceMesh';

/** A `postMessage`-like channel to one worker. */
export interface ChunkWorkerTransport {
  /**
   * Sends a request. `transfer` lists buffers to move rather than copy (`configure` transfers
   * per-worker copies of its field arrays, {@link copySharedForTransfer}).
   */
  post(msg: ChunkWorkerRequest, transfer?: ArrayBuffer[]): void;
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
  /**
   * Builder to switch to if every worker dies (e.g. the sync builder), given the current shared
   * data (`init.shared` merged with every `configure` update).
   */
  readonly fallback?: (shared: ChunkWorkerSharedData) => FallbackBuilder;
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
  /** Meshes the workers have returned (any epoch, including discarded ones). */
  readonly built: number;
  /** Mean build time inside the workers (ms) over {@link built}; 0 before the first. */
  readonly meanBuildMs: number;
}

/** A {@link ChunkBuilder} whose build inputs can change (map overlay, planet data). */
export interface ConfigurableChunkBuilder extends ChunkBuilder {
  /**
   * Merges `update` into the shared data. Every mesh `poll()` returns afterwards is built with the
   * new data; work in flight or ready from before is dropped. The caller re-requests chunks it
   * already has (e.g. `ChunkLod.invalidate()`).
   */
  configure(update: ChunkWorkerSharedData): void;
  /**
   * Replaces the terrain edits (M4-04, `packTerrainEdits`). Every mesh `poll()` returns afterwards
   * has them; only work on chunks for which `affects` is true is dropped. The caller re-requests
   * those it already has (`ChunkLod.invalidate(affects)`).
   */
  setTerrainEdits(packed: Float64Array, affects: (id: ChunkId) => boolean): void;
}

/** A builder that is recreated for a `configure`, but must take terrain edits if it is to show them. */
export type FallbackBuilder = ChunkBuilder &
  Partial<Pick<ConfigurableChunkBuilder, 'setTerrainEdits'>>;

/** A {@link ConfigurableChunkBuilder} with pool counters. */
export interface WorkerChunkBuilder extends ConfigurableChunkBuilder {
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
  /** Job tokens (`jobToken(epoch, key)`) posted and not yet answered, any epoch. */
  readonly jobs: Set<string>;
  alive: boolean;
}

const jobToken = (epoch: number, key: string): string => `${epoch}|${key}`;

/** Creates the worker-pool builder over `options.transports` and sends `init` to each. */
export function createWorkerChunkBuilder(options: WorkerChunkBuilderOptions): WorkerChunkBuilder {
  if (options.transports.length === 0) throw new RangeError('need at least one transport');
  const maxInFlight = Math.max(1, options.maxInFlightPerWorker ?? WORKER_MAX_IN_FLIGHT);
  const maxResults = Math.max(1, options.maxResultsPerPoll ?? WORKER_MAX_RESULTS_PER_POLL);
  const onError = options.onError ?? ((m: string) => console.error(`[chunk worker] ${m}`));

  /** Wanted ids, most urgent first, deduped. */
  let wanted: ChunkId[] = [];
  let wantedKeys = new Set<string>();
  /** Key -> the job whose result will be used: its worker and the epoch it was sent in. */
  const inFlight = new Map<string, { readonly slot: Slot; readonly epoch: number }>();
  let epoch = 0;
  let shared: ChunkWorkerSharedData = options.init.shared ?? {};
  const ready = new Map<string, ChunkMeshData>();
  const failed = new Set<string>();
  let discarded = 0;
  let builtCount = 0;
  let buildMsTotal = 0;
  let disposed = false;
  let fallback: FallbackBuilder | null = null;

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
      best.jobs.add(jobToken(epoch, key));
      inFlight.set(key, { slot: best, epoch });
      best.transport.post(
        epoch === 0 ? { type: 'build', key, id } : { type: 'build', key, id, epoch },
      );
    }
  };

  /** Frees the job's slot; returns false if its result was built from outdated data. */
  const finish = (slot: Slot, key: string, jobEpoch: number): boolean => {
    slot.jobs.delete(jobToken(jobEpoch, key));
    const job = inFlight.get(key);
    if (job?.slot !== slot || job.epoch !== jobEpoch) return false;
    inFlight.delete(key);
    return true;
  };

  const killSlot = (slot: Slot, reason: string): void => {
    if (!slot.alive) return;
    slot.alive = false;
    for (const key of inFlight.keys()) {
      if (inFlight.get(key)?.slot === slot) inFlight.delete(key); // re-dispatched to other workers
    }
    slot.jobs.clear();
    slot.transport.terminate();
    onError(`worker died: ${reason}`);
    if (slots.every((s) => !s.alive) && options.fallback) {
      fallback = options.fallback(shared);
      fallback.setWanted(wanted.filter((id) => !ready.has(chunkKey(id))));
    }
  };

  for (const slot of slots) {
    slot.transport.listen(
      (msg) => {
        if (disposed || !slot.alive) return;
        if (msg.type === 'built') {
          builtCount++;
          buildMsTotal += msg.ms;
          // Keep every current result until the next poll (the id may become wanted again).
          if (finish(slot, msg.key, msg.epoch)) ready.set(msg.key, msg.mesh);
          else discarded++;
        } else if (msg.key === null) {
          killSlot(slot, `init failed: ${msg.message}`);
        } else if (finish(slot, msg.key, msg.epoch ?? 0)) {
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
    configure(update) {
      if (disposed) return;
      shared = mergeChunkShared(shared, update);
      epoch++;
      inFlight.clear(); // old jobs stay counted in their slots until they answer
      ready.clear();
      failed.clear();
      for (const s of slots) {
        if (!s.alive) continue;
        // A copy per worker, transferred: ~2x cheaper on the main thread than structured
        // cloning the same arrays (M2-07 sends ~2.5 MiB of planet fields to every worker).
        const { shared: copy, transfer } = copySharedForTransfer(update);
        s.transport.post({ type: 'configure', epoch, shared: copy }, transfer);
      }
      if (fallback) {
        fallback.dispose();
        fallback = options.fallback ? options.fallback(shared) : null;
        fallback?.setWanted(wanted);
      }
      dispatch();
    },
    setTerrainEdits(packed, affects) {
      if (disposed) return;
      shared = mergeChunkShared(shared, { terrainEdits: packed });
      epoch++;
      for (const key of [...inFlight.keys(), ...ready.keys(), ...failed]) {
        if (!affects(parseChunkKey(key))) continue;
        inFlight.delete(key); // the old job stays counted in its slot until it answers
        ready.delete(key);
        failed.delete(key);
      }
      for (const s of slots) {
        if (s.alive) s.transport.post({ type: 'edits', terrainEdits: packed });
      }
      fallback?.setTerrainEdits?.(packed, affects);
      dispatch();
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
        built: builtCount,
        meanBuildMs: builtCount > 0 ? buildMsTotal / builtCount : 0,
      };
    },
  };
}
