/**
 * What the worship of each settlement has brought (M5-38), in whole numbers: the sum does not depend
 * on who prays first, on the time speed or on when a world was saved. Pure. See
 * docs/systems/god-powers.md, "Faith".
 */

import type { EntityId, Tick } from '../../shared/types';
import { WORSHIP } from './params';

/** The worship of a settlement, that of today or the last there was. Plain data, saved. */
export interface Worship {
  readonly settlement: EntityId;
  /** When the first of them began to pray, and when the last one did so far. */
  readonly from: Tick;
  readonly to: Tick;
  /** The devotion of everyone at prayer, added up over their steps. */
  readonly points: number;
  /** The same of the worship before, whole; 0: there was none. */
  readonly before: number;
}

/** What so many points of one day are worth, in `FAITH_UNITS`ths of a faith. */
export function worshipUnits(points: number): number {
  let units = 0;
  let counted = 0;
  for (const share of WORSHIP.shares) {
    const more = Math.min(points, share.upTo) - counted;
    if (more <= 0) break;
    units += more * share.units;
    counted += more;
  }
  return units;
}

/** `all` after somebody of `settlement` has prayed for a step, and what that brings. */
export function addWorship(
  all: readonly Worship[],
  settlement: EntityId,
  devotion: number,
  tick: Tick,
): { readonly all: readonly Worship[]; readonly units: number } {
  const more = Math.round(devotion);
  const last = all.find((w) => w.settlement === settlement);
  const goesOn = last !== undefined && tick - last.to < WORSHIP.restTicks;
  const points = goesOn ? last.points : 0;
  const now: Worship = Object.freeze({
    settlement,
    from: goesOn ? last.from : tick,
    to: tick,
    points: points + more,
    before: goesOn ? last.before : (last?.points ?? 0),
  });
  return {
    all: Object.freeze(last ? all.map((w) => (w === last ? now : w)) : [...all, now]),
    units: worshipUnits(points + more) - worshipUnits(points),
  };
}

/** Far more than a day of the largest settlement. */
const MAX_POINTS = 1e9;

/** Checked, frozen copy of what a save holds at tick `now`; `isKnown`: whether there is such a settlement. */
export function readWorships(
  raw: unknown,
  now: Tick,
  isKnown: (settlement: number) => boolean,
): readonly Worship[] {
  const fail = (): never => {
    throw new RangeError('worship');
  };
  const whole = (x: unknown, max: number): number =>
    typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max ? x : fail();
  if (!Array.isArray(raw)) return fail();
  const seen = new Set<number>();
  return Object.freeze(
    Array.from(raw as unknown[], (item) => {
      if (typeof item !== 'object' || item === null) return fail();
      const w = item as Record<string, unknown>;
      const settlement = whole(w['settlement'], Number.MAX_SAFE_INTEGER);
      if (!isKnown(settlement) || seen.has(settlement)) return fail();
      seen.add(settlement);
      const to = whole(w['to'], now);
      return Object.freeze({
        settlement: settlement as EntityId,
        from: whole(w['from'], to),
        to,
        points: whole(w['points'], MAX_POINTS),
        before: whole(w['before'], MAX_POINTS),
      });
    }),
  );
}
