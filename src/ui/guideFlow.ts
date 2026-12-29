/**
 * The guidance of the first minutes (M5-45): what the player has done of `GUIDE_STEPS`, and the one
 * line that tells what comes next. A step is done by doing it, whenever that is, also before its turn;
 * what is done is saved with the world and never comes back. Switched off it says nothing and goes on
 * taking note. Pure state (no DOM), tested; `main.ts` connects it. It speaks of the first believer:
 * without one, or once they are dead, there is nothing to say.
 */

import { Author, type ChronicleEvent, EventKind, type EventId } from '../shared/chronicle';
import { GUIDE_STEPS, type GuideStep, type Guidance } from '../shared/guidance';
import type { EntityId, SurfacePoint } from '../shared/types';
import { eventInfo, findEvent } from '../sim/chronicle';
import type { Plea } from '../sim/daily';
import { isIndoors } from '../sim/movement';
import type { Belief, Person } from '../sim/people';
import type { SettlementView } from '../sim/settlements';
import type { SimView } from '../sim/sim';
import { PRAYED_FOR, prayedFor } from '../sim/worship';
import { hasFaithFor } from './faithFormat';
import { helpLine, lookLine, outcomeLine, prayerLine, timeLine, wordLine } from './guideText';
import type { CardView } from './personCard';
import { POWERS, type PowerId } from './powers';
import { findKin, isEventHidden } from './storyText';

/** A line that only tells something is done once it could be read for so long (ms). */
export const READ_MS = 6000;
/** What to say is worked out again at most this often (ms). */
const REFRESH_MS = 250;

export type GuideView = CardView & Pick<SimView, 'believer' | 'faith'>;

/** What a line is about: somebody, or a place on the ground. */
export type GuideTarget = { readonly person: EntityId } | { readonly at: SurfacePoint };

export interface GuideLine {
  /** Null: it tells what came of the prayer. */
  readonly step: GuideStep | null;
  readonly text: string;
  readonly target: GuideTarget | null;
  /** What would help. */
  readonly powers: readonly PowerId[];
}

/** What the player has on the screen. */
export interface GuideScreen {
  readonly nowMs: number;
  /** The player wants hints. */
  readonly isOn: boolean;
  /** The line could be read since the last call. */
  readonly isLineShown: boolean;
  /** The open card of a person, and the story on it. */
  readonly card: { readonly person: EntityId; readonly story: EventId | null } | null;
  /** Whether somebody is out from under the fog. */
  readonly canSee: (person: EntityId) => boolean;
}

/** What came of the prayers of the believer. */
type Plight =
  | {
      readonly at: 'open';
      readonly need: Plea;
      /** A prayer for it waits for an answer; else nobody has given one. */
      readonly isAsked: boolean;
    }
  /** Help is on its way, or it rains and the spell is not over. */
  | { readonly at: 'eased' }
  | { readonly at: 'over'; readonly need: Plea | null; readonly byGod: boolean | null };

function plightOf(
  { chronicle, prayers }: Pick<GuideView, 'chronicle' | 'prayers'>,
  believer: EntityId,
  village: SettlementView,
): Plight {
  const asked = new Map<Plea, ChronicleEvent>();
  let last: ChronicleEvent | null = null;
  for (const e of chronicle.events) {
    if (e.kind !== EventKind.Prayed || e.who[0] !== believer) continue;
    const need = e.numbers[0] as Plea;
    const first = asked.get(need);
    if (!first || e.id < first.id) asked.set(need, e);
    if (!last || e.id > last.id) last = e;
  }
  // Whoever sent it, and also if it came after the day of the prayer was over.
  for (const e of chronicle.events) {
    const need = eventInfo(e.kind).answers;
    if (need === undefined || e.who[0] !== village.id) continue;
    const prayer = asked.get(need);
    if (!prayer || e.id < prayer.id) continue;
    return { at: 'over', need, byGod: e.by === Author.God || e.by === Author.Mixed };
  }
  const open = prayers.filter((p) => p.person === believer).at(-1);
  const need =
    open?.need ??
    (last ? (last.numbers[0] as Plea) : PRAYED_FOR.find((p) => p.isOpen(village))?.need);
  const entry = need === undefined ? undefined : prayedFor(need);
  if (need === undefined || !entry?.isThere(village)) {
    return { at: 'over', need: need ?? null, byGod: null };
  }
  return entry.isOpen(village)
    ? { at: 'open', need, isAsked: open !== undefined }
    : { at: 'eased' };
}

/** Somebody who has a story about the god from somebody else. */
interface Listener {
  readonly person: Person;
  readonly belief: Belief & { readonly from: EntityId };
}

export class GuideFlow {
  #saved: Guidance;
  #line: GuideLine | null = null;
  #writtenAt = -Infinity;
  #calledAt = -Infinity;
  /** How long the player could read what the believer prays for. */
  #readMs = 0;
  /** What came of it, for as long as it is to be read. */
  #outcome: { readonly text: string; leftMs: number } | null = null;
  #listener: { readonly person: EntityId; readonly event: EventId } | null = null;

  constructor(saved: Guidance) {
    this.#saved = saved;
  }

  /** For the save: the same object until something of it changes. */
  get saved(): Guidance {
    return this.#saved;
  }

  /** What to say now; null: nothing. */
  get line(): GuideLine | null {
    return this.#line;
  }

  /** The player did it, or need not be told any more. */
  finish(step: GuideStep): void {
    const { done } = this.#saved;
    if (done.includes(step)) return;
    const next = GUIDE_STEPS.filter((s) => s === step || done.includes(s));
    this.#saved = Object.freeze({ ...this.#saved, done: Object.freeze(next) });
    this.#writtenAt = -Infinity;
  }

  /** The player has read that the village is theirs. */
  wonSeen(): void {
    this.#saved = Object.freeze({ ...this.#saved, isWonSeen: true });
  }

  /** The story to open the card of `person` with, if the line sent the player there for it. */
  storyOf(person: EntityId): EventId | null {
    return this.#line && this.#listener?.person === person ? this.#listener.event : null;
  }

  /** Whether the lines say what an event about prayers would tell the player as well. */
  covers(event: ChronicleEvent, view: GuideView, isOn: boolean): boolean {
    const { believer, people, chronicle } = view;
    if (!isOn || believer === null || this.#has('help')) return false;
    if (!people.persons.some((p) => p.id === believer)) return false;
    const prayer =
      event.kind === EventKind.Prayed
        ? event
        : event.cause === null
          ? undefined
          : findEvent(chronicle, event.cause);
    return prayer?.kind === EventKind.Prayed && prayer.who[0] === believer;
  }

  /** Call every frame. */
  update(view: GuideView, screen: GuideScreen): void {
    const { nowMs, card } = screen;
    // A frame may come late: that time nobody has read anything.
    const dt = Math.min(REFRESH_MS, Math.max(0, nowMs - this.#calledAt));
    this.#calledAt = nowMs;
    const { believer } = view;
    if (believer === null) return;
    if (this.#outcome && screen.isLineShown) {
      this.#outcome.leftMs -= dt;
      if (this.#outcome.leftMs <= 0) {
        this.#outcome = null;
        this.#writtenAt = -Infinity;
      }
    } else if (!this.#has('prayer') && this.#isReading(view, screen)) {
      this.#readMs += dt;
      if (this.#readMs >= READ_MS) this.finish('prayer');
    }
    if (card) this.#noteCard(view, card);
    if (nowMs - this.#writtenAt < REFRESH_MS) return;
    this.#writtenAt = nowMs;
    this.#line = this.#write(view, believer, screen);
  }

  #has(step: GuideStep): boolean {
    return this.#saved.done.includes(step);
  }

  get #next(): GuideStep | null {
    return GUIDE_STEPS.find((s) => !this.#has(s)) ?? null;
  }

  /** Whether the player has before them what the believer prays for: the card says it too. */
  #isReading({ prayers, believer }: GuideView, { card, isLineShown }: GuideScreen): boolean {
    if (card) return card.person === believer && prayers.some((p) => p.person === believer);
    return isLineShown && this.#next === 'prayer';
  }

  #noteCard({ believer, people }: GuideView, { person, story }: NonNullable<GuideScreen['card']>) {
    if (person === believer) this.finish('look');
    if (story === null || this.#has('word')) return;
    const belief = people.persons
      .find((p) => p.id === person)
      ?.beliefs.find((b) => b.event === story);
    // The card names who told them.
    if (belief && belief.from !== null) this.finish('word');
  }

  #write(view: GuideView, id: EntityId, screen: GuideScreen): GuideLine | null {
    if (this.#next === null && !this.#outcome) return null;
    const believer = view.people.persons.find((p) => p.id === id);
    const village = view.settlements.find((s) => s.members.includes(id));
    if (!believer || !village) return null;
    let plight: Plight | null = null;
    if (!this.#has('help')) {
      plight = plightOf(view, id, village);
      if (plight.at === 'over') {
        this.finish('help');
        // Nothing is left to be told of it.
        this.finish('prayer');
        if (screen.isOn && plight.need !== null) {
          const text = outcomeLine(believer, plight.need, plight.byGod);
          this.#outcome = { text, leftMs: READ_MS };
        }
      }
    }
    if (!screen.isOn) return null;
    if (this.#outcome) return { step: null, text: this.#outcome.text, target: null, powers: [] };
    const step = this.#next;
    if (step !== 'word') this.#listener = null;
    if (step === 'look') {
      const where = view.whereabouts.find((w) => w.id === id);
      const text = lookLine(believer, where !== undefined && isIndoors(where, view.tick));
      return { step, text, target: { person: id }, powers: [] };
    }
    if (step === 'prayer' || step === 'help') {
      if (plight?.at !== 'open') return null;
      const { need, isAsked } = plight;
      const entry = prayedFor(need);
      const at = entry?.place(village) ?? null;
      const powers = POWERS.filter((p) => entry?.miracles.some((m) => m === p.id));
      const cost = powers[0]?.cost?.({ effigyCost: 0 }) ?? 0;
      const isAffordable = hasFaithFor(view.faith, cost);
      return {
        step,
        text:
          step === 'prayer'
            ? prayerLine(believer, need)
            : helpLine(believer, need, cost, { isAsked, isAffordable }),
        target: at && { at },
        powers: powers.map((p) => p.id),
      };
    }
    if (step === 'word') return this.#wordLine(view, id, village, screen);
    return step === 'time' ? { step, text: timeLine(believer), target: null, powers: [] } : null;
  }

  #wordLine(
    view: GuideView,
    believer: EntityId,
    village: SettlementView,
    { canSee }: GuideScreen,
  ): GuideLine {
    const found = this.#findListener(view, believer, village, canSee);
    const from = found && findKin(view.people, found.belief.from)?.name;
    if (!found || !from) {
      this.#listener = null;
      return { step: 'word', text: wordLine(null), target: null, powers: [] };
    }
    const { person, belief } = found;
    this.#listener = { person: person.id, event: belief.event };
    return {
      step: 'word',
      text: wordLine({ to: person, from }),
      target: { person: person.id },
      powers: [],
    };
  }

  /** The one who was named goes on being it for as long as they can be tapped. */
  #findListener(
    view: GuideView,
    believer: EntityId,
    { members }: SettlementView,
    canSee: (person: EntityId) => boolean,
  ): Listener | null {
    const { people, chronicle, fog, whereabouts, tick } = view;
    const isOut = (id: EntityId): boolean => {
      const w = whereabouts.find((x) => x.id === id);
      return w !== undefined && !isIndoors(w, tick) && canSee(id);
    };
    let best: Listener | null = null;
    let most = 0;
    for (const person of people.persons) {
      if (person.id === believer || !members.includes(person.id)) continue;
      let isSeen: boolean | null = null;
      for (const belief of person.beliefs) {
        const { from, event: id } = belief;
        if (from === null || !findKin(people, from)) continue;
        const event = findEvent(chronicle, id);
        if (!event || isEventHidden(event, fog)) continue;
        const isNamed = this.#listener?.person === person.id && this.#listener.event === id;
        const points = 1 + (isNamed ? 4 : 0) + (from === believer ? 2 : 0);
        if (points <= most || !(isSeen ??= isOut(person.id))) continue;
        most = points;
        best = { person, belief: { ...belief, from } };
      }
    }
    return best;
  }
}

/** What a village feels most for the god. */
export function strongestIn(
  { members }: Pick<SettlementView, 'members'>,
  { feelings }: Pick<SimView, 'feelings'>,
): 'love' | 'fear' | 'awe' {
  const here = feelings.filter((f) => members.includes(f.id));
  const sum = (of: 'love' | 'fear' | 'awe'): number => here.reduce((n, f) => n + f[of], 0);
  return (['love', 'fear', 'awe'] as const).reduce((a, b) => (sum(b) > sum(a) ? b : a));
}

/**
 * The village whose winning the player has yet to be told of (M5-40), also after the page was closed;
 * those of newcomers were theirs from the first day.
 */
export function wonVillage(
  { believer, settlements }: Pick<SimView, 'believer' | 'settlements'>,
  { isWonSeen }: Guidance,
): SettlementView | null {
  if (believer === null || isWonSeen) return null;
  return settlements.find((s) => s.won !== null && s.won > s.founded) ?? null;
}
