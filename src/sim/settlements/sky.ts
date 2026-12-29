/**
 * What the sky does to a settlement (M5-36): how dry it has been, and whether a storm, much rain or
 * a dry spell is on. The settlement keeps it, not the weather, whose reports it is worked out from
 * once per game hour. See docs/ARCHITECTURE.md, "Settlements".
 */

import type { Tick } from '../../shared/types';
import { DRY_SUMMER } from '../weather/params';
import type { PlaceHour } from '../weather/report';
import { SKY } from './params';

/** Plain data, saved. */
export interface Sky {
  /** Since when they live under it: since they took this place. */
  readonly since: Tick;
  /** Mean rain of the last days as a share of what is normal here: 1 = as ever. */
  readonly wetness: number;
  /** Since when there has been a dry spell, a storm, much rain; null: there is none. */
  readonly dry: Tick | null;
  readonly storm: Tick | null;
  readonly rain: Tick | null;
}

export const newSky = (since: Tick): Sky =>
  Object.freeze({ since, wetness: 1, dry: null, storm: null, rain: null });

/** An hour in which nothing was out of the ordinary. */
export const ORDINARY: Omit<PlaceHour, 'id'> = Object.freeze({ rain: 100, fell: 0, storm: 0 });

/** An ordinary hour of a dry summer (M5-40). */
export const DRY: typeof ORDINARY = Object.freeze({ ...ORDINARY, rain: 100 * DRY_SUMMER.rain });

/**
 * What showers of the god add to an hour (M5-37), of which the weather knows nothing; null: none.
 * `percent`: of the normal rain. `goesOn`: one still falls after this hour.
 */
export type ShowerHour = { readonly percent: number; readonly goesOn: boolean } | null;

/** The sky after one more hour, known at `tick`. The same object if nothing has changed. */
export function skyAfter(
  sky: Sky,
  hour: Omit<PlaceHour, 'id'>,
  tick: Tick,
  shower: ShowerHour = null,
): Sky {
  const { memoryHours, dry, storm, rain } = SKY;
  const fallen = hour.rain + (shower?.percent ?? 0);
  const wetness = sky.wetness + (fallen / 100 - sky.wetness) / memoryHours;
  const rains = hour.rain >= rain.from && hour.fell >= rain.fell;
  /** It goes on until it ends, and then begins anew. */
  const flag = (since: Tick | null, begins: boolean, ends: boolean): Tick | null =>
    since !== null ? (ends ? null : since) : begins ? tick : null;
  const next: Sky = {
    since: sky.since,
    wetness,
    dry: flag(sky.dry, wetness < dry.below, wetness > dry.until),
    storm: flag(sky.storm, hour.storm >= storm.from, hour.storm < storm.until),
    rain: flag(
      sky.rain,
      rains || shower?.goesOn === true,
      // When a shower ends, it rains on only if it would have begun to by itself.
      shower ? !shower.goesOn && !rains : hour.rain < rain.until || hour.fell < rain.fell / 2,
    ),
  };
  const same =
    next.wetness === sky.wetness &&
    next.dry === sky.dry &&
    next.storm === sky.storm &&
    next.rain === sky.rain;
  return same ? sky : Object.freeze(next);
}

/** How much people miss the rain, in whole percent: 0 = as ever, 100 = none for days. */
export const thirstOf = ({ wetness }: Pick<Sky, 'wetness'>): number =>
  Math.round(100 * Math.min(1, Math.max(0, 1 - wetness)));

/** Share of the water that people bring home as on an ordinary day. */
export function waterShare({ dry, rain, wetness }: Sky): number {
  // They put out every jar they have.
  if (rain !== null) return SKY.water.rain;
  return dry === null ? 1 : Math.max(SKY.water.least, SKY.water.dry * wetness);
}

function fail(what: string): never {
  throw new RangeError(what);
}

/** Checked, frozen copy of what a save holds at tick `now`. */
export function readSky(raw: unknown, now: Tick): Sky {
  if (typeof raw !== 'object' || raw === null) return fail('sky');
  const { since, wetness, dry, storm, rain } = raw as Record<string, unknown>;
  const at = (x: unknown): Tick =>
    typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= now ? x : fail('sky');
  // An hour counts at most `PlaceHour.rain` = 2,000 percent, and what showers add.
  if (typeof wetness !== 'number' || !(wetness >= 0 && wetness <= 100)) return fail('sky');
  return Object.freeze({
    since: at(since),
    wetness,
    dry: dry === null ? null : at(dry),
    storm: storm === null ? null : at(storm),
    rain: rain === null ? null : at(rain),
  });
}
