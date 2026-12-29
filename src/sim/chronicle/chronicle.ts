/**
 * The one record of what happened (M5-32). Pure and deterministic: systems report from
 * `Sim.tick()`, histories and feuds hold ids of events. It knows nothing of people; they import it.
 * See docs/ARCHITECTURE.md, "The event record".
 */

import { Author, type ChronicleEvent, type EventId } from '../../shared/chronicle';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { SurfacePoint, Tick } from '../../shared/types';
import { TICKS_PER_DAY } from '../clock';
import { checkedEvent } from './check';
import { eventInfo } from './events';
import { CHRONICLE } from './params';
import { type EventRoots, sweepEvents } from './sweep';

/** Plain data, frozen; a new object whenever it changes. */
export interface Chronicle {
  /** What the next event will be called. */
  readonly nextId: EventId;
  /** By ascending id. */
  readonly events: readonly ChronicleEvent[];
}

/** A world in which nothing has happened yet. */
export const EMPTY_CHRONICLE: Chronicle = Object.freeze({
  nextId: 1 as EventId,
  events: Object.freeze([]),
});

/** What a system tells of an event: all but its id. */
export interface EventReport extends Omit<ChronicleEvent, 'id' | 'at' | 'cause'> {
  readonly at: SurfacePoint | null;
  readonly cause?: EventId | null;
}

/** How a system reports. Called once, in the tick and at the place where the thing takes effect. */
export type RecordEvent = (report: EventReport) => ChronicleEvent;

export interface ChronicleStore {
  readonly chronicle: Chronicle;
  /**
   * Keeps an event, or adds it to one it belongs to (`EventKindInfo.mergeWithin`), and returns
   * that. Numbers above what their kind allows are cut; any other fault throws.
   */
  record: RecordEvent;
  /** Something of the past of a new world (M5-40): kept, but no news, and nobody reads it any more. */
  recall: RecordEvent;
  /** Takes over the past of a group: events by ascending id, named from `nextId` on. */
  adopt(past: readonly ChronicleEvent[]): void;
  /** Whether it is time to forget: at the start of every day, or when there is too much. */
  isSweepDue(tick: Tick): boolean;
  /** Forgets every event that `roots` do not lead to, and the lightest above the limit. */
  sweep(roots: readonly EventRoots[]): void;
}

/** The event called `id`, if it is still remembered. */
export function findEvent({ events }: Chronicle, id: EventId): ChronicleEvent | undefined {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((events[mid] as ChronicleEvent).id < id) lo = mid + 1;
    else hi = mid;
  }
  const found = events[lo];
  return found?.id === id ? found : undefined;
}

/** `findEvent` for many questions about few events: it remembers what it found. */
export function eventFinder(chronicle: Chronicle): (id: EventId) => ChronicleEvent | undefined {
  const found = new Map<EventId, ChronicleEvent>();
  return (id) => {
    const known = found.get(id);
    if (known) return known;
    const event = findEvent(chronicle, id);
    if (event) found.set(id, event);
    return event;
  };
}

/** 5 decimals, which is what the packed form keeps. No negative zero: it would not come back. */
const round5 = (x: number): number => Math.round(x * 1e5) / 1e5 + 0;

/** `saved`: of a saved world; `onRecorded`: told of every new event, not of merged or adopted ones. */
export function createChronicle(
  saved: Chronicle = EMPTY_CHRONICLE,
  onRecorded: (event: ChronicleEvent) => void = () => undefined,
): ChronicleStore {
  let chronicle = saved;
  const set = (events: readonly ChronicleEvent[], nextId: number = chronicle.nextId): void => {
    chronicle = Object.freeze({ nextId: nextId as EventId, events: Object.freeze(events) });
  };

  const isPartOf = (e: ChronicleEvent, x: ChronicleEvent): boolean => {
    const { mergeWithin } = eventInfo(e.kind);
    return (
      mergeWithin !== undefined &&
      x.kind === e.kind &&
      e.tick >= x.tick &&
      e.tick - x.tick <= mergeWithin.ticks &&
      x.who.every((id, i) => id === e.who[i]) &&
      (x.at && e.at ? metresApart(x.at, e.at) <= mergeWithin.metres : x.at === e.at)
    );
  };
  /** Where the newest event is that `e` belongs to, or -1. */
  const placeOf = (e: ChronicleEvent): number => {
    let i = chronicle.events.length - 1;
    while (i >= 0 && !isPartOf(e, chronicle.events[i] as ChronicleEvent)) i--;
    return i;
  };

  const keep =
    (tell: (event: ChronicleEvent) => void): RecordEvent =>
    ({ tick, kind, by, at, who, numbers, cause = null }) => {
      const limits = eventInfo(kind).numbers;
      const cut = (values: readonly number[]): number[] =>
        values.map((n, i) => Math.min(n, limits[i]?.max ?? n));
      const event = checkedEvent({
        id: chronicle.nextId,
        tick,
        kind,
        by,
        at: at && [round5(at.x), round5(at.y), round5(at.z)],
        who,
        numbers: cut(numbers),
        cause,
      });
      if (cause !== null && !findEvent(chronicle, cause)) throw new RangeError('unknown cause');
      const { events } = chronicle;
      const i = placeOf(event);
      if (i < 0) {
        set([...events, event], event.id + 1);
        tell(event);
        return event;
      }
      const whole = events[i] as ChronicleEvent;
      const joined = whole.numbers.map((n, k) => {
        const more = event.numbers[k] as number;
        return eventInfo(kind).numbers[k]?.joins === 'highest' ? Math.max(n, more) : n + more;
      });
      const merged: ChronicleEvent = Object.freeze({
        ...whole,
        by: whole.by === by ? by : Author.Mixed,
        numbers: Object.freeze(cut(joined)),
        cause: whole.cause ?? (cause === whole.id ? null : cause),
      });
      const next = [...events];
      next[i] = merged;
      set(next);
      return merged;
    };

  return {
    get chronicle() {
      return chronicle;
    },
    record: keep(onRecorded),
    recall: keep(() => undefined),
    adopt(past) {
      let next: number = chronicle.nextId;
      for (const { id } of past) {
        if (id < next) throw new RangeError('event id given twice');
        next = id + 1;
      }
      set([...chronicle.events, ...past], next);
    },
    isSweepDue: (tick) =>
      tick % TICKS_PER_DAY === 0 || chronicle.events.length >= CHRONICLE.crowded,
    sweep(roots) {
      const kept = sweepEvents(chronicle.events, roots);
      if (kept !== chronicle.events) set(kept);
    },
  };
}

function metresApart(a: readonly number[], b: readonly number[]): number {
  const [x, y, z] = [0, 1, 2].map((i) => (a[i] as number) - (b[i] as number));
  return Math.hypot(x as number, y as number, z as number) * PLANET_RADIUS_M;
}
