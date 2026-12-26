/**
 * The chronicle in a save (M5-32): 12 integers per event, a fraction of the size and time of plain
 * objects. A change of this layout needs a migration. See docs/ARCHITECTURE.md, "Size and cost".
 */

import type { ChronicleEvent, EventId, EventKind } from '../../shared/chronicle';
import type { Tick } from '../../shared/types';
import { MAX_ID } from '../ids';
import { checkedEvent } from './check';
import { type Chronicle, findEvent } from './chronicle';
import { MAX_NUMBERS, MAX_WHO, eventInfo } from './events';
import { CHRONICLE } from './params';

export interface PackedChronicle {
  readonly nextId: number;
  /**
   * Per event {@link EVENT_STRIDE}: id; tick, lower 32 bits; kind (8 bits), author (8) and the
   * upper 16 bits of the tick; cause; place x, y, z in 1e-5; who (3); numbers (2). 0 = none.
   */
  readonly events: Int32Array;
}

export const EVENT_STRIDE = 12;
const WHO = 7;
const NUMBERS = WHO + MAX_WHO;
const PLACE_UNIT = 1e5;

export function packChronicle({ nextId, events }: Chronicle): PackedChronicle {
  const out = new Int32Array(EVENT_STRIDE * events.length);
  let o = 0;
  for (const { id, tick, kind, by, at, who, numbers, cause } of events) {
    out[o] = id;
    out[o + 1] = tick;
    out[o + 2] = kind | (by << 8) | (Math.floor(tick / 2 ** 32) << 16);
    out[o + 3] = cause ?? 0;
    if (at) for (let i = 0; i < 3; i++) out[o + 4 + i] = Math.round((at[i] as number) * PLACE_UNIT);
    for (let i = 0; i < who.length; i++) out[o + WHO + i] = who[i] ?? 0;
    for (let i = 0; i < numbers.length; i++) out[o + NUMBERS + i] = numbers[i] as number;
    o += EVENT_STRIDE;
  }
  return { nextId, events: out };
}

function fail(what: string): never {
  throw new RangeError(what);
}

function unpackEvent(row: Int32Array): ChronicleEvent {
  const [id = 0, low = 0, mixed = 0, cause = 0, x = 0, y = 0, z = 0] = row;
  const kind = mixed & 255;
  const info = eventInfo(kind as EventKind);
  const place = [x, y, z].map((n) => n / PLACE_UNIT);
  const who = [...row.subarray(WHO, NUMBERS)];
  const numbers = [...row.subarray(NUMBERS, NUMBERS + MAX_NUMBERS)];
  const spare = [...who.slice(info.who.length), ...numbers.slice(info.numbers.length)];
  if (spare.some((n) => n !== 0)) fail('event parts');
  return checkedEvent({
    id,
    tick: (mixed >> 16) * 2 ** 32 + (low >>> 0),
    kind,
    by: (mixed >> 8) & 255,
    at: place.some((n) => n !== 0) ? place : null,
    who: who.slice(0, info.who.length).map((n) => (n === 0 ? null : n)),
    numbers: numbers.slice(0, info.numbers.length),
    cause: cause === 0 ? null : cause,
  });
}

/**
 * Checked, frozen chronicle out of what a save holds at tick `now`. Throws on the first fault, for
 * `readSave` to catch. `who` may name what is gone; a cause may not.
 */
export function readChronicle(raw: unknown, now: Tick): Chronicle {
  if (typeof raw !== 'object' || raw === null) return fail('chronicle');
  const { nextId, events: packed } = raw as Partial<Record<keyof PackedChronicle, unknown>>;
  const sound =
    typeof nextId === 'number' &&
    Number.isInteger(nextId) &&
    nextId >= 1 &&
    nextId <= MAX_ID &&
    packed instanceof Int32Array &&
    packed.length % EVENT_STRIDE === 0 &&
    packed.length <= CHRONICLE.readable * EVENT_STRIDE;
  if (!sound) return fail('chronicle');
  const events: ChronicleEvent[] = [];
  let last = 0;
  for (let o = 0; o < packed.length; o += EVENT_STRIDE) {
    const event = unpackEvent(packed.subarray(o, o + EVENT_STRIDE));
    if (event.id <= last || event.id >= nextId) fail('event ids');
    if (event.tick > now) fail('event from the future');
    last = event.id;
    events.push(event);
  }
  const chronicle = Object.freeze({ nextId: nextId as EventId, events: Object.freeze(events) });
  for (const { cause } of events) {
    if (cause !== null && !findEvent(chronicle, cause)) fail('cause of nothing');
  }
  return chronicle;
}
