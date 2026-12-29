/**
 * Worship and prayers (M5-38): faith comes from people. Whoever spends the hour of worship so adds to
 * what it brings, by their devotion; whoever lacks what a power of the god could give prays for it.
 * Pure and deterministic, stepped from `Sim.tick()` after everyone has moved.
 * See docs/systems/god-powers.md, "Faith", and docs/systems/chronicle.md, "Prayers".
 */

import { Author, type ChronicleEvent, type EventId, EventKind } from '../../shared/chronicle';
import type { EntityId, Tick } from '../../shared/types';
import { type ChronicleStore, eventFinder, eventInfo } from '../chronicle';
import { dayOf } from '../clock';
import { Plea } from '../daily';
import type { FaithStore } from '../faith';
import { type MovementSystem, arrivalTick, isAsleep } from '../movement';
import { type Person, devotion, feelingsOf, isAdult, remember } from '../people';
import type { SettlementSystem, SettlementView } from '../settlements';
import { PRAYER, WORSHIP } from './params';
import { type OpenPrayer, PRAYED_FOR, openPrayerOf } from './prayers';
import { type Worship, addWorship } from './tally';

export interface WorshipSystem {
  /** By settlement: a new array whenever it changes. */
  readonly worships: readonly Worship[];
  /** Open prayers in the order they were said: a new array whenever it changes. */
  readonly prayers: readonly OpenPrayer[];
  /** At every tick the clock reaches, after everyone has moved. */
  advance(tick: Tick): void;
  /** Somebody prays for it now, whatever keeps others from it (the opening, M5-40). */
  ask(id: EntityId, need: Plea, tick: Tick): void;
  /**
   * The first open prayer of a settlement that an event of this kind answers, the cause of that event;
   * null: nobody has prayed for it.
   */
  askedFor(settlement: EntityId, kind: EventKind): EventId | null;
  /** Such an event has come: every prayer there that it answers is over. */
  answered(settlement: EntityId, kind: EventKind): void;
}

export interface WorshipSystemOptions {
  readonly faith: Pick<FaithStore, 'gain'>;
  readonly settlements: Pick<SettlementSystem, 'people' | 'settlements' | 'change'>;
  readonly movement: Pick<MovementSystem, 'turnsAt' | 'whereIs' | 'isWorshipping' | 'isVisiting'>;
  readonly chronicle: Pick<ChronicleStore, 'chronicle' | 'record'>;
  /** Whether a miracle can reach a settlement at all. */
  readonly isInReach: (s: SettlementView) => boolean;
  /** Who holds on to the god for all of them (M5-40): they ask, however little they feel. */
  readonly isLast?: (id: EntityId, settlement: EntityId) => boolean;
  /** Of a saved world. Default: none. */
  readonly worships?: readonly Worship[] | undefined;
  readonly prayers?: readonly OpenPrayer[] | undefined;
}

export function createWorshipSystem(options: WorshipSystemOptions): WorshipSystem {
  const { faith, settlements, movement, chronicle } = options;
  let worships: readonly Worship[] = options.worships ?? Object.freeze([]);
  let prayers: readonly OpenPrayer[] = options.prayers ?? Object.freeze([]);

  const answers = (kind: EventKind) => {
    const need = eventInfo(kind).answers;
    return (settlement: EntityId, p: OpenPrayer): boolean =>
      p.settlement === settlement && p.need === need;
  };

  /** What brought the need about, if it is told: the dry spell, the steep ground, who is missing, the last wood. */
  const causeOf = ({ id, sky, cutOff, lost, cold }: SettlementView, need: Plea): EventId | null => {
    const [kind, since] =
      need === Plea.Way
        ? [EventKind.WayCut, cutOff?.since ?? null]
        : need === Plea.Lost
          ? [EventKind.WentMissing, lost?.since ?? null]
          : need === Plea.Wood
            ? [EventKind.WoodGone, cold?.since ?? null]
            : [EventKind.DrySpell, sky.dry];
    return (
      chronicle.chronicle.events.find((e) => e.kind === kind && e.who[0] === id && e.tick === since)
        ?.id ?? null
    );
  };

  /**
   * Whether they have no reason to ask, or no heart to: help came so lately that more of it would be
   * the same event, or a prayer has just gone unanswered.
   */
  const isQuiet = (s: SettlementView, need: Plea, tick: Tick): boolean =>
    chronicle.chronicle.events.some(({ kind, who, numbers, tick: then }) => {
      if (kind === EventKind.PrayerUnanswered) {
        return who[1] === s.id && numbers[0] === need && tick - then < PRAYER.quietTicks;
      }
      const { answers: answered, mergeWithin } = eventInfo(kind);
      return answered === need && who[0] === s.id && tick - then <= (mergeWithin?.ticks ?? 0);
    });

  /** Whether they have asked for it in the last days. */
  const hasAsked = (
    { history }: Person,
    need: Plea,
    within: number,
    tick: Tick,
    find: Find,
  ): boolean =>
    history.some((id) => {
      const e = find(id);
      return e?.kind === EventKind.Prayed && e.numbers[0] === need && tick - e.tick < within;
    });

  type Find = (id: EventId) => ChronicleEvent | undefined;

  const pray = (person: Person, s: SettlementView, need: Plea, tick: Tick): void => {
    const event = chronicle.record({
      ...{ tick, kind: EventKind.Prayed, by: Author.People, at: s.home },
      ...{ who: [person.id, s.id], numbers: [need], cause: causeOf(s, need) },
    });
    const open = openPrayerOf(event);
    if (open) prayers = Object.freeze([...prayers, open]);
    const find = eventFinder(chronicle.chronicle);
    settlements.change((people) => ({
      ...people,
      persons: people.persons.map((p) =>
        p.id === person.id
          ? { ...p, history: remember(p.history, event.id, (id) => find(id) ?? event) }
          : p,
      ),
    }));
  };

  /** What somebody asks for now, if anything. */
  const turnToGod = (id: EntityId, worships: boolean, tick: Tick): void => {
    const where = movement.whereIs(id);
    const s = settlements.settlements.find((x) => x.members.includes(id));
    if (!where || !s?.home || isAsleep(where, tick)) return;
    // Cheap questions first: in a dry spell this is asked for everybody.
    if (!PRAYED_FOR.some((p) => p.isOpen(s)) || !options.isInReach(s)) return;
    // Who has gone to the effigy asks there, though the hour may be over.
    const isThere = movement.isVisiting(id, tick) || (worships && tick >= arrivalTick(where.walk));
    for (const { need, isOpen, isShort, isDire } of PRAYED_FOR) {
      if (!isOpen(s)) continue;
      const person = settlements.people.persons.find((p) => p.id === id);
      if (!person) return;
      if (!(isThere && isShort(s)) && !isDire(s, where.needs, isAdult(person, tick))) continue;
      if (prayers.filter((p) => p.settlement === s.id).length >= PRAYER.most) return;
      const find = eventFinder(chronicle.chronicle);
      const again = s.won === null ? PRAYER.aloneTicks : PRAYER.againTicks;
      if (isQuiet(s, need, tick) || hasAsked(person, need, again, tick, find)) continue;
      const felt = devotion(feelingsOf(person, find, dayOf(tick)));
      if (felt < PRAYER.devotion && !options.isLast?.(id, s.id)) return;
      pray(person, s, need, tick);
      return;
    }
  };

  return {
    get worships() {
      return worships;
    },
    get prayers() {
      return prayers;
    },
    advance(tick) {
      if (prayers.some((p) => p.until <= tick)) {
        const over = prayers.filter((p) => p.until <= tick);
        prayers = Object.freeze(prayers.filter((p) => p.until > tick));
        for (const { event, person, settlement, need } of over) {
          chronicle.record({
            ...{ tick, kind: EventKind.PrayerUnanswered, by: Author.Nature },
            at: settlements.settlements.find((s) => s.id === settlement)?.home ?? null,
            ...{ who: [person, settlement], numbers: [need], cause: event },
          });
        }
      }
      for (const id of movement.turnsAt(tick)) {
        const isWorshipping = movement.isWorshipping(id, tick);
        if (isWorshipping) {
          const person = settlements.people.persons.find((p) => p.id === id);
          const s = settlements.settlements.find((x) => x.members.includes(id));
          if (person && s) {
            const felt = feelingsOf(person, eventFinder(chronicle.chronicle), dayOf(tick));
            const share = tick - s.founded < WORSHIP.thanksTicks ? WORSHIP.thanks : 1;
            const added = addWorship(worships, s.id, share * devotion(felt), tick);
            worships = added.all;
            faith.gain(added.units);
          }
        }
        turnToGod(id, isWorshipping, tick);
      }
    },
    ask(id, need, tick) {
      const person = settlements.people.persons.find((p) => p.id === id);
      const s = settlements.settlements.find((x) => x.members.includes(id));
      if (person && s) pray(person, s, need, tick);
    },
    askedFor(settlement, kind) {
      const isOf = answers(kind);
      return prayers.find((p) => isOf(settlement, p))?.event ?? null;
    },
    answered(settlement, kind) {
      const isOf = answers(kind);
      const left = prayers.filter((p) => !isOf(settlement, p));
      if (left.length < prayers.length) prayers = Object.freeze(left);
    },
  };
}
