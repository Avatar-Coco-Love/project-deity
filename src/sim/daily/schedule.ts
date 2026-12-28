/**
 * The hours of a day (M5-05): sleep, free time, worship and work follow the sun where people live,
 * so winter workdays are short. Pure functions of the tick. See docs/ARCHITECTURE.md, "Needs and
 * the day".
 */

import { declinationAt } from '../../shared/solar';
import type { SurfacePoint, Tick } from '../../shared/types';
import { TICKS_PER_DAY, yearFraction } from '../clock';
import { DAY } from './params';

/** What an hour is for. Saved: append only. */
export const Block = { Sleep: 0, Free: 1, Worship: 2, Work: 3 } as const;
export type Block = (typeof Block)[keyof typeof Block];
export const BLOCK_COUNT = Object.keys(Block).length;

/** Dawn and dusk of one local day in hours of local time, as people go by them. */
export interface Sun {
  readonly dawn: number;
  readonly dusk: number;
  /** False in polar day and night: the clock counts, not the sun. */
  readonly rises: boolean;
}

/** Days at a longitude since tick 0, midnight to midnight; whole numbers are midnights. */
export function localDays(tick: number, lon: number): number {
  return tick / TICKS_PER_DAY + lon / (2 * Math.PI);
}

/** The sun of the local day `day`, taken at its noon, so that dusk does not move during a day. */
export function sunOfDay(day: number, lat: number, lon: number): Sun {
  const noon = (day + 0.5 - lon / (2 * Math.PI)) * TICKS_PER_DAY;
  const x = -Math.tan(lat) * Math.tan(declinationAt(yearFraction(noon)));
  if (!(Math.abs(x) < 1)) return { dawn: DAY.clockDawn, dusk: DAY.clockDusk, rises: false };
  const hours = Math.min(DAY.longest, Math.max(DAY.shortest, (24 * Math.acos(x)) / Math.PI));
  return { dawn: 12 - hours / 2, dusk: 12 + hours / 2, rises: true };
}

/** What `hour` (0-24, local) is for, for someone who goes to bed `earlier` than others (hours). */
export function blockOfHour(hour: number, { dawn, dusk }: Sun, earlier = 0): Block {
  const wake = dawn - DAY.wakeBefore;
  const bed = Math.max(dusk + DAY.bedAfter, wake + 24 - DAY.sleep) - earlier;
  if (hour < wake || hour >= bed) return Block.Sleep;
  if (hour >= dawn + DAY.worshipAfter && hour < dawn + DAY.workAfter) return Block.Worship;
  return hour >= dawn + DAY.workAfter && hour < dusk - DAY.homeBefore ? Block.Work : Block.Free;
}

/** The first tick from `tick` on at which an hour of worship at a place is over for everyone (M5-38). */
export function worshipOver({ x, y, z }: SurfacePoint, tick: Tick): Tick {
  const lat = Math.asin(Math.min(1, Math.max(-1, y)));
  const lon = Math.atan2(x, z);
  const today = Math.floor(localDays(tick, lon));
  // The hour may lie at the end of yesterday, for those who are behind.
  for (let day = today - 1; ; day++) {
    const hour = sunOfDay(day, lat, lon).dawn + DAY.workAfter + DAY.spread;
    const over = Math.ceil((day + hour / 24 - lon / (2 * Math.PI)) * TICKS_PER_DAY);
    if (over >= tick) return over;
  }
}

export interface Schedule {
  /** What the time is for; `shift`: hours a person is behind the others. */
  blockAt(tick: Tick, shift?: number, earlier?: number): Block;
  /** Local time of day, 0-1. */
  timeOfDay(tick: Tick): number;
}

/** The schedule at a place. It remembers the days last asked for. */
export function createSchedule({ x, y, z }: SurfacePoint): Schedule {
  const lat = Math.asin(Math.min(1, Math.max(-1, y)));
  const lon = Math.atan2(x, z);
  const known = new Map<number, Sun>();
  const sunOf = (day: number): Sun => {
    let sun = known.get(day);
    if (!sun) {
      if (known.size > 3) known.clear();
      known.set(day, (sun = sunOfDay(day, lat, lon)));
    }
    return sun;
  };
  return {
    blockAt(tick, shift = 0, earlier = 0) {
      const days = localDays(tick, lon) - shift / 24;
      const day = Math.floor(days);
      return blockOfHour(24 * (days - day), sunOf(day), earlier);
    },
    timeOfDay(tick) {
      const days = localDays(tick, lon);
      return days - Math.floor(days);
    },
  };
}
