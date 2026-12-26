/**
 * The registry of what can happen (M5-32). An entry says what the parts of an event mean and how it
 * is treated; sentences are written when shown (M5-35). See docs/ARCHITECTURE.md, "The event record".
 */

import type { ChronicleEvent, EventKind } from '../../shared/chronicle';
import type { Tick } from '../../shared/types';
import type { IdSort } from '../ids';

/** What an entry of `who` stands for. */
export interface EventPart {
  /** The part they have in it. */
  readonly role: string;
  /** Whose ids: each sort has its own. */
  readonly is: IdSort;
  /** Null when there is none. */
  readonly optional?: true;
}

export interface EventKindInfo {
  readonly name: string;
  /** Stays in a history for good (up to a cap); others make way for newer ones. */
  readonly major: boolean;
  /** At most {@link MAX_WHO}. */
  readonly who: readonly EventPart[];
  /** What each number means, and the highest it can be (the lowest is 0). At most {@link MAX_NUMBERS}. */
  readonly numbers: readonly { readonly what: string; readonly max: number }[];
  /**
   * How much it matters to people, 1-100: the lightest are forgotten first. Or it grows with the
   * first number, from `least` at 0 to `most` at `fullAt`.
   */
  readonly weight:
    number | { readonly least: number; readonly most: number; readonly fullAt: number };
  /**
   * A report this soon after the beginning of an event of the same kind and `who`, and this near to
   * its place, belongs to it: its numbers are added, and there is no second event.
   */
  readonly mergeWithin?: { readonly ticks: Tick; readonly metres: number };
  /** Can set two houses against each other: `who[0]` wronged `who[1]`. */
  readonly startsFeud?: true;
}

/** Most entries of `who` and `numbers`: the packed form has room for no more. */
export const MAX_WHO = 3;
export const MAX_NUMBERS = 2;

const pair = (a: string, b: string) =>
  [
    { role: a, is: 'person' },
    { role: b, is: 'person' },
  ] as const;

/** A stroke of the brush is one event: some 40 dabs, 10-50 s at 1x and up to 2,000 ticks at 4x. */
const STROKE = { ticks: 2000, metres: 600 } as const;
/** Metres the ground moved, summed over the dabs; six dabs make a hill, twenty a landmark. */
const LAND = {
  major: false,
  who: [],
  numbers: [{ what: 'metres', max: 100_000 }],
  weight: { least: 15, most: 50, fullAt: 160 },
  mergeWithin: STROKE,
} as const;

/** By {@link EventKind}. */
export const EVENTS = [
  { name: 'married', major: true, who: pair('spouse', 'spouse'), numbers: [], weight: 50 },
  { name: 'taken in', major: true, who: pair('stranger', 'host'), numbers: [], weight: 45 },
  { name: 'saved a life', major: true, who: pair('rescuer', 'rescued'), numbers: [], weight: 75 },
  {
    name: 'slew',
    major: true,
    who: pair('killer', 'victim'),
    numbers: [],
    weight: 90,
    startsFeud: true,
  },
  {
    name: 'broke a betrothal',
    major: true,
    who: pair('jilter', 'jilted'),
    numbers: [],
    weight: 45,
    startsFeud: true,
  },
  {
    name: 'stole a herd',
    major: true,
    who: pair('thief', 'owner'),
    numbers: [{ what: 'animals', max: 1000 }],
    weight: 55,
    startsFeud: true,
  },
  {
    name: 'burned the winter store',
    major: true,
    who: pair('culprit', 'owner'),
    numbers: [],
    weight: 70,
    startsFeud: true,
  },
  { name: 'became friends', major: false, who: pair('friend', 'friend'), numbers: [], weight: 20 },
  { name: 'quarrelled', major: false, who: pair('one', 'other'), numbers: [], weight: 15 },
  {
    name: 'taught a skill',
    major: false,
    who: pair('teacher', 'pupil'),
    // The highest `Skill`: the chronicle does not import the people, so a test compares them.
    numbers: [{ what: 'skill', max: 9 }],
    weight: 20,
  },
  {
    name: 'raised an effigy',
    major: true,
    who: [{ role: 'effigy', is: 'effigy' }],
    numbers: [],
    weight: 50,
  },
  { name: 'raised the land', ...LAND },
  { name: 'lowered the land', ...LAND },
  {
    name: 'settled',
    major: true,
    who: [{ role: 'settlement', is: 'settlement' }],
    numbers: [{ what: 'people', max: 100_000 }],
    weight: 50,
  },
] as const satisfies Readonly<Record<EventKind, EventKindInfo>> & readonly EventKindInfo[];

/** The entry of a kind, without the narrow types of {@link EVENTS}. Throws if there is none. */
export function eventInfo(kind: EventKind): EventKindInfo {
  const info = (EVENTS as readonly EventKindInfo[])[kind];
  if (!info) throw new RangeError(`no event kind ${kind}`);
  return info;
}

/** How much an event matters, 1-100. */
export function eventWeight({ kind, numbers }: Pick<ChronicleEvent, 'kind' | 'numbers'>): number {
  const { weight: w } = eventInfo(kind);
  if (typeof w === 'number') return w;
  return w.least + (w.most - w.least) * Math.min(1, (numbers[0] ?? 0) / w.fullAt);
}
