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
  /** Until then hardly any rain falls there (M5-40); null: it falls as ever. */
  readonly dryUntil: Tick | null;
  /** Since when they are the god's: the first time they believed enough (M5-40). Null: not yet. */
  readonly won: Tick | null;
  /** Steep ground on their way to the water (M5-40); null: they go it without trouble. */
  readonly cutOff: CutOff | null;
  /** One of them who does not find home (M5-58); null: nobody is missing. */
  readonly lost: Lost | null;
  /** They have no firewood and find none (M5-59); null: they gather it as ever. */
  readonly cold: Cold | null;
}

/** Plain data, saved. */
export interface Cold {
  readonly since: Tick;
  /** If nobody has helped by then, they have found some themselves. */
  readonly until: Tick;
}

/** Plain data, saved. */
export interface Lost {
  readonly person: EntityId;
  /** Around here they look for the way. */
  readonly at: SurfacePoint;
  readonly since: Tick;
  /** If nobody has helped by then, they know the way again and set out. */
  readonly until: Tick;
}

/** Plain data, saved. */
export interface CutOff {
  readonly since: Tick;
  /** What they still bring home of the water, in percent of an ordinary day. */
  readonly brought: number;
  /** The steepest place on the direct way, and the bank it leads to. */
  readonly at: SurfacePoint;
  readonly to: SurfacePoint;
}

/** A settlement as render and UI read it. */
export interface SettlementView extends Settlement {
  /** The player rules it: `won` is not null. */
  readonly controlled: boolean;
  /** Its stocks with what comes and goes, by `Resource`. */
  readonly stores: readonly Store[];
}

/** Far more than fit on the planet, and than any store can hold. */
const MAX_SETTLEMENTS = 10_000;
const MAX_STOCK = 1e13;
const MAX_TICK = Number.MAX_SAFE_INTEGER;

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

function readCutOff(x: unknown, now: Tick): CutOff | null {
  if (x === null) return null;
  if (typeof x !== 'object') return fail('way');
  const { since, brought, at, to } = x as Record<string, unknown>;
  const place = (p: unknown): SurfacePoint => readHome(p) ?? fail('way');
  return Object.freeze({
    since: whole(since, 0, now, 'way'),
    brought: whole(brought, 0, 100, 'way'),
    at: place(at),
    to: place(to),
  });
}

function readLost(x: unknown, members: readonly EntityId[], now: Tick): Lost | null {
  if (x === null) return null;
  if (typeof x !== 'object') return fail('lost');
  const { person, at, since, until } = x as Record<string, unknown>;
  const from = whole(since, 0, now, 'lost');
  return Object.freeze({
    person: members.find((m) => m === person) ?? fail('lost'),
    at: readHome(at) ?? fail('lost'),
    since: from,
    until: whole(until, from, MAX_TICK, 'lost'),
  });
}

function readCold(x: unknown, now: Tick): Cold | null {
  if (x === null) return null;
  if (typeof x !== 'object') return fail('cold');
  const { since, until } = x as Record<string, unknown>;
  const from = whole(since, 0, now, 'cold');
  return Object.freeze({ since: from, until: whole(until, from, MAX_TICK, 'cold') });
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
      dryUntil: s['dryUntil'] === null ? null : whole(s['dryUntil'], 0, MAX_TICK, 'summer'),
      won: s['won'] === null ? null : whole(s['won'], 0, now, 'won'),
      cutOff: readCutOff(s['cutOff'], now),
      lost: readLost(s['lost'], members, now),
      cold: readCold(s['cold'], now),
    });
  });
  return living.size === 0 ? Object.freeze(settlements) : fail('people without a settlement');
}
