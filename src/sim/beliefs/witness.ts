/**
 * Who saw an event, and what they make of it (M5-33). Decided once, in the tick it is recorded in.
 * Nobody lists the witnesses: a belief that came from nobody says it. See docs/ARCHITECTURE.md,
 * "Beliefs".
 */

import { type EventKind, Reading, type SeenEvent } from '../../shared/chronicle';
import { hashToUnit } from '../../shared/rng';
import type { EntityId, Tick } from '../../shared/types';
import { eventInfo } from '../chronicle';
import { dayOf } from '../clock';
import {
  type Whereabouts,
  createWalkPose,
  isAsleep,
  isIndoors,
  metresBetween,
  walkPose,
} from '../movement';
import {
  BELIEFS,
  type Feelings,
  type FindSeen,
  type People,
  type Person,
  ageAt,
  feelingsOf,
  withBelief,
} from '../people';
import { DOUBT, NOTICE } from './params';
import {
  type Judgement,
  type LivesIn,
  easedOf,
  isAnswerNear,
  isAnswerTo,
  isReadable,
  inDoubt,
  nowhere,
  easeBefore,
  readBefore,
  readEvent,
  touchOf,
  touchedBy,
} from './reading';

/** What decides who sees something at a moment. */
export interface Scene {
  /** The world's seed as a number (`hashString`). */
  readonly seed: number;
  /** The moment, at which the event was recorded. */
  readonly tick: Tick;
  /** Whoever is missing has no place and sees nothing. */
  readonly whereabouts: readonly Whereabouts[];
  /** Finds what they believe something about already. */
  readonly find: FindSeen;
  /** Default: nobody lives in a settlement. */
  readonly livesIn?: LivesIn;
  /** Whether somebody is of a village that does not believe yet (`DOUBT`, M5-40). Default: nobody. */
  readonly doubts?: (person: EntityId) => boolean;
}

/** Another use of the same event and person than the noise of a reading, whose last number is >= 0. */
const NOTICES = -1;
const pose = createWalkPose();

/** How likely somebody notices an event with a place, 0-1. */
export function chanceToNotice(event: SeenEvent, w: Whereabouts, tick: Tick): number {
  if (!event.at) return 0;
  const { seenFromM, loud } = eventInfo(event.kind);
  const share = isAsleep(w, tick)
    ? loud
      ? NOTICE.asleep
      : 0
    : isIndoors(w, tick)
      ? NOTICE.indoors
      : NOTICE.outdoors;
  if (share === 0 || seenFromM === 0) return 0;
  const [x, y, z] = event.at;
  const metres = metresBetween(walkPose(w.walk, tick, pose), { x, y, z });
  return share * Math.max(0, 1 - metres / seenFromM);
}

export const nobody = (): boolean => false;

/** What somebody who does not believe yet makes of an event: a shrug is as sure as ever. */
const doubted = (judged: Judgement, felt: Feelings): Judgement =>
  judged.reading === Reading.Chance
    ? judged
    : {
        ...judged,
        certainty: Math.max(
          1,
          Math.round(judged.certainty * inDoubt(DOUBT.certainty[judged.reading], felt)),
        ),
      };

/** Everyone after `event`: whoever took part or noticed it has a belief about it. */
export function witness(event: SeenEvent, people: People, scene: Scene): People {
  if (!isReadable(event)) return people;
  const { seed, tick, whereabouts, find, livesIn = nowhere, doubts = nobody } = scene;
  const { who: parts, enough } = eventInfo(event.kind);
  const storiesOf = (p: Person, kind: EventKind): number =>
    p.beliefs.filter((b) => b.event !== event.id && find(b.event)?.kind === kind).length;
  const tookPart = (p: Person): boolean =>
    event.who.some((id, i) => {
      const is = parts[i]?.is;
      return (
        id !== null &&
        ((is === 'person' && id === p.id) ||
          (is === 'house' && id === p.house) ||
          (is === 'settlement' && parts[i]?.touched && id === livesIn(p.id)))
      );
    });
  const places = new Map(whereabouts.map((w) => [w.id, w]));
  const touched = touchedBy(event, people, livesIn);
  const day = dayOf(tick);
  let seen = false;
  const persons = people.persons.map((p) => {
    if (ageAt(p, tick) < BELIEFS.fromAge) return p;
    if (!tookPart(p)) {
      const w = places.get(p.id);
      if (!w || hashToUnit(seed, event.id, p.id, NOTICES) >= chanceToNotice(event, w, tick))
        return p;
      if (enough !== undefined && storiesOf(p, event.kind) >= enough) return p;
    }
    const isDoubter = doubts(p.id);
    const reader = {
      id: p.id,
      traits: p.traits,
      feelings: feelingsOf(p, find, day),
      touch: touchOf(p, touched),
      eased: easedOf(event, p.id, livesIn),
      prayed: isAnswerTo(event, p, find),
      before: { ...easeBefore(p, event, find), ...(isDoubter && readBefore(p, event, find)) },
      heard: isDoubter && isAnswerNear(event, p.id, find, livesIn),
    };
    const read = readEvent(event, reader, seed);
    if (!read) return p;
    const judged = isDoubter ? doubted(read, reader.feelings) : read;
    seen = true;
    const belief = { event: event.id, ...judged, from: null, hops: 0, tick, grown: 0 };
    return withBelief(p, belief, find, day);
  });
  return seen ? { ...people, persons } : people;
}
