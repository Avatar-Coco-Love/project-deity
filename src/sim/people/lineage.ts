/**
 * The past of a group (M5-02): a small people lived through year by year from a few couples on,
 * so that marriages, births, deaths and feuds agree with each other. The result is who is alive
 * at `tick`, and of the dead those a family tree or a story still needs.
 */

import { clamp, inverseLerp, lerp } from '../../shared/math';
import { EventKind } from '../../shared/chronicle';
import type { Rng } from '../../shared/rng';
import { type EntityId, type Tick, entityId } from '../../shared/types';
import { TICKS_PER_YEAR } from '../clock';
import { closeKin } from './family';
import { ADULT_AGE, LINEAGE, PLAUSIBLE_GROUP } from './params';
import { DeathCause, Sex } from './person';

/** Something that happened between two people of the lineage. */
export interface LineageEvent {
  readonly tick: Tick;
  readonly kind: EventKind;
  readonly who: readonly [LineagePerson, LineagePerson];
  readonly numbers: readonly number[];
}

/** While the past is lived through; ids and names come after. */
export interface LineagePerson {
  /** Place in the order of creation. */
  readonly index: EntityId;
  readonly sex: Sex;
  readonly birth: Tick;
  readonly parents: readonly [] | readonly [LineagePerson, LineagePerson];
  /** Index of the house. */
  house: number;
  spouse: LineagePerson | null;
  /** Of the present or last marriage. */
  wedding: Tick;
  lastBirth: Tick;
  /** The last thing that happened to them: they cannot die before it. */
  busyUntil: Tick;
  death: { readonly tick: Tick; readonly cause: DeathCause } | null;
  readonly events: LineageEvent[];
}

export interface LineageFeud {
  /** Wrongdoer's house first. */
  readonly houses: readonly [number, number];
  readonly began: LineageEvent;
}

export interface Lineage {
  readonly living: readonly LineagePerson[];
  readonly dead: readonly LineagePerson[];
  readonly feuds: readonly LineageFeud[];
}

const YEAR = TICKS_PER_YEAR;

/** Causes of a death, more likely ones more than once. */
function causeAt(rng: Rng, age: number): DeathCause {
  const { OldAge, Fever, Drowned, Cold, Fall, Beast } = DeathCause;
  if (age >= 62) return rng.pick([OldAge, OldAge, OldAge, OldAge, Fever, Cold]);
  if (age < 5) return rng.pick([Fever, Fever, Fever, Cold]);
  return rng.pick([Fever, Fever, Fever, Drowned, Cold, Fall, Beast]);
}

/** How far a group is from one that could found a settlement, 0 = plausible. */
function implausibility({ living, feuds }: Lineage, tick: Tick): number {
  const p = PLAUSIBLE_GROUP;
  const size = living.length;
  const ages = living.map((x) => (tick - x.birth) / YEAR);
  const outside = (x: number, least: number, most: number): number =>
    Math.max(0, least - x, x - most);
  const share = (is: (x: LineagePerson, i: number) => boolean): number =>
    living.filter(is).length / size;
  const houses = [...new Set(living.map((x) => x.house))];
  return (
    outside(
      share((_, i) => (ages[i] as number) < ADULT_AGE),
      ...p.children,
    ) +
    outside(
      share((_, i) => (ages[i] as number) >= p.elderAge),
      1 / size,
      p.elders,
    ) +
    outside(Math.max(...houses.map((h) => share((x) => x.house === h))), 0, p.largestHouse) +
    outside(
      share((x) => x.parents.length === 0),
      0,
      p.strangers,
    ) +
    Number(feuds.length === 0)
  );
}

/** The past of a plausible group of `size` people. */
export function liveLineage(rng: Rng, size: number, tick: Tick): Lineage {
  let best: Lineage | null = null;
  let least = Infinity;
  for (let i = 0; i < PLAUSIBLE_GROUP.tries && least > 0; i++) {
    const lineage = liveOnce(rng.fork(`past ${i}`), size, tick);
    const off = lineage ? implausibility(lineage, tick) : Infinity;
    if (off < least) [best, least] = [lineage, off];
  }
  if (!best) throw new Error('every past of the group died out');
  return best;
}

/** Null if they died out. */
function liveOnce(rng: Rng, size: number, tick: Tick): Lineage | null {
  const p = LINEAGE;
  const everyone: LineagePerson[] = [];
  const feuds: LineageFeud[] = [];
  const houseCount = clamp(Math.round(size / p.peoplePerHouse), ...p.houses);
  const start = tick - p.years * YEAR;

  const find = (id: EntityId) => {
    const one = everyone[id];
    return one && { id, parents: one.parents.map((x) => x.index) as [] | [EntityId, EntityId] };
  };
  const kin = (a: LineagePerson, b: LineagePerson): boolean => closeKin(a.index, b.index, find);
  const alive = (): LineagePerson[] => everyone.filter((x) => !x.death);
  const age = (x: LineagePerson, at: Tick): number => (at - x.birth) / YEAR;
  /** Never married, or in mourning for a year at least. */
  const single = (x: LineagePerson, at: Tick): boolean =>
    !x.spouse || (x.spouse.death !== null && x.spouse.death.tick <= at - YEAR);
  const atOdds = (a: number, b: number): boolean =>
    feuds.some(({ houses: [c, d] }) => (a === c && b === d) || (a === d && b === c));

  const add = (
    sex: Sex,
    birth: Tick,
    house: number,
    parents: LineagePerson['parents'] = [],
  ): LineagePerson => {
    const one: LineagePerson = {
      index: entityId(everyone.length),
      sex,
      birth,
      parents,
      house,
      spouse: null,
      wedding: -Infinity,
      lastBirth: -Infinity,
      busyUntil: birth,
      death: null,
      events: [],
    };
    everyone.push(one);
    return one;
  };

  /** Any tick of the year `from`..`from + YEAR` after all that befell those concerned. */
  const moment = (from: Tick, ...who: LineagePerson[]): Tick => {
    const last = from + YEAR - 1;
    return rng.int(Math.min(last, Math.max(from, ...who.map((x) => x.busyUntil + 1))), last);
  };

  const happens = (
    kind: EventKind,
    at: Tick,
    a: LineagePerson,
    b: LineagePerson,
    numbers: readonly number[] = [],
  ): LineageEvent => {
    const event: LineageEvent = { tick: at, kind, who: [a, b], numbers };
    for (const x of [a, b]) {
      x.events.push(event);
      x.busyUntil = Math.max(x.busyUntil, at);
    }
    return event;
  };

  const marry = (a: LineagePerson, b: LineagePerson, at: Tick, house: number): void => {
    happens(EventKind.Married, at, a, b);
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      x.spouse = y;
      x.wedding = at;
      x.house = house;
    }
  };

  const marriages = (from: Tick): void => {
    const free = rng
      .shuffle(alive())
      .filter(
        (x) => single(x, from) && age(x, from) >= p.marryAge && age(x, from) < p.remarryUntil,
      );
    const members = new Map<number, number>();
    for (const x of alive()) members.set(x.house, (members.get(x.house) ?? 0) + 1);
    for (const a of free) {
      if (!single(a, from) || !rng.bool(a.spouse ? p.remarry : p.marry)) continue;
      const matches = free.filter(
        (b) =>
          b.sex !== a.sex &&
          single(b, from) &&
          Math.abs(age(a, from) - age(b, from)) <= p.maxAgeGap &&
          !atOdds(a.house, b.house) &&
          !feuds.some((f) => f.began.who.includes(a) && f.began.who.includes(b)) &&
          !kin(a, b),
      );
      if (matches.length > 0) {
        const b = rng.pick(matches);
        // They join the smaller house, so none dies out for want of heirs.
        const small = (members.get(a.house) ?? 0) <= (members.get(b.house) ?? 0) ? a : b;
        marry(a, b, moment(from, a, b), small.house);
      } else if (age(a, from) >= p.strangerAge && rng.bool(p.marryStranger / p.marry)) {
        const at = moment(from, a);
        const youngest = Math.max(p.marryAge, age(a, at) - 6);
        const birth = Math.floor(at - rng.float(youngest, youngest + 9) * YEAR);
        marry(a, add(a.sex === Sex.Female ? Sex.Male : Sex.Female, birth, a.house), at, a.house);
      }
    }
  };

  const births = (from: Tick, wanted: number): void => {
    const now = alive();
    const room = wanted / now.length;
    const chance = p.birth * clamp(room * room * room, ...p.birthControl);
    for (const mother of now) {
      const father = mother.spouse;
      const [youngest, oldest] = p.motherAge;
      if (mother.sex !== Sex.Female || !father || father.death) continue;
      // After whatever else they did this year: she may not live beyond it.
      const at = moment(from, mother, father);
      if (age(mother, at) < youngest || age(mother, at) > oldest) continue;
      if (at < mother.wedding + p.firstChildGap * YEAR || at < mother.lastBirth + p.childGap * YEAR)
        continue;
      if (!rng.bool(chance)) continue;
      add(rng.bool() ? Sex.Female : Sex.Male, at, mother.house, [mother, father]);
      mother.lastBirth = at;
      for (const x of [mother, father]) x.busyUntil = Math.max(x.busyUntil, at);
      if (rng.bool(p.motherDies)) mother.death = { tick: at, cause: DeathCause.Childbirth };
    }
  };

  const deaths = (from: Tick): void => {
    for (const x of alive()) {
      const years = age(x, from);
      const risk = p.mortality.find(([below]) => years < below)?.[1] ?? 1;
      if (rng.bool(risk)) {
        const at = moment(from, x);
        x.death = { tick: at, cause: causeAt(rng, age(x, at)) };
      }
    }
  };

  /** One of a house wrongs one of another; only as a last resort one of their kin. */
  const startFeud = (from: Tick, lastResort = false): void => {
    const adults = rng
      .shuffle(alive())
      .filter((x) => age(x, from) >= ADULT_AGE && age(x, from) < 65);
    const wrong = (kind: EventKind, mayBe: (a: LineagePerson, b: LineagePerson) => boolean) => {
      for (const doer of adults) {
        const other = adults.find(
          (x) =>
            x.house !== doer.house &&
            !atOdds(x.house, doer.house) &&
            (lastResort || !kin(x, doer)) &&
            mayBe(doer, x),
        );
        if (!other) continue;
        const houses = [doer.house, other.house] as const;
        const at = moment(from, doer, other);
        const numbers = kind === EventKind.StoleHerd ? [rng.int(4, 30)] : [];
        feuds.push({ houses, began: happens(kind, at, doer, other, numbers) });
        if (kind === EventKind.Slew) other.death = { tick: at, cause: DeathCause.Slain };
        return true;
      }
      return false;
    };
    const { Jilted, Slew, StoleHerd, BurnedStore } = EventKind;
    const kind = rng.pick([Jilted, Slew, StoleHerd, BurnedStore]);
    const betrothed = (a: LineagePerson, b: LineagePerson): boolean =>
      a.sex !== b.sex &&
      [a, b].every((x) => !x.spouse && age(x, from) < 32) &&
      Math.abs(age(a, from) - age(b, from)) <= 8;
    if (!wrong(kind, kind === Jilted ? betrothed : () => true) && kind === Jilted) {
      wrong(StoleHerd, () => true);
    }
  };

  const couples = Math.max(houseCount, Math.ceil(size / p.peoplePerCouple));
  for (let i = 0; i < couples; i++) {
    const birth = (): Tick => start - rng.int(p.marryAge * YEAR, (p.marryAge + 9) * YEAR);
    const house = i % houseCount;
    const [wife, husband] = [add(Sex.Female, birth(), house), add(Sex.Male, birth(), house)];
    marry(wife, husband, start + rng.int(0, YEAR - 1), house);
  }

  const feudYears = [rng.int(...p.feud)];
  if (rng.bool(size >= p.secondFeudSize ? 0.85 : 0.2)) feudYears.push(rng.int(...p.feud));
  for (let ago = p.years; ago > 0; ago--) {
    const from = tick - ago * YEAR;
    const members = (house: number): number => alive().filter((x) => x.house === house).length;
    if (ago < p.years) marriages(from);
    if (feudYears.includes(ago)) startFeud(from);
    // Never without: one that both houses are still there to tell of.
    else if (ago === 3 && !feuds.some((f) => f.houses.every((h) => members(h) > 1))) {
      startFeud(from, true);
    }
    births(from, lerp(2 * couples, size * p.surplus, inverseLerp(p.years, 1, ago)));
    deaths(from);
  }

  const inFeud = new Set(feuds.flatMap((f) => f.began.who));
  const living = alive();
  if (living.length === 0) return null;
  // Too many: some stayed behind whom nobody here is tied to (but for parents, who can do without).
  const loose = rng.shuffle(living.filter((x) => x.events.length === 0 && !inFeud.has(x)));
  while (living.length > size && loose.length > 0) {
    living.splice(living.indexOf(loose.shift() as LineagePerson), 1);
  }
  // Too few: strangers were taken in.
  while (living.length < size) {
    const settled = living.filter((x) => x.parents.length > 0 && age(x, tick) >= 25);
    const host = rng.pick(settled.length > 0 ? settled : living);
    const at = moment(tick - rng.int(1, 6) * YEAR, host);
    const birth = Math.floor(at - rng.float(3, 30) * YEAR);
    const stranger = add(rng.bool() ? Sex.Female : Sex.Male, birth, host.house);
    happens(EventKind.TakenIn, at, stranger, host);
    living.push(stranger);
  }

  const kept = feuds.filter((f) => f.houses.every((h) => living.some((x) => x.house === h)));
  return { living, dead: remembered(everyone, living, kept), feuds: kept };
}

/** The dead a story needs: parents and grandparents, spouses, children, and who is in an event. */
function remembered(
  everyone: readonly LineagePerson[],
  living: readonly LineagePerson[],
  feuds: readonly LineageFeud[],
): LineagePerson[] {
  const needed = new Set<LineagePerson>(feuds.flatMap((f) => f.began.who));
  for (const x of living) {
    for (const parent of x.parents) for (const y of [parent, ...parent.parents]) needed.add(y);
    if (x.spouse) needed.add(x.spouse);
    for (const y of x.events.flatMap((e) => e.who)) needed.add(y);
  }
  const alive = new Set(living);
  return everyone.filter((x) => x.death && (needed.has(x) || x.parents.some((y) => alive.has(y))));
}
