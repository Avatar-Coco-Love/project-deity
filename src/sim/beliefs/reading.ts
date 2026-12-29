/**
 * How somebody reads an event (M5-33): one pure function for whoever saw it and for whoever is told
 * of it (M5-34). The true author is no term, and not even within reach: nobody can feel the truth.
 * See docs/ARCHITECTURE.md, "Beliefs".
 */

import { EventKind, Reading, type SeenEvent } from '../../shared/chronicle';
import { clamp } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import type { EntityId } from '../../shared/types';
import { EVENTS, type EventKindInfo, eventInfo } from '../chronicle';
import {
  type Feelings,
  type FindSeen,
  type People,
  type Person,
  ReadingReason,
  TRAITS,
  devotion,
} from '../people';
import { DOUBT, READING } from './params';

/** That an event helped or harmed them, or somebody they love or hate. */
export interface Touch {
  readonly how: 'helped' | 'harmed';
  readonly whom: 'self' | 'loved' | 'hated';
  readonly points: number;
}

/** What a reading depends on. */
export interface Reader extends Pick<Person, 'id' | 'traits'> {
  /** What they feel for the god now (`feelingsOf`). */
  readonly feelings: Feelings;
  /** `touchOf`. */
  readonly touch: Touch | null;
  /** `easedOf`. Default: nothing. */
  readonly eased?: number;
  /** `isAnswerTo`. Default: they had not prayed for it. */
  readonly prayed?: boolean;
  /** `isAnswerNear`, for whoever does not believe yet. Default: no. */
  readonly heard?: boolean;
  /**
   * How many things they have read each way: `easeBefore`, and `readBefore` of whoever does not believe
   * yet. Default: none.
   */
  readonly before?: Readonly<Partial<Record<Reading, number>>>;
}

export interface Judgement {
  readonly reading: Reading;
  /** 30 to 95, by the lead over the next reading. */
  readonly certainty: number;
  readonly why: ReadingReason;
}

/** The readings of each kind with their points, as a list: `EventKindInfo.readings`. */
const CHOICES: readonly (readonly (readonly [Reading, number])[] | null)[] = EVENTS.map(
  ({ readings }: EventKindInfo) =>
    readings
      ? Object.entries(readings).map(([r, points]) => [Number(r) as Reading, points] as const)
      : null,
);

/** Whether people wonder about such an event at all. */
export const isReadable = ({ kind }: Pick<SeenEvent, 'kind'>): boolean => CHOICES[kind] !== null;

type Pull = readonly (readonly [reading: Reading, share: number])[];
/** Where a touch pulls; only to what can be thought of the event (`EventKindInfo.readings`). */
const TOUCHED: Readonly<
  Record<Touch['how'], Readonly<Record<Touch['whom'], readonly [Pull, ReadingReason]>>>
> = {
  helped: {
    self: [[[Reading.Mercy, 1]], ReadingReason.Helped],
    loved: [[[Reading.Mercy, 1]], ReadingReason.LovedOneHelped],
    hated: [[[Reading.Neglect, 1]], ReadingReason.EnemyHelped],
  },
  harmed: {
    self: [
      [
        [Reading.Wrath, 1],
        [Reading.Neglect, 0.8],
      ],
      ReadingReason.Harmed,
    ],
    loved: [
      [
        [Reading.Wrath, 1],
        [Reading.Neglect, 0.8],
      ],
      ReadingReason.LovedOneHarmed,
    ],
    // It struck the right one.
    hated: [[[Reading.Mercy, 1]], ReadingReason.EnemyHarmed],
  },
};

const UNTOUCHED: readonly [Pull, ReadingReason] = [[], ReadingReason.Common];

const FELT = [
  ['love', Reading.Mercy, ReadingReason.Love],
  ['fear', Reading.Wrath, ReadingReason.Fear],
  ['awe', Reading.Wonder, ReadingReason.Awe],
] as const;

function characterOf(traits: Person['traits'], reading: Reading): number {
  let points = 0;
  for (const t of traits) {
    for (const e of TRAITS[t].effects) {
      if (e.on === 'reading' && e.reading === reading) points += e.points;
    }
  }
  return points;
}

/**
 * What `reader` makes of `event`: the reading with the highest score. `told`: the reading of whoever
 * told them. Null for an event nobody wonders about. No random stream, so nothing depends on order.
 */
export function readEvent(
  event: SeenEvent,
  reader: Reader,
  seed: number,
  told: Reading | null = null,
): Judgement | null {
  const choices = CHOICES[event.kind];
  if (!choices) return null;
  const {
    id,
    traits,
    feelings,
    touch,
    eased = 0,
    prayed = false,
    heard = false,
    before = {},
  } = reader;
  const [pull, touchReason] = touch ? TOUCHED[touch.how][touch.whom] : UNTOUCHED;
  let reading: Reading = Reading.Chance;
  let why: ReadingReason = ReadingReason.Common;
  let best = -Infinity;
  let second = -Infinity;
  for (const [r, base] of choices) {
    let score = base + READING.noise * hashToUnit(seed, event.id, id, r);
    // The base is the same for all, so it is no reason of theirs unless they have no other.
    let reason: ReadingReason = ReadingReason.Common;
    let most: number = READING.reason;
    const add = (points: number, because: ReadingReason): void => {
      score += points;
      if (points < most) return;
      most = points;
      reason = because;
    };
    add(characterOf(traits, r), ReadingReason.Character);
    const felt = FELT.find((f) => f[1] === r);
    if (felt) add((READING.feelings * feelings[felt[0]]) / 100, felt[2]);
    for (const [to, share] of pull) if (to === r) add((touch?.points ?? 0) * share, touchReason);
    if (r === Reading.Mercy) {
      add(READING.eased * eased, ReadingReason.Eased);
      if (prayed) add(READING.prayed, ReadingReason.Prayed);
      else if (heard) add(DOUBT.heard, ReadingReason.Heard);
    }
    if (told === r) add(READING.told, ReadingReason.Told);
    if (r !== Reading.Chance)
      score += DOUBT.again * clamp(before[r] ?? 0, -DOUBT.atMost, DOUBT.atMost);
    if (score > best) {
      second = best;
      best = score;
      reading = r;
      why = reason;
    } else second = Math.max(second, score);
  }
  const { unsure, perPoint, sure } = READING;
  const certainty = Math.round(Math.min(sure, unsure + perPoint * (best - second)));
  return { reading, certainty, why };
}

/** Whose kin and regard an event is held against. */
export type Neighbour = Pick<Person, 'id' | 'house' | 'parents' | 'spouse' | 'bonds'>;

/** Living persons whom an event helped or harmed, and how. */
export type Touched = readonly (readonly [Neighbour, Touch['how']])[];

/** The settlement somebody lives in, or null. */
export type LivesIn = (person: EntityId) => EntityId | null;
export const nowhere: LivesIn = () => null;

/** How much of a need (0-1) an event has eased for somebody: `EventKindInfo.eases`. */
export function easedOf(event: SeenEvent, person: EntityId, livesIn: LivesIn): number {
  if (eventInfo(event.kind).eases === undefined) return 0;
  const [place] = event.who;
  return place && livesIn(person) === place ? (event.numbers[0] ?? 0) / 100 : 0;
}

/**
 * Whether an event answered a prayer of somebody (M5-38), whoever sent it. The event names the first
 * open prayer it answered; all others of its settlement for the same need, said between that one and
 * the event, were open too, as ids go up. So one shower answers many, and nothing has to be kept.
 */
export function isAnswerTo(
  event: SeenEvent,
  { id, history }: Pick<Person, 'id' | 'history'>,
  find: FindSeen,
): boolean {
  if (event.cause === null || eventInfo(event.kind).answers === undefined) return false;
  const first = find(event.cause);
  if (first?.kind !== EventKind.Prayed) return false;
  if (first.who[0] === id) return true;
  return history.some((h) => {
    if (h <= first.id || h >= event.id) return false;
    const own = find(h);
    return (
      own?.kind === EventKind.Prayed &&
      own.who[0] === id &&
      own.who[1] === first.who[1] &&
      own.numbers[0] === first.numbers[0]
    );
  });
}

/** Whether it may have answered a prayer. */
const isAnswer = ({ cause, kind }: SeenEvent): boolean =>
  cause !== null && eventInfo(kind).answers !== undefined;

/** Raised or lowered, it is the same wonder. */
const wonderOf = (kind: EventKind): EventKind =>
  kind === EventKind.LandLowered ? EventKind.LandRaised : kind;

/**
 * `Reader.before` of somebody who hears of `event`: every mercy counts, if somebody had prayed for this
 * one, or whatever a god did would soon be kind. Wonders of other kinds count
 * for this one, but the same again counts against it: soon it is only how things are here. Fear needs
 * no such proof, but blow upon blow of one kind within hours is a thunderstorm and nobody's anger.
 */
export function readBefore(
  { beliefs }: Pick<Person, 'beliefs'>,
  event: SeenEvent,
  find: FindSeen,
): Partial<Record<Reading, number>> {
  const others = new Set<EventKind>();
  const own = wonderOf(event.kind);
  let [mercies, same, soon] = [0, 0, 0];
  for (const { reading, event: id } of beliefs) {
    if (reading === Reading.Mercy) mercies++;
    if (id === event.id) continue;
    const seen = find(id);
    if (!seen) continue;
    if (seen.kind === event.kind)
      soon += Math.max(0, 1 - Math.abs(event.tick - seen.tick) / DOUBT.soonTicks);
    if (reading !== Reading.Wonder) continue;
    if (wonderOf(seen.kind) === own) same++;
    else others.add(wonderOf(seen.kind));
  }
  return {
    [Reading.Mercy]: isAnswer(event) ? mercies : 0,
    [Reading.Wonder]: others.size - DOUBT.same * same,
    [Reading.Wrath]: -DOUBT.soon * soon,
  };
}

/**
 * For everyone, believers too (M5-59): each gift of this kind they know of brings them nearer to
 * leaving the work to the god, unless they had asked for this one.
 */
export function easeBefore(
  { beliefs }: Pick<Person, 'beliefs'>,
  event: SeenEvent,
  find: FindSeen,
): Partial<Record<Reading, number>> {
  if (eventInfo(event.kind).readings?.[Reading.Ease] === undefined || isAnswer(event)) return {};
  let gifts = 0;
  for (const b of beliefs) {
    const e = b.event === event.id ? undefined : find(b.event);
    // Several at once are one event that has counted them.
    if (e?.kind === event.kind) gifts += e.numbers[1] ?? 1;
  }
  // One gift is no habit yet.
  return { [Reading.Ease]: gifts / 2 };
}

/**
 * What doubt leaves of a certainty or a trust, `least` to 1. Love and awe drive it out; whoever is
 * only afraid still looks for another reason.
 */
export const inDoubt = (least: number, { love, awe }: Feelings): number =>
  Math.min(1, least + ((1 - least) * devotion({ love, fear: 0, awe })) / DOUBT.goneAt);

/** Whether it answered a prayer of somebody in the settlement they live in (M5-40). */
export function isAnswerNear(
  event: SeenEvent,
  person: EntityId,
  find: FindSeen,
  livesIn: LivesIn,
): boolean {
  const prayer = isAnswer(event) && event.cause !== null ? find(event.cause) : undefined;
  return prayer?.kind === EventKind.Prayed && prayer.who[1] === livesIn(person);
}

/** Whom of the living it helped or harmed: `EventPart.touched`. */
export function touchedBy(
  event: SeenEvent,
  { persons }: Pick<People, 'persons'>,
  livesIn: LivesIn = nowhere,
): Touched {
  const parts = eventInfo(event.kind).who;
  return event.who.flatMap((target, i) => {
    const part = parts[i];
    const how = part?.touched;
    if (target === null || !part || !how) return [];
    const { is } = part;
    if (is === 'effigy') return [];
    const idOf = (p: Neighbour): EntityId | null =>
      is === 'person' ? p.id : is === 'house' ? p.house : livesIn(p.id);
    return persons.filter((p) => idOf(p) === target).map((p) => [p, how] as const);
  });
}

/** Spouses, parents and children, siblings and half-siblings. */
export function isKin(a: Neighbour, b: Neighbour): boolean {
  const has = (list: readonly EntityId[], id: EntityId): boolean => list.includes(id);
  return (
    a.spouse === b.id ||
    has(a.parents, b.id) ||
    has(b.parents, a.id) ||
    a.parents.some((p) => has(b.parents, p))
  );
}

/** How an event touches `person`: of several ways the one that weighs most. */
export function touchOf(person: Neighbour, touched: Touched): Touch | null {
  // Nothing weighs more; and nobody compares a whole village with itself.
  const own = touched.find(([other]) => other.id === person.id);
  if (own) return { how: own[1], whom: 'self', points: READING.self };
  let most: Touch | null = null;
  const consider = (touch: Touch): void => {
    if (touch.points > (most?.points ?? 0)) most = touch;
  };
  for (const [other, how] of touched) {
    if (isKin(person, other)) consider({ how, whom: 'loved', points: READING.kin });
    const regard = person.bonds.find((b) => b.to === other.id)?.regard ?? 0;
    const points = (READING.bond * Math.abs(regard)) / 100;
    consider({ how, whom: regard > 0 ? 'loved' : 'hated', points });
  }
  return most;
}
