/**
 * What makes a sound event (M5-32): one rule for what systems report and for what a save holds, so
 * nothing gets into the record that could not be read again.
 */

import { Author, type ChronicleEvent, type EventId, type EventKind } from '../../shared/chronicle';
import type { Tick } from '../../shared/types';
import { MAX_ID } from '../ids';
import { type EventPart, eventInfo } from './events';

/** Ticks that an event can bear: far more than anyone can play, or than any past goes back. */
export const MAX_EVENT_TICK: Tick = 1e12;

function fail(what: string): never {
  throw new RangeError(what);
}

const within = (x: unknown, min: number, max: number): boolean =>
  typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;

/** The parts of an event before they are checked: any numbers. */
export interface RawEvent {
  readonly id: number;
  readonly tick: number;
  readonly kind: number;
  readonly by: number;
  readonly at: readonly number[] | null;
  readonly who: readonly (number | null)[];
  readonly numbers: readonly number[];
  readonly cause: number | null;
}

/** `event` as a frozen copy. Throws a `RangeError` on the first fault. */
export function checkedEvent(event: RawEvent): ChronicleEvent {
  const { id, tick, kind, by, at, who, numbers, cause } = event;
  if (!within(id, 1, MAX_ID)) fail('event id');
  if (!within(tick, -MAX_EVENT_TICK, MAX_EVENT_TICK)) fail('event time');
  if (!within(by, 0, Author.Mixed)) fail('event author');
  if (at && !(at.length === 3 && Math.abs(Math.hypot(...at) - 1) < 1e-4)) fail('event place');
  const info = eventInfo(kind as EventKind);
  if (who.length !== info.who.length || numbers.length !== info.numbers.length) fail('event parts');
  who.forEach((x, i) => {
    const { is, optional } = info.who[i] as EventPart;
    if (x === null ? !optional : !within(x, 1, MAX_ID)) fail('event persons');
    // Nobody marries themselves.
    if (x !== null && who.some((y, j) => j < i && y === x && info.who[j]?.is === is)) {
      fail('event persons');
    }
  });
  numbers.forEach((n, i) => {
    if (!within(n, 0, info.numbers[i]?.max ?? 0)) fail('event number');
  });
  if (cause !== null && (cause === id || !within(cause, 1, MAX_ID))) fail('event cause');
  return Object.freeze({
    id: id as EventId,
    tick,
    kind: kind as EventKind,
    by: by as Author,
    at: at && (Object.freeze([...at]) as readonly number[] as ChronicleEvent['at']),
    who: Object.freeze([...who]) as ChronicleEvent['who'],
    numbers: Object.freeze([...numbers]),
    cause: cause as EventId | null,
  });
}
