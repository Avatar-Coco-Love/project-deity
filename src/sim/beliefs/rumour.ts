/**
 * How stories pass from one to the next (M5-34): once per game hour everyone awake and in company
 * tells somebody near of what weighs most on their mind. Only what they make of it and how large it
 * has grown can change on the way, never whom or where it happened. No random stream and no state
 * of its own, so nothing depends on speed, order or saving. See docs/ARCHITECTURE.md, "Beliefs".
 */

import { type EventId, Reading, type SeenEvent } from '../../shared/chronicle';
import type { StoryToldEvent } from '../../shared/events';
import { hash32, hashToUnit } from '../../shared/rng';
import type { EntityId, Tick } from '../../shared/types';
import { dayOf } from '../clock';
import {
  type WalkPose,
  type Whereabouts,
  createWalkPose,
  isAsleep,
  isIndoors,
  metresBetween,
  walkPose,
} from '../movement';
import {
  BELIEFS,
  type Belief,
  type Feud,
  type FindSeen,
  type People,
  type Person,
  TRAITS,
  ageAt,
  beliefWeight,
  feelingsOf,
  hasRoomFor,
  withBelief,
} from '../people';
import { DOUBT, READING, RUMOUR } from './params';
import {
  easedOf,
  inDoubt,
  isAnswerNear,
  isAnswerTo,
  isKin,
  easeBefore,
  readBefore,
  nowhere,
  readEvent,
  touchOf,
  touchedBy,
} from './reading';
import { type Scene, nobody } from './witness';

/** Other uses of the same numbers than the noise of a reading and the chance to notice. */
const Use = { Listener: -2, Growth: -3 } as const;

/** Sum of what the traits of a person add to how they hear (`trust`) or tell (`growth`) stories. */
function leaning(traits: Person['traits'], on: 'trust' | 'growth'): number {
  let points = 0;
  for (const t of traits) for (const e of TRAITS[t].effects) if (e.on === on) points += e.points;
  return points / 100;
}

/** How far `listener` believes what `teller` says, 0-1. Below `RUMOUR.trust.least`: not at all. */
export function trustIn(teller: Person, listener: Person, feuds: readonly Feud[]): number {
  const { base, kin, bond, feud } = RUMOUR.trust;
  const [a, b] = [teller.house, listener.house];
  const regard = listener.bonds.find((x) => x.to === teller.id)?.regard ?? 0;
  const atOdds = a !== b && feuds.some(({ houses }) => houses.includes(a) && houses.includes(b));
  const trust =
    base +
    (isKin(teller, listener) ? kin : 0) +
    (bond * regard) / 100 -
    (atOdds ? feud : 0) +
    leaning(listener.traits, 'trust');
  return Math.min(1, Math.max(0, trust));
}

/** What came of a telling, for the listener. */
export type Heard = StoryToldEvent['heard'];

interface Hearing {
  readonly listener: Person;
  readonly heard: Heard;
}

/** What `listener` makes of the belief `told` of `teller` about `event`. */
function hear(
  event: SeenEvent,
  told: Belief,
  teller: Person,
  listener: Person,
  people: People,
  { seed, tick, find, livesIn = nowhere, doubts = nobody }: Omit<Scene, 'whereabouts'>,
): Hearing {
  const isDoubter = doubts(listener.id);
  const doubt = isDoubter ? inDoubt(DOUBT.trust, feelingsOf(listener, find, dayOf(tick))) : 1;
  const trust = trustIn(teller, listener, people.feuds) * doubt;
  if (trust < RUMOUR.trust.least) return { listener, heard: 'doubted' };
  const day = dayOf(tick);
  const own = listener.beliefs.find((b) => b.event === event.id);
  const unmoved: Hearing = { listener, heard: 'unmoved' };
  if (own?.reading === told.reading) {
    // An echo of what one of them told the other proves nothing.
    if (own.from === teller.id || told.from === listener.id) return unmoved;
    const lack = READING.sure - own.certainty;
    const certainty = own.certainty + Math.round(lack * RUMOUR.surer * trust);
    if (certainty <= own.certainty) return unmoved;
    return { listener: withBelief(listener, { ...own, certainty }, find, day), heard: 'surer' };
  }
  const certainty = Math.max(1, Math.round(told.certainty * trust * RUMOUR.keeps));
  if (own) {
    // Own eyes do not protect a shrug: whoever thought nothing of it can be talked into a miracle.
    const eyes = own.from === null && own.reading !== Reading.Chance ? RUMOUR.ownEyes : 1;
    if (certainty <= own.certainty * eyes) return unmoved;
  } else {
    // Old or doubtful news is not worth a place in their mind, so no story goes on for ever.
    const weight = sinceItHappened({ ...told, certainty }, event, day);
    if (weight < RUMOUR.stale || !hasRoomFor(listener, weight, find, day)) return unmoved;
  }
  const before = own
    ? { ...listener, beliefs: listener.beliefs.filter((b) => b !== own) }
    : listener;
  const judged = readEvent(
    event,
    {
      id: listener.id,
      traits: listener.traits,
      feelings: feelingsOf(before, find, day),
      touch: touchOf(listener, touchedBy(event, people, livesIn)),
      eased: easedOf(event, listener.id, livesIn),
      prayed: isAnswerTo(event, listener, find),
      before: {
        ...easeBefore(before, event, find),
        ...(isDoubter && readBefore(before, event, find)),
      },
      heard: isDoubter && isAnswerNear(event, listener.id, find, livesIn),
    },
    seed,
    told.reading,
  );
  // That it was a miracle convinces nobody that it was none.
  if (!judged || (own && (judged.reading === own.reading || judged.reading === Reading.Chance))) {
    return unmoved;
  }
  const chance = RUMOUR.growth + leaning(teller.traits, 'growth');
  const grows = hashToUnit(seed, event.id, listener.id, teller.id, Use.Growth) < chance;
  const belief: Belief = {
    event: event.id,
    reading: judged.reading,
    certainty,
    from: teller.id,
    hops: Math.min(BELIEFS.maxHops, told.hops + 1),
    tick,
    grown: Math.min(BELIEFS.maxGrown, told.grown + (grows ? 1 : 0)),
    why: judged.why,
  };
  return {
    listener: withBelief(listener, belief, find, day),
    heard: own ? 'turned' : 'new',
  };
}

/** How much a story weighs when told: it fades from the day it happened, not from when they heard. */
const sinceItHappened = (belief: Belief, event: SeenEvent, day: number): number =>
  beliefWeight(belief, event, day, event.tick);

interface Story {
  readonly belief: Belief;
  readonly event: SeenEvent;
  readonly weight: number;
}

/** What somebody could tell on `day`, the heaviest first. */
export function storiesOf(
  { beliefs }: Pick<Person, 'beliefs'>,
  find: FindSeen,
  day: number,
): readonly Story[] {
  const stories: Story[] = [];
  for (const belief of beliefs) {
    if (belief.reading === Reading.Chance || belief.certainty < RUMOUR.certain) continue;
    const event = find(belief.event);
    if (!event) continue;
    const weight = sinceItHappened(belief, event, day);
    if (weight >= RUMOUR.stale) stories.push({ belief, event, weight });
  }
  return stories.sort((a, b) => b.weight - a.weight || a.event.id - b.event.id);
}

/** Whether `tick` is the one of its hour at which this person tells something. */
export const isTellingTick = (id: EntityId, tick: Tick): boolean =>
  (tick + id) % RUMOUR.everyTicks === 0;

const here = createWalkPose();
const there = createWalkPose();

/** Whether two people can talk, of whom the first stands at `at`: out of doors, or in one hut. */
function isInReach(inside: boolean, at: WalkPose, w: Whereabouts, tick: Tick): boolean {
  if (isIndoors(w, tick) !== inside) return false;
  return metresBetween(at, walkPose(w.walk, tick, there)) <= (inside ? RUMOUR.hutM : RUMOUR.reachM);
}

/** Whom `teller` talks to: by hash one of those awake and near who are old enough, or nobody. */
function listenerFor(
  teller: Person,
  { persons }: People,
  { seed, tick, whereabouts }: Omit<Scene, 'find' | 'livesIn'>,
): Person | null {
  const own = whereabouts.find((w) => w.id === teller.id);
  if (!own || isAsleep(own, tick)) return null;
  const inside = isIndoors(own, tick);
  walkPose(own.walk, tick, here);
  const draw = hash32(seed, teller.id, tick, Use.Listener);
  let chosen: Person | null = null;
  let least = Infinity;
  for (const w of whereabouts) {
    if (w === own) continue;
    // The lot first: whoever has a higher one than somebody near need not be looked at. No two
    // have the same: different numbers have different hashes.
    const lot = hash32(draw ^ w.id);
    if (lot >= least) continue;
    if (isAsleep(w, tick) || !isInReach(inside, here, w, tick)) continue;
    const person = persons.find((p) => p.id === w.id);
    if (!person || ageAt(person, tick) < BELIEFS.fromAge) continue;
    chosen = person;
    least = lot;
  }
  return chosen;
}

export interface Telling {
  /** The same object if nobody changed their mind. */
  readonly people: People;
  /** Who told whom, also if it was not believed. */
  readonly told: readonly StoryToldEvent[];
}

/**
 * Each of `tellers` (`isTellingTick`) tells a story: of what weighs most what the listener has not
 * heard yet, else what weighs most. One after the other by id, whatever the order of the lists.
 */
export function tellStories(people: People, tellers: readonly EntityId[], scene: Scene): Telling {
  const { tick, find } = scene;
  const day = dayOf(tick);
  const told: StoryToldEvent[] = [];
  let now = people;
  for (const id of [...tellers].sort((a, b) => a - b)) {
    const teller = now.persons.find((p) => p.id === id);
    const stories = teller ? storiesOf(teller, find, day) : [];
    if (!teller || stories.length === 0) continue;
    const listener = listenerFor(teller, now, scene);
    if (!listener) continue;
    const isNews = ({ event }: Story): boolean =>
      !listener.beliefs.some((b) => b.event === event.id);
    const { belief, event } = stories.find(isNews) ?? (stories[0] as Story);
    const result = hear(event, belief, teller, listener, now, scene);
    told.push({
      type: 'StoryTold',
      teller: id,
      listener: listener.id,
      event: event.id,
      reading: belief.reading,
      heard: result.heard,
      tick,
    });
    if (result.listener === listener) continue;
    const persons = [...now.persons];
    persons[persons.indexOf(listener)] = result.listener;
    now = { ...now, persons };
  }
  return { people: now, told };
}

/** How a story came to somebody, back to where it can be followed no further. */
export interface Chain {
  /** From them back: each heard it from the next. */
  readonly links: readonly { readonly id: EntityId; readonly belief: Belief }[];
  /**
   * - `witness`: the last one saw it;
   * - `differs`: whom they have it from has heard it anew or changed their mind since;
   * - `forgotten`: whom they have it from believes nothing about it any more;
   * - `gone`: whom they have it from is dead or not known any more.
   */
  readonly end: 'witness' | 'differs' | 'forgotten' | 'gone';
  /** Whom the last one has it from; null: saw it. */
  readonly from: EntityId | null;
}

/**
 * Whom `id` has the story of `event` from, and they from whom, or null if they believe nothing about
 * it. It is followed only while `hops` falls, so it never goes round.
 */
export function chainOf(
  { persons }: Pick<People, 'persons'>,
  id: EntityId,
  event: EventId,
): Chain | null {
  const believer = (of: EntityId) => persons.find((p) => p.id === of);
  const about = (p: Person | undefined) => p?.beliefs.find((b) => b.event === event);
  let belief = about(believer(id));
  if (!belief) return null;
  const links = [{ id, belief }];
  for (;;) {
    const { from, hops }: Belief = belief;
    if (from === null) return { links, end: 'witness', from };
    const teller = believer(from);
    if (!teller) return { links, end: 'gone', from };
    const theirs = about(teller);
    if (!theirs) return { links, end: 'forgotten', from };
    if (theirs.hops >= hops) return { links, end: 'differs', from };
    links.push({ id: from, belief: theirs });
    belief = theirs;
  }
}
