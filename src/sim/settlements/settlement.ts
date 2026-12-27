/** The record of a settlement (M5-03): plain data, saved, and its check. */

import { type EntityId, type SurfacePoint, type Tick, entityId } from '../../shared/types';
import { MAX_ID } from '../ids';
import type { People } from '../people';
import { RESOURCES, type Store } from './resources';
import { type Sky, readSky } from './sky';

/** How far a society has come (DESIGN.md, "One model for every society"). Saved: append only. */
export const Stage = { Band: 0, Tribe: 1, Village: 2, City: 3, Civilization: 4 } as const;
export type Stage = (typeof Stage)[keyof typeof Stage];
const STAGE_COUNT = Object.keys(Stage).length;

export interface Settlement {
  readonly id: EntityId;
  readonly stage: Stage;
  /** Unit direction of its middle; null while the group looks for a place to live. */
  readonly home: SurfacePoint | null;
  /** Tick the group came at. */
  readonly founded: Tick;
  /** Living persons (`People.persons`); everyone is a member of exactly one. */
  readonly members: readonly EntityId[];
  /** Whole `STOCK_UNITS_PER_KG`ths of a kg, by `Resource`. */
  readonly stocks: readonly number[];
  /** How dry it has been, and what the sky does (M5-36). */
  readonly sky: Sky;
}

/** A settlement as render and UI read it. */
export interface SettlementView extends Settlement {
  /** The player rules it. Until belief decides (M5-15) every settlement is. */
  readonly controlled: boolean;
  /** Its stocks with what comes and goes, by `Resource`. */
  readonly stores: readonly Store[];
}

/** Far more than fit on the planet, and than any store can hold. */
const MAX_SETTLEMENTS = 10_000;
const MAX_STOCK = 1e13;

function fail(what: string): never {
  throw new RangeError(what);
}

function whole(x: unknown, min: number, max: number, what: string): number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fail(what);
}

function list(x: unknown, max: number, what: string): readonly unknown[] {
  // `Array.from` also visits the holes of a sparse array.
  return Array.isArray(x) && x.length <= max ? Array.from(x as unknown[]) : fail(what);
}

function readHome(x: unknown): SurfacePoint | null {
  if (x === null) return null;
  if (typeof x !== 'object') return fail('home');
  const { x: a, y: b, z: c } = x as Record<string, unknown>;
  const ok =
    typeof a === 'number' &&
    typeof b === 'number' &&
    typeof c === 'number' &&
    Math.abs(Math.hypot(a, b, c) - 1) < 1e-6;
  return ok ? Object.freeze({ x: a, y: b, z: c }) : fail('home');
}

/**
 * Checked, frozen copy of what a save holds as settlements at tick `now`, for `readSave`. Throws on
 * the first fault: every living person of `people` is a member of exactly one.
 */
export function readSettlements(raw: unknown, people: People, now: Tick): readonly Settlement[] {
  const living = new Set<number>(people.persons.map((p) => p.id));
  const ids = new Set<number>();
  const settlements = list(raw, MAX_SETTLEMENTS, 'settlements').map((item): Settlement => {
    if (typeof item !== 'object' || item === null) return fail('settlement');
    const s = item as Record<string, unknown>;
    const id = whole(s['id'], 1, MAX_ID, 'settlement id');
    if (ids.has(id)) fail('settlement twice');
    ids.add(id);
    const members = list(s['members'], living.size, 'members').map((m) => {
      const person = whole(m, 1, MAX_ID, 'member');
      return living.delete(person) ? entityId(person) : fail('member of nothing or of two');
    });
    if (members.length === 0) fail('settlement of nobody');
    const stocks = list(s['stocks'], RESOURCES.length, 'stocks').map((u) =>
      whole(u, 0, MAX_STOCK, 'stock'),
    );
    if (stocks.length !== RESOURCES.length) fail('stocks');
    return Object.freeze({
      id: entityId(id),
      stage: whole(s['stage'], 0, STAGE_COUNT - 1, 'stage') as Stage,
      home: readHome(s['home']),
      founded: whole(s['founded'], 0, now, 'founded'),
      members: Object.freeze(members),
      stocks: Object.freeze(stocks),
      sky: readSky(s['sky'], now),
    });
  });
  return living.size === 0 ? Object.freeze(settlements) : fail('people without a settlement');
}
