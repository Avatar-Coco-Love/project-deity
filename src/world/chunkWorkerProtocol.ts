/**
 * Message protocol between the main thread and the chunk workers (M1-07), plus the worker-side
 * message handler. The handler is a plain function over a `post` callback so it is unit-tested
 * in-process; `src/workers/chunkWorker.ts` only wires it to `self`. Pure, no three.js, no DOM.
 * See docs/ARCHITECTURE.md, "Chunk generation pipeline".
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import type { ChunkMeshData } from './faceMesh';
import type { OverlaySpec } from './overlay';
import type { PlanetFieldArray } from './planet/planetData';
import { createPlanetGrid, type PlanetGrid } from './planetGrid';
import { planetDetailFor } from './planetTerrain';
import { createTerrain, type Terrain } from './terrain';
import { createTerrainEditField, unpackTerrainEdits } from './terrainEdits';
import {
  createTerrainChunkBuild,
  type TerrainChunkConfig,
  type TerrainChunkExtras,
} from './terrainChunk';

/**
 * Data every chunk worker keeps besides the terrain config (the planet-data seam). Sent in `init`
 * and updated with `configure` messages, each carrying only what changed (see
 * {@link mergeChunkShared}), so large arrays cross to each worker once:
 * - `planetGridN`: the worker builds its own `PlanetGrid(planetGridN)` once (deterministic, off
 *   the main thread; cheaper for the main thread than cloning the 6 MiB of grid buffers per worker).
 * - `fields`: PlanetData fields by name, merged into what the worker already has. M2-04 sends a
 *   field when an overlay first needs it; M2-07 sends `PLANET_DETAIL_FIELDS` once with
 *   `planetDetail: true`.
 * - `overlay`: the map overlay to color by (null = biome colors).
 * - `planetDetail` (M2-07): build chunks with the planet-aware terrain (`createPlanetTerrain`)
 *   once the grid and every `PLANET_DETAIL_FIELDS` field are present; the worker derives the
 *   detail (correction, lake and colour fields, river index) once per planet.
 * - `seasonTemperature` (M2-08): the planet worker's encoded sea-level seasonal temperatures
 *   (`encodeSeaLevelTemperatures`, Int8, 384 KiB at n = 128), for per-vertex temperatures.
 * - `terrainEdits` (M4-04): the whole list of terrain edits, packed (`packTerrainEdits`, 40 bytes
 *   each); updated by {@link ChunkWorkerEdits} instead of `configure`.
 */
export interface ChunkWorkerSharedData {
  readonly planetGridN?: number;
  readonly fields?: Readonly<Record<string, PlanetFieldArray>>;
  readonly overlay?: OverlaySpec | null;
  readonly planetDetail?: boolean;
  readonly seasonTemperature?: Int8Array | null;
  readonly terrainEdits?: Float64Array;
}

/** `update` applied over `base`: present keys replace, `fields` merge by name. */
export function mergeChunkShared(
  base: ChunkWorkerSharedData,
  update: ChunkWorkerSharedData,
): ChunkWorkerSharedData {
  const out: {
    planetGridN?: number;
    fields?: Readonly<Record<string, PlanetFieldArray>>;
    overlay?: OverlaySpec | null;
    planetDetail?: boolean;
    seasonTemperature?: Int8Array | null;
    terrainEdits?: Float64Array;
  } = { ...base };
  if (update.terrainEdits !== undefined) out.terrainEdits = update.terrainEdits;
  if (update.seasonTemperature !== undefined) out.seasonTemperature = update.seasonTemperature;
  if (update.planetGridN !== undefined) out.planetGridN = update.planetGridN;
  if (update.planetDetail !== undefined) out.planetDetail = update.planetDetail;
  if (update.overlay !== undefined) out.overlay = update.overlay;
  if (update.fields) out.fields = { ...base.fields, ...update.fields };
  return out;
}

/**
 * `shared` with each field array (and `seasonTemperature`) replaced by a copy, plus the copies'
 * buffers (a transfer list): one worker's `configure` payload, so the main thread keeps its arrays.
 */
export function copySharedForTransfer(shared: ChunkWorkerSharedData): {
  shared: ChunkWorkerSharedData;
  transfer: ArrayBuffer[];
} {
  const transfer: ArrayBuffer[] = [];
  let out = shared;
  if (shared.fields) {
    const fields: Record<string, PlanetFieldArray> = {};
    for (const [name, arr] of Object.entries(shared.fields)) {
      const copy = arr.slice();
      fields[name] = copy;
      transfer.push(copy.buffer);
    }
    out = { ...out, fields };
  }
  if (shared.seasonTemperature) {
    const copy = shared.seasonTemperature.slice();
    transfer.push(copy.buffer);
    out = { ...out, seasonTemperature: copy };
  }
  return { shared: out, transfer };
}

/**
 * Resolves wire data into build inputs: the grid comes from `grid` when its size matches, else
 * from `makeGrid(n)` (the worker builds it; the main-thread fallback passes the planet view's).
 * With `planetDetail` and a `base` (the seed's M1-04 terrain), the planet detail is derived from
 * the fields (memoized per grid + field arrays: `planetDetailFor`), null while data is missing.
 */
export function resolveChunkShared(
  shared: ChunkWorkerSharedData,
  grid: PlanetGrid | null,
  makeGrid: (n: number) => PlanetGrid | null = createPlanetGrid,
  base: { readonly terrain: Terrain; readonly seed: number | string } | null = null,
): TerrainChunkExtras & { readonly grid: PlanetGrid | null } {
  const n = shared.planetGridN;
  const g = n === undefined ? grid : grid && grid.n === n ? grid : makeGrid(n);
  const detail =
    shared.planetDetail && g && base
      ? planetDetailFor(g, shared.fields, base.terrain, base.seed)
      : null;
  const q = shared.seasonTemperature;
  return {
    overlay: shared.overlay ?? null,
    grid: g,
    detail,
    // Only when it matches the grid (a stale planet's array is ignored, not an error).
    seasonTemperature: g && q && q.length === 4 * g.cellCount ? q : null,
    ...(shared.fields ? { fields: shared.fields } : {}),
  };
}

/** First message to every worker: builds the terrain once. */
export interface ChunkWorkerInit {
  readonly type: 'init';
  readonly config: TerrainChunkConfig;
  /** Initial planet-scale data (see {@link ChunkWorkerSharedData}). */
  readonly shared?: ChunkWorkerSharedData;
}

/**
 * Updates the shared data (merged, {@link mergeChunkShared}). Builds after it use the new data;
 * `epoch` is the pool's new epoch (informational; builds carry their own).
 */
export interface ChunkWorkerConfigure {
  readonly type: 'configure';
  readonly epoch: number;
  readonly shared: ChunkWorkerSharedData;
}

/**
 * Replaces the terrain edits (M4-04) and nothing else: no derived data is rebuilt. Builds after it
 * use them.
 */
export interface ChunkWorkerEdits {
  readonly type: 'edits';
  readonly terrainEdits: Float64Array;
}

/** Build one chunk. `key` is `chunkKey(id)` and identifies the job. */
export interface ChunkWorkerBuild {
  readonly type: 'build';
  readonly key: string;
  readonly id: ChunkId;
  /** Pool epoch the job belongs to (echoed back; results of older epochs are dropped). Default 0. */
  readonly epoch?: number;
}

/** Main thread -> worker. */
export type ChunkWorkerRequest =
  ChunkWorkerInit | ChunkWorkerConfigure | ChunkWorkerEdits | ChunkWorkerBuild;

/** A finished chunk; its buffers were transferred (zero-copy). */
export interface ChunkWorkerBuilt {
  readonly type: 'built';
  readonly key: string;
  readonly mesh: ChunkMeshData;
  /** The job's epoch (from {@link ChunkWorkerBuild}). */
  readonly epoch: number;
  /** Build time inside the worker (ms), for stats. */
  readonly ms: number;
}

/** A job failed (bad id, or a build before init). Fatal worker errors use the transport instead. */
export interface ChunkWorkerError {
  readonly type: 'error';
  /** The failed job, or null for an init failure. */
  readonly key: string | null;
  readonly message: string;
  /** The job's epoch (0 for init failures). */
  readonly epoch?: number;
}

/** Worker -> main thread. */
export type ChunkWorkerResponse = ChunkWorkerBuilt | ChunkWorkerError;

/** How a handler sends a message back (`self.postMessage(msg, { transfer })` in a worker). */
export type ChunkWorkerPost = (msg: ChunkWorkerResponse, transfer: ArrayBuffer[]) => void;

/** The typed-array buffers of a mesh, for the transfer list. */
export function meshTransferables(mesh: ChunkMeshData): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const a of [
    mesh.positions,
    mesh.normals,
    mesh.colors,
    mesh.temperatures,
    mesh.water,
    mesh.ribbon,
    mesh.shore,
    mesh.vegetation,
    mesh.occlusion,
    mesh.plants?.positions,
    mesh.plants?.attributes,
    mesh.plants?.cells,
    mesh.plants?.climate,
    mesh.plants?.foliage,
    mesh.indices,
  ]) {
    if (a && a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  }
  return out;
}

/**
 * Creates the worker-side handler: `init` builds the terrain from the seed once; `configure`
 * merges new shared data (building the planet grid once if needed) and rebuilds the chunk build
 * function; each `build` posts back the mesh with its buffers in the transfer list. Never throws;
 * failures are posted as {@link ChunkWorkerError}.
 */
export function createChunkWorkerHandler(
  post: ChunkWorkerPost,
  // eslint-disable-next-line no-restricted-globals -- only reported
  now: () => number = () => performance.now(),
): (msg: ChunkWorkerRequest) => void {
  let build: ((id: ChunkId) => ChunkMeshData) | null = null;
  let config: TerrainChunkConfig | null = null;
  let terrain: Terrain | null = null;
  let shared: ChunkWorkerSharedData = {};
  let grid: PlanetGrid | null = null;
  const terrainEdits = createTerrainEditField();
  const setEdits = (packed: Float64Array | undefined): void => {
    if (packed) terrainEdits.set(unpackTerrainEdits(packed));
  };
  const rebuild = (): void => {
    if (!config) return;
    terrain ??= createTerrain(config.seed);
    const extras = resolveChunkShared(shared, grid, createPlanetGrid, {
      terrain,
      seed: config.seed,
    });
    grid = extras.grid;
    build = createTerrainChunkBuild(config, terrain, { ...extras, terrainEdits });
  };
  return (msg) => {
    switch (msg.type) {
      case 'init':
        try {
          config = msg.config;
          shared = msg.shared ?? {};
          setEdits(shared.terrainEdits);
          terrain = createTerrain(msg.config.seed);
          rebuild();
        } catch (e) {
          post({ type: 'error', key: null, message: String(e), epoch: 0 }, []);
        }
        return;
      case 'configure':
        try {
          shared = mergeChunkShared(shared, msg.shared);
          setEdits(msg.shared.terrainEdits);
          rebuild();
        } catch (e) {
          post({ type: 'error', key: null, message: String(e), epoch: msg.epoch }, []);
        }
        return;
      case 'edits':
        setEdits(msg.terrainEdits);
        return;
      case 'build': {
        const epoch = msg.epoch ?? 0;
        if (!build) {
          post({ type: 'error', key: msg.key, message: 'build before init', epoch }, []);
          return;
        }
        try {
          const t0 = now();
          const mesh = build(msg.id);
          if (chunkKey(mesh.id) !== msg.key) throw new Error(`key mismatch for ${msg.key}`);
          post(
            { type: 'built', key: msg.key, mesh, epoch, ms: now() - t0 },
            meshTransferables(mesh),
          );
        } catch (e) {
          post({ type: 'error', key: msg.key, message: String(e), epoch }, []);
        }
        return;
      }
      default:
        // Unknown messages are ignored (the main thread only sends the types above).
        return;
    }
  };
}
