/**
 * The person record (M5-02): plain data, part of the save. Nothing that can be worked out is
 * stored: age comes from the birth and the clock, kin from the parents, what they feel now from the
 * settled feelings and the beliefs (`feelingsOf`), devotion from that. See docs/ARCHITECTURE.md, "People".
 */

import type { EventId } from '../../shared/chronicle';
import type { EntityId, Tick } from '../../shared/types';
import { TICKS_PER_YEAR } from '../clock';
import type { Belief } from './beliefs';
import type { Like } from './likes';
import { ADULT_AGE, DEVOTION_WEIGHTS } from './params';
import type { Trait } from './traits';

/**
 * Version of {@link People}. Raise it when the shape or the meaning changes, together with a step
 * in the migrations of the save (`src/sim/save/migrations.ts`).
 */
export const PEOPLE_VERSION = 2;

export const Sex = { Female: 0, Male: 1 } as const;
export type Sex = (typeof Sex)[keyof typeof Sex];

/** Index in {@link Person.body}. */
export const BodyPart = {
  Head: 0,
  Torso: 1,
  LeftArm: 2,
  RightArm: 3,
  LeftLeg: 4,
  RightLeg: 5,
  Eyes: 6,
} as const;
export type BodyPart = (typeof BodyPart)[keyof typeof BodyPart];
export const BODY_PART_COUNT = 7;

export const DeathCause = {
  OldAge: 0,
  Fever: 1,
  Childbirth: 2,
  Drowned: 3,
  Cold: 4,
  Fall: 5,
  Beast: 6,
  Slain: 7,
} as const;
export type DeathCause = (typeof DeathCause)[keyof typeof DeathCause];

/** By {@link DeathCause}. */
export const DEATH_CAUSE_NAMES = [
  'old age',
  'fever',
  'childbirth',
  'drowning',
  'cold',
  'a fall',
  'a wild animal',
  'violence',
] as const satisfies Readonly<Record<DeathCause, string>> & readonly string[];

/** What a family tree and a story need of anyone, living or dead. */
export interface Kin {
  readonly id: EntityId;
  readonly name: string;
  readonly sex: Sex;
  /** The house they belong to. Who marries may move to the other's; children get their parents'. */
  readonly house: EntityId;
  /** Before tick 0 for all who are older than the world's clock. */
  readonly birth: Tick;
  /** Both by birth, or none if nobody knows them any more. */
  readonly parents: readonly [] | readonly [EntityId, EntityId];
  /** The living or, for the widowed, dead one. */
  readonly spouse: EntityId | null;
  /** What happened to them, as events of the chronicle, oldest first. */
  readonly history: readonly EventId[];
}

/** A dead person: all that is kept of one. */
export interface Dead extends Kin {
  readonly death: Tick;
  readonly cause: DeathCause;
}

/** What one person feels for another beyond kinship; the other may feel differently. */
export interface Bond {
  readonly to: EntityId;
  /** -100 (deadly grudge) to 100 (closest friend). */
  readonly regard: number;
}

/** About the god, each 0-100. */
export interface Feelings {
  readonly love: number;
  readonly fear: number;
  readonly awe: number;
}

/** A living person. */
export interface Person extends Kin {
  /** Soundness by {@link BodyPart}: 100 healthy, 0 lost. */
  readonly body: readonly number[];
  readonly traits: readonly Trait[];
  /** 0-100 by `Skill`. */
  readonly skills: readonly number[];
  readonly likes: readonly Like[];
  readonly dislikes: readonly Like[];
  readonly bonds: readonly Bond[];
  /** The settled ones; what they feel now comes with the beliefs (`feelingsOf`, M5-33). */
  readonly feelings: Feelings;
  /** What they think of events that may be the god's doing, in the order they came to them (M5-33). */
  readonly beliefs: readonly Belief[];
}

export interface House {
  readonly id: EntityId;
  readonly name: string;
}

/** Two houses at odds. Stored once, so both sides tell of the same deed. */
export interface Feud {
  /** The house that did the wrong, and the one that suffered it. */
  readonly houses: readonly [EntityId, EntityId];
  /** An event of a kind with `startsFeud`. */
  readonly began: EventId;
}

/** Everyone the game knows by name. Persons and the dead share one range of ids; houses have theirs. */
export interface People {
  readonly version: number;
  readonly persons: readonly Person[];
  readonly dead: readonly Dead[];
  readonly houses: readonly House[];
  readonly feuds: readonly Feud[];
}

/** A world nobody lives in yet. */
export const NO_PEOPLE: People = Object.freeze({
  version: PEOPLE_VERSION,
  persons: Object.freeze([]),
  dead: Object.freeze([]),
  houses: Object.freeze([]),
  feuds: Object.freeze([]),
});

/** Whole years: one per game year (8 days). */
export function ageAt(person: Pick<Kin, 'birth'>, tick: Tick): number {
  return Math.floor((tick - person.birth) / TICKS_PER_YEAR);
}

export function isAdult(person: Pick<Kin, 'birth'>, tick: Tick): boolean {
  return ageAt(person, tick) >= ADULT_AGE;
}

/** 0-100, derived from the three feelings (DESIGN.md, "The god: love, fear and awe"). */
export function devotion({ love, fear, awe }: Feelings): number {
  const w = DEVOTION_WEIGHTS;
  const doubt = (1 - (w.love * love) / 100) * (1 - (w.fear * fear) / 100);
  return 100 * (1 - doubt * (1 - (w.awe * awe) / 100));
}
