/**
 * Messages between the main thread and `planetWorker.ts`: plain JSON plus typed arrays (the
 * `PlanetData` buffers are transferred, not copied). See docs/ARCHITECTURE.md, "Planet generation".
 */

import type { PlanetData } from '../world/planet';
import type { PlanetDetailData } from '../world/planetTerrain';

/** Main thread -> worker. */
export interface PlanetGenerateRequest {
  readonly type: 'generate';
  readonly requestId: number;
  readonly seed: number | string;
  /** Planet-grid cells per face side; omitted = default (128). */
  readonly gridN?: number;
  /** `false` skips the planet cache (M2-13, `?cache=0`): always generate, never store. */
  readonly cache?: boolean;
}

/** Worker -> main thread: progress of one stage (throttled by the worker). */
export interface PlanetProgressMessage {
  readonly type: 'progress';
  readonly requestId: number;
  readonly stage: string;
  /** Stage progress in [0, 1]. */
  readonly fraction: number;
  /** Whole-pipeline progress in [0, 1]. */
  readonly overall: number;
}

/** Worker -> main thread: the result (buffers transferred). */
export interface PlanetDoneMessage {
  readonly type: 'done';
  readonly requestId: number;
  readonly data: PlanetData;
  /** Generation time inside the worker, milliseconds. */
  readonly ms: number;
  /**
   * Terrain detail derived from `data` (M2-07), so the main thread never derives it. Absent if the
   * handler has no detail step or it failed.
   */
  readonly detail?: PlanetDetailData;
  /**
   * Detail time inside the worker (ms), included in `ms`: the derivation, or ~0 when the detail
   * came from the cache (its read overlaps the planet's).
   */
  readonly detailMs?: number;
  /** True when `detail` came from the terrain-detail cache (M3-14) instead of being derived. */
  readonly detailFromCache?: boolean;
  /** True when `data` came from the planet cache (M2-13) instead of being generated. */
  readonly fromCache?: boolean;
  /**
   * True when the worker still has background work (the cache write or LRU touch): the client
   * keeps it alive until {@link PlanetIdleMessage} (or a timeout) instead of terminating it.
   */
  readonly background?: boolean;
}

/** Worker -> main thread: background work after `done` finished; the worker may be terminated. */
export interface PlanetIdleMessage {
  readonly type: 'idle';
  readonly requestId: number;
}

/** Worker -> main thread: generation threw. */
export interface PlanetErrorMessage {
  readonly type: 'error';
  readonly requestId: number;
  readonly message: string;
}

export type PlanetWorkerRequest = PlanetGenerateRequest;
export type PlanetWorkerResponse =
  PlanetProgressMessage | PlanetDoneMessage | PlanetErrorMessage | PlanetIdleMessage;
