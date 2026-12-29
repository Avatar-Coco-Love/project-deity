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
import { Plea } from '../sim/daily';
import { isIndoors } from '../sim/movement';
import type { Belief, Person } from '../sim/people';
import type { SettlementView } from '../sim/settlements';
import type { SimView } from '../sim/sim';
import { PRAYED_FOR, prayedFor } from '../sim/worship';
import { hasFaithFor } from './faithFormat';
import {
  carryLine,
  fetchLine,
  helpLine,
  lookLine,
  outcomeLine,
  prayerLine,
  sawLine,
  timeLine,
  treeLine,
  wordLine,
} from './guideText';
import type { CardView } from './personCard';
import { POWERS, type PowerId } from './powers';
import { findKin, isEventHidden } from './storyText';

/** A line that only tells something is done once it could be read for so long (ms). */
export const READ_MS = 6000;
/**
 * So long (ms) the word waits for somebody who was told, once time runs as the player likes; then
 * whoever saw it does as well. Where nearly all saw it themselves nobody may ever be told.
 */
export const WORD_WAIT_MS = 20_000;
/** What to say is worked out again at most this often (ms). */
const REFRESH_MS = 250;

export type GuideView = CardView & Pick<SimView, 'believer' | 'faith' | 'held'>;

/** What a line is about: somebody, or a place on the ground. */
export type GuideTarget = { readonly person: EntityId } | { readonly at: SurfacePoint };

export type GuideLine = StepLine | OutcomeLine;

interface StepLine extends LineBase {
  readonly step: GuideStep;
}

/** It tells what came of the prayer. */
interface OutcomeLine extends LineBase {
  readonly step: null;
  /** The powers that ease the need that is over. */
  readonly answered: readonly PowerId[];
}

interface LineBase {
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
  | {
      readonly at: 'over';
      readonly need: Plea | null;
      readonly byGod: boolean | null;
      /** Who came home, if that is what they prayed for (M5-58). */
      readonly home?: EntityId | undefined;
    };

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
    const home = need === Plea.Lost ? (e.who[1] as EntityId) : undefined;
    return { at: 'over', need, byGod: isByGod(e), home };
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

const powersFor = (need: Plea): readonly PowerId[] =>
  POWERS.filter((p) => prayedFor(need)?.miracles.some((m) => m === p.id)).map((p) => p.id);

/** Somebody who has a story about the god: from somebody else, or as they saw it. */
interface Listener {
  readonly person: Person;
  readonly belief: Belief;
  /** The god did it. */
  readonly isDeed: boolean;
}

const isByGod = ({ by }: ChronicleEvent): boolean => by === Author.God || by === Author.Mixed;
/** A deed of the god, or what the believer prayed for, whoever sent it. */
const isWorthTelling = (e: ChronicleEvent): boolean =>
  isByGod(e) || eventInfo(e.kind).answers !== undefined;

export class GuideFlow {
  #saved: Guidance;
  #line: GuideLine | null = null;
  #writtenAt = -Infinity;
  #calledAt = -Infinity;
  /** How long the player could read what the believer prays for. */
  #readMs = 0;
  /** What came of it, for as long as it is to be read. */
  #outcome: { readonly text: string; readonly need: Plea; leftMs: number } | null = null;
  #listener: { readonly person: EntityId; readonly event: EventId } | null = null;

  /** How long nobody was found who had been told. */
  #waitedMs = 0;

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

  /**
   * The story to open the card of `person` with while the line sends the player to somebody for it:
   * a finger may well meet another in the crowd who has it too.
   */
  storyOf(person: EntityId, { people }: Pick<GuideView, 'people'>): EventId | null {
    if (!this.#line || !this.#listener) return null;
    const { event } = this.#listener;
    const found = people.persons.find((p) => p.id === person);
    return found?.beliefs.some((b) => b.event === event) ? event : null;
  }

  /** Whether the lines say what an event about prayers would tell the player as well. */
  covers(event: ChronicleEvent, view: GuideView, isOn: boolean): boolean {
    const { believer, people, chronicle } = view;
    if (!isOn || believer === null || this.#has('help')) return false;
    if (!people.persons.some((p) => p.id === believer)) return false;
    // They tell it whether or not somebody prays for it just then.
    if (event.kind === EventKind.FoundHome || event.kind === EventKind.WoodFound) return true;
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
    if (screen.isOn && !this.#outcome && !this.#listener && this.#isWaitingForWord) {
      this.#waitedMs += dt;
    }
    if (nowMs - this.#writtenAt < REFRESH_MS) return;
    this.#writtenAt = nowMs;
    this.#line = this.#write(view, believer, screen);
  }

  #has(step: GuideStep): boolean {
    return this.#saved.done.includes(step);
  }

  get #isWaitingForWord(): boolean {
    return this.#next === 'word' && this.#has('time');
  }

  get #next(): GuideStep | null {
    return GUIDE_STEPS.find((s) => !this.#has(s)) ?? null;
  }

  /** Whether the player has before them what the believer prays for: the card says it too. */
  #isReading({ prayers, believer }: GuideView, { card, isLineShown }: GuideScreen): boolean {
    if (card) return card.person === believer && prayers.some((p) => p.person === believer);
    return isLineShown && this.#next === 'prayer';
  }

  #noteCard(
    { believer, people, chronicle }: GuideView,
    { person, story }: NonNullable<GuideScreen['card']>,
  ) {
    if (person === believer) this.finish('look');
    if (story === null || this.#has('word')) return;
    const belief = people.persons
      .find((p) => p.id === person)
      ?.beliefs.find((b) => b.event === story);
    if (!belief) return;
    const isNamed = this.#listener?.person === person && this.#listener.event === story;
    // The card names who told them. What somebody saw counts after the help: the believer has a story
    // of their own from the start, which is not yet a word that spreads.
    if (belief.from !== null || isNamed) this.finish('word');
    else if (person !== believer && this.#has('help')) {
      const event = findEvent(chronicle, story);
      if (event && isWorthTelling(event)) this.finish('word');
    }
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
          const { home } = plight;
          const lost = home === undefined ? null : (findKin(view.people, home) ?? null);
          const text = outcomeLine(believer, plight.need, plight.byGod, lost);
          this.#outcome = { text, need: plight.need, leftMs: READ_MS };
        }
      }
    }
    if (!screen.isOn) return null;
    if (this.#outcome) {
      const { text, need } = this.#outcome;
      return { step: null, text, target: null, powers: [], answered: powersFor(need) };
    }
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
      const { home, lost } = village;
      const missing = lost && view.people.persons.find((p) => p.id === lost.person);
      if (need === Plea.Lost && missing) {
        const isHeld = view.held?.kind === 'person' && view.held.person === missing.id;
        const text = isHeld
          ? carryLine(missing)
          : step === 'prayer'
            ? prayerLine(believer, need, missing)
            : fetchLine(missing);
        return {
          step,
          text,
          target: isHeld ? home && { at: home } : { person: missing.id },
          powers: [],
        };
      }
      if (need === Plea.Wood && view.held?.kind === 'tree') {
        return { step, text: treeLine(), target: home && { at: home }, powers: [] };
      }
      const entry = prayedFor(need);
      const at = entry?.place(village) ?? null;
      const powers = powersFor(need);
      const cost = POWERS.find((p) => p.id === powers[0])?.cost?.({ effigyCost: 0 }) ?? 0;
      const isAffordable = hasFaithFor(view.faith, cost);
      return {
        step,
        text:
          step === 'prayer'
            ? prayerLine(believer, need)
            : helpLine(believer, need, cost, { isAsked, isAffordable }),
        target: at && { at },
        powers: isAffordable ? powers : [],
      };
    }
    const time = { step: 'time', text: timeLine(believer), target: null, powers: [] } as const;
    if (step === 'word') {
      const line = this.#wordLine(view, id, village, screen);
      // Until there is somebody to point at: faster time brings them sooner.
      return line ?? (this.#has('time') ? this.#waitLine(view, id, village) : time);
    }
    return step === 'time' ? time : null;
  }

  #wordLine(
    view: GuideView,
    believer: EntityId,
    village: SettlementView,
    { canSee }: GuideScreen,
  ): GuideLine | null {
    const isOut = (person: EntityId): boolean => {
      const w = view.whereabouts.find((x) => x.id === person);
      return w !== undefined && !isIndoors(w, view.tick) && canSee(person);
    };
    const found = this.#findListener(view, believer, village, isOut);
    if (!found) {
      this.#listener = null;
      return null;
    }
    const { person, belief, isDeed } = found;
    this.#listener = { person: person.id, event: belief.event };
    const from = belief.from === null ? null : (findKin(view.people, belief.from)?.name ?? null);
    return {
      step: 'word',
      text: from === null ? sawLine(person, isDeed) : wordLine({ to: person, from }),
      target: { person: person.id },
      powers: [],
    };
  }

  #waitLine(view: GuideView, believer: EntityId, village: SettlementView): GuideLine {
    // Nobody has a story, also not indoors or under the fog: there is no word that could spread.
    if (
      this.#waitedMs >= WORD_WAIT_MS &&
      !this.#findListener(view, believer, village, () => true)
    ) {
      this.finish('word');
    }
    return { step: 'word', text: wordLine(null), target: null, powers: [] };
  }

  /**
   * The one who was named goes on being it for as long as they can be tapped; then who was told, then
   * after a wait who saw it, and the believer only if nobody else has a story.
   */
  #findListener(
    view: GuideView,
    believer: EntityId,
    { members }: SettlementView,
    isOut: (person: EntityId) => boolean,
  ): Listener | null {
    const { people, chronicle, fog } = view;
    let best: Listener | null = null;
    let isOnlyBeliever = true;
    let most = 0;
    for (const person of people.persons) {
      if (!members.includes(person.id)) continue;
      let isSeen: boolean | null = null;
      for (const belief of person.beliefs) {
        const { from, event: id } = belief;
        const isTold = from !== null && person.id !== believer;
        if (isTold ? !findKin(people, from) : this.#waitedMs < WORD_WAIT_MS) continue;
        const event = findEvent(chronicle, id);
        if (!event || isEventHidden(event, fog)) continue;
        if (!isTold && (from !== null || (person.id !== believer && !isWorthTelling(event))))
          continue;
        if (person.id !== believer) isOnlyBeliever = false;
        const isNamed = this.#listener?.person === person.id && this.#listener.event === id;
        const rank = isTold ? (from === believer ? 4 : 3) : person.id === believer ? 1 : 2;
        const points = rank + (isNamed ? 4 : 0);
        if (points <= most || !(isSeen ??= isOut(person.id))) continue;
        most = points;
        best = { person, belief, isDeed: isByGod(event) };
      }
    }
    // While the others are only out of sight, they are waited for.
    return best?.person.id === believer && !isOnlyBeliever ? null : best;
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
