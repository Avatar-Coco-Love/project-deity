/**
 * The record of an event (M5-32): plain data, shared so that signals, render and UI can speak of it.
 * What each kind means is in `sim/chronicle/events.ts`. See docs/ARCHITECTURE.md, "The event record".
 */

import type { EntityId, Tick } from './types';

/**
 * From 1 up, never used twice. Not in order of time: a group arrives with an old past. A branded
 * number, so nobody takes it for the id of a person.
 */
export type EventId = number & { readonly __brand: 'EventId' };

/** Who really did it. The truth, which no person in the world can read. Saved: append only. */
export const Author = {
  Nature: 0,
  God: 1,
  People: 2,
  /** Only by merging reports of different authors. */
  Mixed: 3,
} as const;
export type Author = (typeof Author)[keyof typeof Author];

/**
 * What happened, as people see it, never who did it. Saved: append new ones at the end, keep
 * retired ones.
 */
export const EventKind = {
  Married: 0,
  TakenIn: 1,
  SavedLife: 2,
  Slew: 3,
  Jilted: 4,
  StoleHerd: 5,
  BurnedStore: 6,
  Befriended: 7,
  Quarrelled: 8,
  Taught: 9,
  EffigyRaised: 10,
  LandRaised: 11,
  LandLowered: 12,
  PeopleSettled: 13,
  Storm: 14,
  /** Rain that came by whatever means: the weather's (M5-36) or a miracle's (M5-37). */
  Rain: 15,
  DrySpell: 16,
  /** By whatever means: a storm's or a miracle's (M5-37). */
  Lightning: 17,
  /** A dry spell went by, and no rain that ended it was a story of its own (M5-37). */
  DrySpellOver: 18,
  /** Somebody asked the god for what they lack (M5-38). */
  Prayed: 19,
  /** A day went by, and nothing came of a prayer (M5-38). */
  PrayerUnanswered: 20,
  /** Steep ground lies on the way from a village to its water (M5-40). */
  WayCut: 21,
  /** That way can be gone again, whoever moved the land (M5-40). */
  WayOpened: 22,
  /** The hand lifted somebody and set them down elsewhere (M5-58). */
  Carried: 23,
  /** Somebody did not come home (M5-58). */
  WentMissing: 24,
  /** The hand set down in their village who had been missing (M5-58). */
  BroughtHome: 25,
  /** They came home on their own feet (M5-58). */
  FoundHome: 26,
  /** The last of their firewood is burnt (M5-59). */
  WoodGone: 27,
  /** The hand set a tree down at their store (M5-59). */
  WoodGiven: 28,
  /** They have found firewood again themselves (M5-59). */
  WoodFound: 29,
  /** The hand pulled up a tree, or moved one, and laid it down in the wild (M5-59). */
  TreePulled: 30,
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

/**
 * What somebody can make of an event, as the god's doing or not (M5-33; `READINGS` in
 * `sim/people/beliefs.ts`). Saved: append only, at most 8.
 */
export const Reading = {
  /** The god helped us. */
  Mercy: 0,
  /** The god struck us. */
  Wrath: 1,
  /** The god showed its might. */
  Wonder: 2,
  /** The god could have helped and did not. */
  Neglect: 3,
  /** It was not the god's doing. */
  Chance: 4,
  /** The god does our work, so we need not (M5-59). */
  Ease: 5,
} as const;
export type Reading = (typeof Reading)[keyof typeof Reading];

/** One thing that happened. Plain JSON, frozen. */
export interface ChronicleEvent {
  readonly id: EventId;
  /** When it began; may lie before tick 0. */
  readonly tick: Tick;
  readonly kind: EventKind;
  readonly by: Author;
  /** Unit direction with 5 decimals (~6 cm); null = far away or long ago. */
  readonly at: readonly [number, number, number] | null;
  /** In the order of `EVENTS[kind].who`; null where that part is optional and nobody had it. */
  readonly who: readonly (EntityId | null)[];
  /** Whole numbers, in the order of `EVENTS[kind].numbers`. */
  readonly numbers: readonly number[];
  /** What brought it about, if a system knows. */
  readonly cause: EventId | null;
}

/**
 * An event as people can know it. Whatever works out beliefs and feelings takes this, so the
 * compiler keeps the true author out of it.
 */
export type SeenEvent = Omit<ChronicleEvent, 'by'>;
