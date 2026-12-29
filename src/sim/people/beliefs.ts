/**
 * What people believe about events (M5-33): one short record per person and event, and what the
 * feelings for the god come to with all of them. How a belief arises is in `sim/beliefs`. The true
 * author of an event is out of reach here ({@link SeenEvent}). See docs/ARCHITECTURE.md, "Beliefs".
 */

import { type EventId, Reading, type SeenEvent } from '../../shared/chronicle';
import type { EntityId, Tick } from '../../shared/types';
import { eventWeight } from '../chronicle';
import { dayOf } from '../clock';
import { MAX_ID } from '../ids';
import { BELIEFS } from './params';
import type { Feelings, People, Person } from './person';

/** What weighed most when somebody made up their mind. Saved: append only, at most 32. */
export const ReadingReason = {
  /** Nothing about them: it is what most would think. */
  Common: 0,
  /** Their traits. */
  Character: 1,
  Helped: 2,
  Harmed: 3,
  /** Kin or friends were. */
  LovedOneHelped: 4,
  LovedOneHarmed: 5,
  EnemyHelped: 6,
  EnemyHarmed: 7,
  /** What they felt for the god before. */
  Love: 8,
  Fear: 9,
  Awe: 10,
  /** Somebody told them so (M5-34). */
  Told: 11,
  /** It eased a need of theirs (M5-36). */
  Eased: 12,
  /** They had prayed for it (M5-38). */
  Prayed: 13,
  /** They all knew that somebody had (M5-40). */
  Heard: 14,
} as const;
export type ReadingReason = (typeof ReadingReason)[keyof typeof ReadingReason];

/** By {@link ReadingReason}: because of... */
export const READING_REASON_NAMES = [
  'nothing special',
  'their character',
  'being helped',
  'being harmed',
  'a loved one being helped',
  'a loved one being harmed',
  'an enemy being helped',
  'an enemy being harmed',
  'love',
  'fear',
  'awe',
  'what they were told',
  'a need that was eased',
  'a prayer that was answered',
  'a prayer they had all heard of',
] as const satisfies Readonly<Record<ReadingReason, string>> & readonly string[];

export interface Belief {
  /** At most one belief per person and event. */
  readonly event: EventId;
  readonly reading: Reading;
  /** 1-100. */
  readonly certainty: number;
  /** Who told them, who may be dead and forgotten by now; null: they saw it themselves. */
  readonly from: EntityId | null;
  /** 0: saw it; else that of the teller at that time + 1, at most `BELIEFS.maxHops`. */
  readonly hops: number;
  /** Since when. */
  readonly tick: Tick;
  /** How much the story has grown on the way, 0 to `BELIEFS.maxGrown`. */
  readonly grown: number;
  readonly why: ReadingReason;
}

export interface ReadingInfo {
  readonly name: string;
  /** What a belief of full weight and certainty adds to each feeling. */
  readonly points: Feelings;
  /** It is kept in mind as long as this feeling lasts. */
  readonly lastsAs: keyof Feelings;
}

/** By {@link Reading}. */
export const READINGS: readonly ReadingInfo[] = [
  { name: 'mercy', points: { love: 50, fear: 0, awe: 10 }, lastsAs: 'love' },
  { name: 'wrath', points: { love: -10, fear: 70, awe: 10 }, lastsAs: 'fear' },
  { name: 'wonder', points: { love: 0, fear: 5, awe: 45 }, lastsAs: 'awe' },
  { name: 'neglect', points: { love: -30, fear: -5, awe: -15 }, lastsAs: 'love' },
  // It moves nothing, so it is the first to be forgotten.
  { name: 'chance', points: { love: 0, fear: 0, awe: 0 }, lastsAs: 'fear' },
  // They like whoever works for them, and look up to them the less.
  { name: 'ease', points: { love: 5, fear: -10, awe: -20 }, lastsAs: 'love' },
];

/** The entry of a reading. */
export const readingInfo = (reading: Reading): ReadingInfo => READINGS[reading] as ReadingInfo;

/** Finds an event; undefined: it is forgotten. */
export type FindSeen = (id: EventId) => SeenEvent | undefined;

export const NO_BELIEFS: readonly Belief[] = Object.freeze([]);

function fail(what: string): never {
  throw new RangeError(what);
}

const within = (x: number, min: number, max: number): boolean =>
  Number.isInteger(x) && x >= min && x <= max;

/** The parts of a belief before they are checked: any numbers. */
export type RawBelief = {
  readonly [K in keyof Belief]: number | (K extends 'from' ? null : never);
};

/**
 * `raw` as a frozen copy: one rule for what the game makes and for what a save holds, so that
 * nothing is believed that could not be read again. Throws a `RangeError` on the first fault.
 */
export function checkedBelief(raw: RawBelief): Belief {
  const { event, reading, certainty, from, hops, tick, grown, why } = raw;
  if (!within(event, 1, MAX_ID)) fail('belief in nothing');
  if (!within(reading, 0, READINGS.length - 1)) fail('reading');
  if (!within(certainty, 1, 100)) fail('certainty');
  if (from !== null && !within(from, 1, MAX_ID)) fail('teller');
  if (!within(hops, from === null ? 0 : 1, from === null ? 0 : BELIEFS.maxHops)) fail('hops');
  if (!Number.isSafeInteger(tick)) fail('time of a belief');
  if (!within(grown, 0, BELIEFS.maxGrown)) fail('growth of a story');
  if (!within(why, 0, READING_REASON_NAMES.length - 1)) fail('reason');
  return Object.freeze({ event, reading, certainty, from, hops, tick, grown, why } as Belief);
}

/** What is left of each feeling after so many days, worked out once. */
const fadeTables: Readonly<Record<keyof Feelings, number[]>> = { love: [], fear: [], awe: [] };

/** How much of a feeling is left on day `day` of a belief since `tick`. */
function left({ tick }: Pick<Belief, 'tick'>, feeling: keyof Feelings, day: number): number {
  const days = Math.max(0, day - dayOf(tick));
  return (fadeTables[feeling][days] ??= BELIEFS.fade[feeling] ** days);
}

/** How strong a belief was when it was new: weight, certainty and growth, 0-160. */
const strength = ({ certainty, grown }: Belief, event: SeenEvent): number =>
  (eventWeight(event) * certainty * (1 + BELIEFS.grownBy * grown)) / 100;

/**
 * How much a belief is on somebody's mind on day `day`: what they keep, and tell of (M5-34). It fades
 * since they have it, or since `tick`.
 */
export function beliefWeight(
  belief: Belief,
  event: SeenEvent,
  day: number,
  tick: Tick = belief.tick,
): number {
  return strength(belief, event) * left({ tick }, readingInfo(belief.reading).lastsAs, day);
}

/** A belief with what it counts. One about a forgotten event counts nothing. */
interface Weighed {
  readonly belief: Belief;
  /** Of the event; -1: forgotten. */
  readonly kind: number;
  /** `strength`. */
  readonly size: number;
  /** `beliefWeight`. */
  readonly weight: number;
}

const weighed = (beliefs: readonly Belief[], find: FindSeen, day: number): readonly Weighed[] =>
  beliefs.map((belief) => {
    const event = find(belief.event);
    if (!event) return { belief, kind: -1, size: 0, weight: 0 };
    const size = strength(belief, event);
    const { lastsAs } = readingInfo(belief.reading);
    return { belief, kind: event.kind, size, weight: size * left(belief, lastsAs, day) };
  });

/**
 * What the belief `of` adds to the feelings on day `day`, being one of `all`. Of several of the same
 * kind and reading each further one counts less, the strongest first; as they fade alike, that order
 * never changes with the days.
 */
function shareOf(of: Weighed, all: readonly Weighed[], day: number): Feelings {
  const { belief, kind, size, weight } = of;
  const { points } = readingInfo(belief.reading);
  let counts = size / 100;
  for (const x of all) {
    if (x.kind !== kind || x.belief.reading !== belief.reading) continue;
    const isBefore = x.weight > weight || (x.weight === weight && x.belief.event < belief.event);
    if (isBefore) counts *= BELIEFS.repeat;
  }
  const share = (f: keyof Feelings): number =>
    points[f] === 0 ? 0 : points[f] * counts * left(belief, f, day);
  return { love: share('love'), fear: share('fear'), awe: share('awe') };
}

/** What each belief adds to the feelings on day `day`, in the order of `beliefs`. */
export function beliefShares(
  beliefs: readonly Belief[],
  find: FindSeen,
  day: number,
): readonly Feelings[] {
  const all = weighed(beliefs, find, day);
  return all.map((x) => shareOf(x, all, day));
}

/** `base` with `factor` of every share, each cut to 0-100. */
function added(base: Feelings, shares: readonly Feelings[], factor = 1): Feelings {
  const sum = (f: keyof Feelings): number =>
    Math.min(
      100,
      Math.max(
        0,
        shares.reduce((x, share) => x + factor * share[f], base[f]),
      ),
    );
  return Object.freeze({ love: sum('love'), fear: sum('fear'), awe: sum('awe') });
}

/** What a believer is made of. */
export type Mind = Pick<Person, 'feelings' | 'beliefs'>;

/**
 * What somebody feels for the god on day `day` (`dayOf`): the settled feelings and what they
 * believe. It follows from the saved state and the day alone, whenever it is worked out.
 */
export function feelingsOf({ feelings, beliefs }: Mind, find: FindSeen, day: number): Feelings {
  return beliefs.length === 0 ? feelings : added(feelings, beliefShares(beliefs, find, day));
}

/** `letGo` of a mind whose beliefs are `all`. */
function without<T extends Mind>(
  mind: T,
  all: readonly Weighed[],
  goes: (belief: Belief) => boolean,
  day: number,
): T {
  const gone = all.filter((x) => goes(x.belief));
  if (gone.length === 0) return mind;
  const shares = gone.map((x) => shareOf(x, all, day));
  const feelings = added(mind.feelings, shares, BELIEFS.settles);
  const beliefs = mind.beliefs.filter((b) => !gone.some((x) => x.belief === b));
  return { ...mind, feelings, beliefs: Object.freeze(beliefs) };
}

/** Without the beliefs that go: a part of what each added settles. The same object if none does. */
export function letGo<T extends Mind>(
  mind: T,
  goes: (belief: Belief) => boolean,
  find: FindSeen,
  day: number,
): T {
  if (!mind.beliefs.some(goes)) return mind;
  return without(mind, weighed(mind.beliefs, find, day), goes, day);
}

/**
 * With one more belief. One about the same event is replaced and leaves nothing: they have changed
 * their mind. Above the cap the lightest of the others is let go, never the new one, which may be
 * about something that has only just begun.
 */
export function withBelief<T extends Mind>(mind: T, raw: Belief, find: FindSeen, day: number): T {
  const belief = checkedBelief(raw);
  const at = mind.beliefs.findIndex((b) => b.event === belief.event);
  if (at >= 0) {
    const beliefs = mind.beliefs.map((b, i) => (i === at ? belief : b));
    return { ...mind, beliefs: Object.freeze(beliefs) };
  }
  let room = mind;
  while (room.beliefs.length >= BELIEFS.most) {
    const all = weighed(room.beliefs, find, day);
    const lightest = all.reduce((a, b) => (b.weight < a.weight ? b : a)).belief;
    room = without(room, all, (b) => b === lightest, day);
  }
  return { ...room, beliefs: Object.freeze([...room.beliefs, belief]) };
}

/**
 * Whether something that weighs so much on day `day` is worth a place: there is one free, or it
 * weighs more than the lightest they have. For what is only heard of; `withBelief` does not ask.
 */
export function hasRoomFor({ beliefs }: Mind, weight: number, find: FindSeen, day: number) {
  if (beliefs.length < BELIEFS.most) return true;
  return weighed(beliefs, find, day).some((x) => x.weight < weight);
}

/** Everyone lets go of the beliefs that `goes` names. The same object if nobody has any. */
export function letBeliefsGo(
  people: People,
  goes: (belief: Belief) => boolean,
  find: FindSeen,
  day: number,
): People {
  const persons = people.persons.map((p) => letGo(p, goes, find, day));
  return persons.every((p, i) => p === people.persons[i]) ? people : { ...people, persons };
}

/** At the start of a day: what hardly weighs any more is let go. */
export function fadeBeliefs(people: People, find: FindSeen, day: number): People {
  const isFaint = (b: Belief): boolean => {
    const event = find(b.event);
    return !event || beliefWeight(b, event, day) < BELIEFS.faint;
  };
  return letBeliefsGo(people, isFaint, find, day);
}
