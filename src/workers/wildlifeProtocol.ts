/**
 * Messages between the main thread and `wildlifeWorker.ts` (M3-07): plain JSON plus typed arrays
 * (transferred). See docs/ARCHITECTURE.md, "Wildlife".
 */

import type { Tick } from '../shared/types';
import type { WildlifePlanetFields } from '../sim/wildlife/habitat';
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
  WildlifeFieldsMessage | WildlifeInitMessage | WildlifeAdvanceMessage;
export type WildlifeWorkerResponse =
  WildlifeReadyMessage | WildlifeUpdateMessage | WildlifeErrorMessage;
