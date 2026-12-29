/**
 * The registry of what can happen (M5-32). An entry says what the parts of an event mean and how it
 * is treated; sentences are written when shown (M5-35). See docs/ARCHITECTURE.md, "The event record".
 */

import { type ChronicleEvent, type EventKind, Reading } from '../../shared/chronicle';
import type { Tick } from '../../shared/types';
// Not from its index, which knows people, who know the chronicle.
import { MAX_PLEA, Need, Plea } from '../daily/needs';
import type { IdSort } from '../ids';

/** What an entry of `who` stands for. */
export interface EventPart {
  /** The part they have in it. */
  readonly role: string;
  /** Whose ids: each sort has its own. */
  readonly is: IdSort;
  /** Null when there is none. */
  readonly optional?: true;
  /**
   * What it does to them (M5-33); of a house or settlement: to everyone who belongs to it, and they
   * all know of it, whether awake or not (M5-36).
   */
  readonly touched?: 'helped' | 'harmed';
}

export interface EventKindInfo {
  readonly name: string;
  /** Stays in a history for good (up to a cap); others make way for newer ones. */
  readonly major: boolean;
  /** At most {@link MAX_WHO}. */
  readonly who: readonly EventPart[];
  /** What each number means, and the highest it can be (the lowest is 0). At most {@link MAX_NUMBERS}. */
  readonly numbers: readonly {
    readonly what: string;
    readonly max: number;
    /** Merged reports (`mergeWithin`) are not added up: the highest counts (M5-36). */
    readonly joins?: 'highest';
  }[];
  /**
   * How much it matters to people, 1-100: the lightest are forgotten first. Or it grows with the
   * first number, from `least` at 0 to `most` at `fullAt`.
   */
  readonly weight:
    number | { readonly least: number; readonly most: number; readonly fullAt: number };
  /**
   * A report this soon after the beginning of an event of the same kind and `who`, and this near to
   * its place, belongs to it: its numbers are added (or see `joins`), and there is no
   * second event.
   */
  readonly mergeWithin?: { readonly ticks: Tick; readonly metres: number };
  /**
   * Whoever has so many stories of this kind already makes nothing of another they only see (M5-58).
   * Left out: every one counts, each less than the one before.
   */
  readonly enough?: number;
  /**
   * How far off it can be seen (metres), and fewer notice it the farther they are; 0: only those in
   * `who` know.
   */
  readonly seenFromM: number;
  /** May wake sleepers. */
  readonly loud?: true;
  /**
   * What people can make of it, and how near at hand each reading is (points, `sim/beliefs`): what
   * is missing here nobody thinks. Absent: nobody asks whether the god did it, and there are no
   * beliefs about it.
   */
  readonly readings?: Readonly<Partial<Record<Reading, number>>>;
  /**
   * The need it eases (M5-36) of everyone in the settlement of `who[0]`, as far as `numbers[0]` says,
   * in percent. Whoever slept through it was thirsty too, which counts when they are told.
   */
  readonly eases?: Need;
  /**
   * The plea that is over when it comes to the settlement of `who[0]` (M5-38): it answers every open
   * prayer there for it, whoever sent it, and has the first of them as its cause.
   */
  readonly answers?: Plea;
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
/** One did it, the other was helped or harmed by it. */
const deed = <T extends 'helped' | 'harmed'>(by: string, to: string, touched: T) =>
  [
    { role: by, is: 'person' },
    { role: to, is: 'person', touched },
  ] as const;

const { Mercy, Wrath, Wonder, Neglect, Chance, Ease } = Reading;

/** A stroke of the brush is one event: some 40 dabs, 10-50 s at 1x and up to 2,000 ticks at 4x. */
const STROKE = { ticks: 2000, metres: 600 } as const;
/** Metres the ground moved, summed over the dabs; six dabs make a hill, twenty a landmark. */
const LAND = {
  major: false,
  who: [],
  numbers: [{ what: 'metres', max: 100_000 }],
  weight: { least: 15, most: 50, fullAt: 160 },
  seenFromM: 1000,
  loud: true,
  mergeWithin: STROKE,
} as const;

/** By {@link EventKind}. */
export const EVENTS = [
  {
    name: 'married',
    major: true,
    who: pair('spouse', 'spouse'),
    numbers: [],
    weight: 50,
    seenFromM: 60,
  },
  {
    name: 'taken in',
    major: true,
    who: [
      { role: 'stranger', is: 'person', touched: 'helped' },
      { role: 'host', is: 'person' },
    ],
    numbers: [],
    weight: 45,
    seenFromM: 40,
  },
  {
    name: 'saved a life',
    major: true,
    who: deed('rescuer', 'rescued', 'helped'),
    numbers: [],
    weight: 75,
    seenFromM: 80,
    readings: { [Mercy]: 34, [Wonder]: 14, [Chance]: 40 },
  },
  {
    name: 'slew',
    major: true,
    who: deed('killer', 'victim', 'harmed'),
    numbers: [],
    weight: 90,
    seenFromM: 60,
    startsFeud: true,
  },
  {
    name: 'broke a betrothal',
    major: true,
    who: deed('jilter', 'jilted', 'harmed'),
    numbers: [],
    weight: 45,
    seenFromM: 0,
    startsFeud: true,
  },
  {
    name: 'stole a herd',
    major: true,
    who: deed('thief', 'owner', 'harmed'),
    numbers: [{ what: 'animals', max: 1000 }],
    weight: 55,
    seenFromM: 60,
    startsFeud: true,
  },
  {
    name: 'burned the winter store',
    major: true,
    who: deed('culprit', 'owner', 'harmed'),
    numbers: [],
    weight: 70,
    seenFromM: 300,
    // Mercy: to those who hate whom it struck.
    readings: { [Wrath]: 32, [Neglect]: 30, [Mercy]: 8, [Chance]: 40 },
    startsFeud: true,
  },
  {
    name: 'became friends',
    major: false,
    who: pair('friend', 'friend'),
    numbers: [],
    weight: 20,
    seenFromM: 0,
  },
  {
    name: 'quarrelled',
    major: false,
    who: pair('one', 'other'),
    numbers: [],
    weight: 15,
    seenFromM: 30,
  },
  {
    name: 'taught a skill',
    major: false,
    who: deed('teacher', 'pupil', 'helped'),
    // The highest `Skill`: the chronicle does not import the people, so a test compares them.
    numbers: [{ what: 'skill', max: 9 }],
    weight: 20,
    seenFromM: 0,
  },
  {
    name: 'raised an effigy',
    major: true,
    who: [{ role: 'effigy', is: 'effigy' }],
    numbers: [],
    weight: 50,
    seenFromM: 500,
    loud: true,
    readings: { [Mercy]: 36, [Wrath]: 18, [Wonder]: 44, [Chance]: 34 },
  },
  {
    name: 'raised the land',
    ...LAND,
    readings: { [Mercy]: 26, [Wrath]: 26, [Wonder]: 38, [Chance]: 40 },
  },
  {
    name: 'lowered the land',
    ...LAND,
    readings: { [Mercy]: 6, [Wrath]: 34, [Wonder]: 32, [Chance]: 40 },
  },
  {
    name: 'settled',
    major: true,
    who: [{ role: 'settlement', is: 'settlement' }],
    numbers: [{ what: 'people', max: 100_000 }],
    weight: 50,
    seenFromM: 0,
  },
  {
    name: 'storm',
    major: false,
    who: [{ role: 'place', is: 'settlement' }],
    numbers: [{ what: 'strength', max: 100, joins: 'highest' }],
    weight: { least: 15, most: 45, fullAt: 100 },
    // It is over the whole land: whoever is outside sees it.
    seenFromM: 5000,
    loud: true,
    readings: { [Wrath]: 34, [Wonder]: 32, [Chance]: 42 },
    // One that comes back in the same night is the same.
    mergeWithin: { ticks: 4800, metres: 600 },
  },
  {
    name: 'rain',
    major: false,
    // None: a shower beside the village, which some may see (M5-37).
    who: [{ role: 'place', is: 'settlement', optional: true }],
    numbers: [{ what: 'drought', max: 100, joins: 'highest' }],
    // Rain on an ordinary day is hardly worth a word, rain after a dry spell a story.
    weight: { least: 10, most: 60, fullAt: 75 },
    seenFromM: 1000,
    // On the roof.
    loud: true,
    readings: { [Mercy]: 14, [Wonder]: 16, [Chance]: 50 },
    eases: Need.Thirst,
    answers: Plea.Water,
    mergeWithin: { ticks: 2400, metres: 600 },
  },
  {
    name: 'dry spell',
    major: false,
    // There is no moment to see: everyone who lives there knows.
    who: [{ role: 'place', is: 'settlement', touched: 'harmed' }],
    numbers: [],
    weight: 40,
    seenFromM: 0,
    readings: { [Wrath]: 4, [Neglect]: 22, [Chance]: 50 },
  },
  {
    name: 'lightning',
    major: false,
    who: [
      { role: 'place', is: 'settlement', optional: true },
      // Whose hut it hit.
      { role: 'house', is: 'house', optional: true, touched: 'harmed' },
    ],
    numbers: [{ what: 'bolts', max: 1000 }],
    // One is 60, as much as rain that ends a thirst. More at once are not many deeds, but a greater one.
    weight: { least: 55, most: 80, fullAt: 5 },
    seenFromM: 3000,
    loud: true,
    // Mercy: to those who hate whom it struck.
    readings: { [Wrath]: 38, [Wonder]: 34, [Mercy]: 4, [Chance]: 42 },
    mergeWithin: { ticks: 2400, metres: 600 },
  },
  {
    name: 'end of a dry spell',
    major: false,
    // No moment to see here either.
    who: [{ role: 'place', is: 'settlement', touched: 'helped' }],
    numbers: [],
    weight: 25,
    seenFromM: 0,
    readings: { [Mercy]: 12, [Wonder]: 10, [Chance]: 50 },
    answers: Plea.Water,
  },
  {
    name: 'prayed',
    major: false,
    who: [
      { role: 'who prays', is: 'person' },
      { role: 'place', is: 'settlement' },
    ],
    numbers: [{ what: 'plea', max: MAX_PLEA }],
    weight: 12,
    seenFromM: 0,
  },
  {
    name: 'unanswered prayer',
    major: false,
    // Only they know that nothing came of it, until they tell.
    who: [
      { role: 'who prayed', is: 'person', touched: 'harmed' },
      { role: 'place', is: 'settlement' },
    ],
    numbers: [{ what: 'plea', max: MAX_PLEA }],
    weight: 15,
    seenFromM: 0,
    readings: { [Neglect]: 30, [Wrath]: 4, [Chance]: 44 },
  },
  {
    name: 'way cut off',
    major: false,
    // It was always so, or everyone who fetches water finds out.
    who: [{ role: 'place', is: 'settlement', touched: 'harmed' }],
    // Share of the water that is still brought home.
    numbers: [{ what: 'percent', max: 100, joins: 'highest' }],
    weight: 40,
    seenFromM: 0,
    readings: { [Wrath]: 4, [Neglect]: 22, [Chance]: 50 },
  },
  {
    name: 'way opened',
    major: false,
    who: [{ role: 'place', is: 'settlement', touched: 'helped' }],
    numbers: [],
    // Less than rain that ends a thirst: they had water all along, from farther away.
    weight: 35,
    seenFromM: 0,
    // The ground itself made way: few take that for nothing.
    readings: { [Mercy]: 24, [Wonder]: 24, [Chance]: 38 },
    answers: Plea.Way,
  },
  {
    name: 'carried by the hand',
    major: false,
    who: [{ role: 'who was lifted', is: 'person' }],
    numbers: [],
    // Strange, but it changed nothing for anybody: whoever does nothing else wins no village (the
    // table in docs/systems/chronicle.md, `liftOne` and `liftAny`).
    weight: 8,
    // High in the air.
    seenFromM: 300,
    // What else should it have been? But it did nobody good or harm.
    readings: { [Mercy]: 12, [Wrath]: 18, [Wonder]: 26, [Chance]: 46 },
    // Who has seen it twice has seen it.
    enough: 2,
    // Up and down again within some minutes is one story.
    mergeWithin: { ticks: 2400, metres: 600 },
  },
  {
    name: 'did not come home',
    major: false,
    // Known to all from the start of a world, so nobody wonders about it.
    who: [
      { role: 'place', is: 'settlement' },
      { role: 'who is missing', is: 'person', touched: 'harmed' },
    ],
    numbers: [],
    weight: 40,
    seenFromM: 0,
  },
  {
    name: 'brought home by the hand',
    major: true,
    // All had missed them: nobody there does not hear of it.
    who: [
      { role: 'place', is: 'settlement', touched: 'helped' },
      { role: 'who was missing', is: 'person', touched: 'helped' },
    ],
    numbers: [],
    // As much as a way that is open again, less than rain that ends a thirst: it was one of them.
    weight: 35,
    seenFromM: 300,
    readings: { [Mercy]: 26, [Wrath]: 8, [Wonder]: 30, [Chance]: 24 },
    answers: Plea.Lost,
  },
  {
    name: 'found the way home',
    major: false,
    who: [
      { role: 'place', is: 'settlement', touched: 'helped' },
      { role: 'who was missing', is: 'person', touched: 'helped' },
    ],
    numbers: [],
    weight: 30,
    seenFromM: 100,
    // No readings: nobody did anything, so nobody asks. As a mercy to some of a whole village it was
    // enough to let bolts beside the village win it.
    answers: Plea.Lost,
  },
  {
    name: 'out of wood',
    major: false,
    // Known to all from the start of a world, so nobody wonders about it.
    who: [{ role: 'place', is: 'settlement', touched: 'harmed' }],
    numbers: [],
    weight: 40,
    seenFromM: 0,
  },
  {
    name: 'given a tree',
    major: false,
    who: [
      { role: 'place', is: 'settlement', touched: 'helped' },
      { role: 'who loved the tree', is: 'person', optional: true, touched: 'harmed' },
    ],
    numbers: [
      { what: 'kg', max: 1_000_000 },
      // Soon after each other they are one event, but not one gift (`easeBefore`).
      { what: 'trees', max: 1000 },
    ],
    // Less than somebody who is home again: it is a tree.
    weight: { least: 12, most: 28, fullAt: 300 },
    seenFromM: 300,
    // Unasked, and again and again, it is what a god is for (`readBefore`).
    readings: { [Mercy]: 16, [Wrath]: 8, [Wonder]: 26, [Ease]: 22, [Chance]: 24 },
    answers: Plea.Wood,
    mergeWithin: { ticks: 2400, metres: 600 },
  },
  {
    name: 'found wood',
    major: false,
    who: [{ role: 'place', is: 'settlement', touched: 'helped' }],
    numbers: [],
    weight: 25,
    seenFromM: 0,
    // No readings, as with whoever found the way home.
    answers: Plea.Wood,
  },
  {
    name: 'tree pulled up',
    major: false,
    who: [{ role: 'who loved it', is: 'person', optional: true, touched: 'harmed' }],
    // It matters to whoever loved it, and to nobody else.
    numbers: [{ what: 'loved', max: 1, joins: 'highest' }],
    weight: { least: 8, most: 30, fullAt: 1 },
    seenFromM: 300,
    readings: { [Wrath]: 18, [Wonder]: 26, [Chance]: 46 },
    enough: 2,
    mergeWithin: { ticks: 2400, metres: 600 },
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
