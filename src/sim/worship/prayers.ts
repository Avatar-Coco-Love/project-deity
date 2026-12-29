/**
 * Prayers for something (M5-38): who asks for what, when, and how it ends. A prayer is an event
 * (`EventKind.Prayed`); what is kept beside the chronicle is only which are still open. Pure. See
 * docs/systems/chronicle.md, "Prayers".
 */

import type { MiracleKind } from '../../shared/commands';
import { type ChronicleEvent, EventKind, type EventId } from '../../shared/chronicle';
import {
  LOST_SIGN,
  PRAYER_SIGN,
  type SignMark,
  WAY_SIGN,
  WOOD_SIGN,
} from '../../shared/readingMarks';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import { type Chronicle, eventInfo, findEvent } from '../chronicle';
import { NEEDS, Need, type Needs, Plea } from '../daily';
import { Resource, type SettlementView } from '../settlements';
import { mealUnits } from '../settlements/resources';
import { PRAYER } from './params';

/** A prayer nobody has answered yet. */
export interface OpenPrayer {
  /** The `Prayed`. */
  readonly event: EventId;
  /** The tick at which it goes unanswered. */
  readonly until: Tick;
  /** Of the event: whose prayer it is, where they live and what they lack. */
  readonly person: EntityId;
  readonly settlement: EntityId;
  readonly need: Plea;
}

/** What a save holds of it; the rest is in the event. */
export type SavedPrayer = Pick<OpenPrayer, 'event' | 'until'>;

/** A need people pray about, because the god has a power for it, or a hand (M5-58). */
export interface PrayedFor {
  readonly need: Plea;
  /** Over whoever prays for it, and on their card. */
  readonly sign: SignMark;
  /** The powers that ease it, the best first; none: the hand itself does. */
  readonly miracles: readonly MiracleKind[];
  /** Where they would (M5-40); null: nowhere now. */
  readonly place: (
    s: Pick<SettlementView, 'home' | 'cutOff' | 'lost' | 'cold'>,
  ) => SurfacePoint | null;
  /** Whether they lack it still, though help may be on its way (M5-45). */
  readonly isThere: (s: Pick<SettlementView, 'sky' | 'cutOff' | 'lost' | 'cold'>) => boolean;
  /** Whether help can come and is not coming already. */
  readonly isOpen: (s: Pick<SettlementView, 'sky' | 'cutOff' | 'lost' | 'cold'>) => boolean;
  /** All of them are running short: they ask for it when they pray. */
  readonly isShort: (s: Pick<SettlementView, 'stores' | 'cutOff' | 'won'>) => boolean;
  /** One of them can do nothing about it any more, though it is urgent: they ask at any hour. */
  readonly isDire: (s: Pick<SettlementView, 'stocks'>, needs: Needs, adult: boolean) => boolean;
}

/**
 * What people pray for. A need that is missing here has no power that eases it, so nobody prays for
 * it: a new power adds its entry. Which events answer it: `EventKindInfo.answers`.
 */
export const PRAYED_FOR: readonly PrayedFor[] = [
  {
    need: Plea.Water,
    sign: PRAYER_SIGN,
    miracles: ['rain'],
    place: ({ home }) => home,
    isThere: ({ sky }) => sky.dry !== null,
    isOpen: ({ sky }) => sky.dry !== null && sky.rain === null && sky.storm === null,
    // Whoever prays alone asks for it as long as the spell lasts (M5-40).
    isShort: ({ stores, won }) =>
      won === null || (stores[Resource.Water]?.days ?? Infinity) < PRAYER.waterDays,
    isDire: ({ stocks }, needs, adult) =>
      (needs[Need.Thirst] ?? 0) >= (NEEDS[Need.Thirst]?.urgent ?? Infinity) &&
      (stocks[Resource.Water] ?? 0) < mealUnits(Resource.Water, adult),
  },
  {
    need: Plea.Way,
    sign: WAY_SIGN,
    miracles: ['lowerLand', 'raiseLand'],
    place: ({ cutOff }) => cutOff?.at ?? null,
    isThere: ({ cutOff }) => cutOff !== null,
    isOpen: ({ cutOff }) => cutOff !== null,
    // As long as it lasts, whatever is in the store: every jar costs them an hour.
    isShort: () => true,
    // It does not bring water at once.
    isDire: () => false,
  },
  {
    need: Plea.Lost,
    sign: LOST_SIGN,
    miracles: [],
    place: ({ lost }) => lost?.at ?? null,
    isThere: ({ lost }) => lost !== null,
    isOpen: ({ lost }) => lost !== null,
    // Until they are home.
    isShort: () => true,
    isDire: () => false,
  },
  {
    need: Plea.Wood,
    sign: WOOD_SIGN,
    miracles: [],
    place: ({ home }) => home,
    isThere: ({ cold }) => cold !== null,
    isOpen: ({ cold }) => cold !== null,
    // Until a fire burns again.
    isShort: () => true,
    isDire: () => false,
  },
];

/** The entry of a need, if there is a power for it. */
export const prayedFor = (need: Plea): PrayedFor | undefined =>
  PRAYED_FOR.find((p) => p.need === need);

/** The open prayer that `event` stands for; null: it is none. */
export function openPrayerOf(
  { id, kind, who, numbers, tick }: ChronicleEvent,
  until: Tick = tick + PRAYER.openTicks,
): OpenPrayer | null {
  const [person, settlement] = who;
  if (kind !== EventKind.Prayed || !person || !settlement) return null;
  return Object.freeze({
    ...{ event: id, until, person, settlement },
    need: numbers[0] as Plea,
  });
}

/** `saved` with what the chronicle knows of it. Throws if a prayer is none, or is over at `now`. */
export function readPrayers(raw: unknown, chronicle: Chronicle, now: Tick): readonly OpenPrayer[] {
  const fail = (): never => {
    throw new RangeError('prayers');
  };
  if (!Array.isArray(raw)) return fail();
  let last = 0;
  return Object.freeze(
    Array.from(raw as unknown[], (item) => {
      const { event: id, until } = (item ?? {}) as Record<string, unknown>;
      // In the order they were said.
      if (typeof id !== 'number' || !(id > last)) return fail();
      last = id;
      const event = findEvent(chronicle, id as EventId);
      if (!event || typeof until !== 'number' || !Number.isInteger(until)) return fail();
      if (until <= now || until > event.tick + PRAYER.openTicks) return fail();
      return openPrayerOf(event, until) ?? fail();
    }),
  );
}

/**
 * What became of a prayer (M5-09). `came`: something that answers it has come, whoever sent it;
 * `nothing`: its day went by. Null: the records do not tell any more.
 */
export type PrayerOutcome = 'open' | 'came' | 'nothing' | null;

/**
 * There are two ways for a prayer to close, both in `system.ts`. Any event that answers its need in
 * its settlement closes all that are open there, though it names only the first of them as its cause;
 * so it answered this one if it came within its day. Else that day ends with `PrayerUnanswered`, whose
 * cause is this one. Nobody takes a prayer back, and a second one does not replace the first.
 */
export function outcomeOf(
  own: ChronicleEvent,
  { events }: Pick<Chronicle, 'events'>,
  prayers: readonly Pick<OpenPrayer, 'event'>[],
): PrayerOutcome {
  if (prayers.some((p) => p.event === own.id)) return 'open';
  const [settlement, need] = [own.who[1], own.numbers[0]];
  const until = own.tick + PRAYER.openTicks;
  let hasCome = false;
  for (const e of events) {
    if (e.id <= own.id) continue;
    if (e.kind === EventKind.PrayerUnanswered) {
      if (e.cause === own.id) return 'nothing';
      continue;
    }
    if (eventInfo(e.kind).answers !== need || e.who[0] !== settlement) continue;
    // In its last tick it may have been over already: then only its name on the answer is a proof.
    hasCome ||= e.tick < until || e.cause === own.id;
  }
  return hasCome ? 'came' : null;
}
