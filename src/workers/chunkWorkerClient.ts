/**
 * Main-thread side of the chunk workers (M1-07): spawns the pool and picks the builder. The
 * scheduling logic is pure and lives in `world/workerChunkBuilder.ts`; this file holds the only
 * code that touches `Worker`. See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import type { ChunkId } from '../shared/chunk';
import { createSyncChunkBuilder } from '../world/chunkBuilder';
import {
  mergeChunkShared,
  resolveChunkShared,
  type ChunkWorkerResponse,
  type ChunkWorkerSharedData,
} from '../world/chunkWorkerProtocol';
import type { ChunkMeshData } from '../world/faceMesh';
import type { PlanetGrid } from '../world/planetGrid';
import { createTerrain, type Terrain } from '../world/terrain';
import { createTerrainEditField, unpackTerrainEdits } from '../world/terrainEdits';
import { createTerrainChunkBuild, type TerrainChunkConfig } from '../world/terrainChunk';
import {
  chunkWorkerCount,
  createWorkerChunkBuilder,
  type ChunkWorkerTransport,
  type ConfigurableChunkBuilder,
} from '../world/workerChunkBuilder';

/** Wraps one module worker running `chunkWorker.ts` as a {@link ChunkWorkerTransport}. */
export function createChunkWorkerTransport(): ChunkWorkerTransport {
  const worker = new Worker(new URL('./chunkWorker.ts', import.meta.url), {
    type: 'module',
    name: 'chunk-worker',
  });
  return {
    post(msg, transfer) {
      worker.postMessage(msg, transfer ?? []);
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
  /** Initial shared data for every worker (the planet-data seam; later updates: `configure`). */
  readonly shared?: ChunkWorkerSharedData;
  /**
   * The main thread's planet grid for the synchronous builder (e.g. the planet view's grid), so
   * it never rebuilds one on the main thread. When it returns null or a grid of another size,
   * field overlays fall back to biome colors there.
   */
  readonly planetGrid?: () => PlanetGrid | null;
}

/**
 * Main-thread {@link ConfigurableChunkBuilder} (no workers, or the pool's fallback): builds inside
 * `poll()` under the sync budget; `configure` swaps the build function immediately.
 */
export function createConfigurableSyncBuilder(
  config: TerrainChunkConfig,
  shared: ChunkWorkerSharedData = {},
  terrain: Terrain = createTerrain(config.seed),
  planetGrid: () => PlanetGrid | null = () => null,
): ConfigurableChunkBuilder {
  let current = shared;
  const terrainEdits = createTerrainEditField();
  const setEdits = (packed: Float64Array | undefined): void => {
    if (packed) terrainEdits.set(unpackTerrainEdits(packed));
  };
  setEdits(shared.terrainEdits);
  const makeBuild = (): ((id: ChunkId) => ChunkMeshData) => {
    const grid = planetGrid();
    const extras = resolveChunkShared(current, grid, () => null, { terrain, seed: config.seed });
    return createTerrainChunkBuild(config, terrain, { ...extras, terrainEdits });
  };
  let build = makeBuild();
  const inner = createSyncChunkBuilder((id) => build(id));
  return {
    setWanted: (ids) => inner.setWanted(ids),
    poll: () => inner.poll(),
    dispose: () => inner.dispose(),
    configure(update) {
      current = mergeChunkShared(current, update);
      setEdits(update.terrainEdits);
      build = makeBuild();
    },
    // Nothing is in flight between two calls of `poll()`, so nothing has to be dropped.
    setTerrainEdits: setEdits,
  };
}

/**
 * The terrain chunk builder for a planet: a worker pool when `Worker` exists (falling back to the
 * main-thread builder if every worker dies), else the synchronous builder.
 */
export function createTerrainChunkBuilder(
  config: TerrainChunkConfig,
  options: TerrainChunkBuilderOptions = {},
): ConfigurableChunkBuilder {
  let terrain = options.terrain;
  const sync = (shared: ChunkWorkerSharedData = options.shared ?? {}): ConfigurableChunkBuilder => {
    terrain ??= createTerrain(config.seed);
    return createConfigurableSyncBuilder(config, shared, terrain, options.planetGrid);
  };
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
