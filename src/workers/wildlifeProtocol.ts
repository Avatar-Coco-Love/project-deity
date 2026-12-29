/**
 * Messages between the main thread and `wildlifeWorker.ts` (M3-07): plain JSON plus typed arrays
 * (transferred). See docs/ARCHITECTURE.md, "Wildlife".
 */

import type { Tick } from '../shared/types';
import type { WildlifePlanetFields } from '../sim/wildlife/habitat';
import type { VillageChange } from '../sim/wildlife/keepOut';
import type { WildlifeParams } from '../sim/wildlife/params';
import type { HerdSnapshot } from '../sim/wildlife/view';
import type { PlanetGridBuffers } from '../world/planetGrid';

/** Main -> worker: planet fields, one or more at a time, before `init`. */
export interface WildlifeFieldsMessage {
  readonly type: 'fields';
  readonly fields: Partial<WildlifePlanetFields>;
}

/** Main -> worker, once every field was sent: builds the model at the step of `startTick`. */
export interface WildlifeInitMessage {
  readonly type: 'init';
  readonly seed: number | string;
  readonly startTick: Tick;
  readonly gridN: number;
  readonly params?: WildlifeParams;
  /** What is known of the settlements so far (M5-68), in order. */
  readonly villages?: readonly VillageChange[];
}

/**
 * Main -> worker, after `init`: which settlements there are from a step on. Sent before the
 * `advance` that asks for that step, so when it arrives makes no difference. Step 0 = known at the
 * start tick: nothing was computed yet, and the worker begins again with it.
 */
export interface WildlifeVillagesMessage {
  readonly type: 'villages';
  readonly change: VillageChange;
}

/** Main -> worker: compute the wildlife up to `tick` (targets only grow). */
export interface WildlifeAdvanceMessage {
  readonly type: 'advance';
  readonly tick: Tick;
}

/** Worker -> main, once after `init`: the region grid (transferred) and the set-up time. */
export interface WildlifeReadyMessage {
  readonly type: 'ready';
  readonly grid: PlanetGridBuffers;
  readonly initMs: number;
}

/** Worker -> main: the latest state. */
export interface WildlifeUpdateMessage {
  readonly type: 'update';
  readonly step: number;
  readonly tick: Tick;
  readonly herds: HerdSnapshot;
  /** Present when the populations changed since the last update (always with the herd sizes). */
  readonly populations?: Float32Array;
  /** Mean and longest step time (ms) since the last update (NaN if no step ran). */
  readonly stepMs: number;
  readonly stepMaxMs: number;
}

export interface WildlifeErrorMessage {
  readonly type: 'error';
  readonly message: string;
}

export type WildlifeWorkerRequest =
  WildlifeFieldsMessage | WildlifeInitMessage | WildlifeVillagesMessage | WildlifeAdvanceMessage;
export type WildlifeWorkerResponse =
  WildlifeReadyMessage | WildlifeUpdateMessage | WildlifeErrorMessage;
