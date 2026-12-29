/**
 * What the weather tells the sim (M5-36): once per game hour, what the sky did over each settlement.
 * The report of an hour takes effect a fixed time after its end, so that it never matters when a
 * worker had it ready. Plain data. See docs/ARCHITECTURE.md, "Weather".
 */

import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import { TICKS_PER_HOUR } from '../clock';

/** The report of an hour takes effect so long after its end: 10 s at 1x. */
export const REPORT_DELAY_TICKS: Tick = 100;

/** A place whose sky is watched. */
export interface WatchedPlace {
  /** The settlement. */
  readonly id: EntityId;
  readonly at: SurfacePoint;
  /** From here on: the first whole hour after it is the first that is reported. */
  readonly since: Tick;
  /** Until then hardly any rain falls there and around it (M5-40, `DRY_SUMMER`). Default: as ever. */
  readonly dryUntil?: Tick | null;
}

/** An hour at one place, in whole numbers. */
export interface PlaceHour {
  readonly id: EntityId;
  /** What fell, in percent of what is normal for the place and the season; at most 2,000. */
  readonly rain: number;
  /** The same in tenths of mm per day. */
  readonly fell: number;
  /** The strongest storm of the hour, 0-100. */
  readonly storm: number;
}

/**
 * All that the weather goes on from: its state at the end of an hour, or the tick at which it began
 * without a past (`cells` null). Whatever is computed from it is the same, whoever does it and when.
 */
export interface WeatherMemory {
  readonly tick: Tick;
  /** By cell: the anomaly of the weather, then that of the temperature (`model.ts`). */
  readonly cells: Int16Array | null;
}

export interface HourReport {
  /** The end of the hour. */
  readonly tick: Tick;
  /** By place; one that is missing had an ordinary hour. */
  readonly places: readonly PlaceHour[];
  /** To be saved from now on; null: there is no weather to go on from. */
  readonly memory: WeatherMemory | null;
}

/** The end of the hour whose report takes effect at `tick`, or null: none does. */
export function hourDue(tick: Tick): Tick | null {
  const end = tick - REPORT_DELAY_TICKS;
  return end >= 0 && end % TICKS_PER_HOUR === 0 ? end : null;
}

/** What is known of an hour when no weather can tell: nothing out of the ordinary. */
export const ordinaryHour = (tick: Tick): HourReport => ({ tick, places: [], memory: null });

/** Whether the hour that ended at `end` was watched as a whole at a place. */
export const isWatched = ({ since }: Pick<WatchedPlace, 'since'>, end: Tick): boolean =>
  since <= end - TICKS_PER_HOUR;
