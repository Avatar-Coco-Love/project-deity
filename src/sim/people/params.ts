/** Numbers of the people (M5-02), for tuning. Ages in years (one per game year of 8 days). */

/** From this age on they count as adults: work, devotion of a settlement, sacrifice. */
export const ADULT_AGE = 16;

/** How much each feeling counts in `devotion`. */
export const DEVOTION_WEIGHTS = { love: 1, fear: 0.8, awe: 0.9 } as const;

/** Most of each a person has. Lowering one needs a migration: saves above it are refused. */
export const MAX_TRAITS = 3;
export const MAX_LIKES = 4;
export const MAX_BONDS = 16;

/** Most people the player can mark as favourites (M5-09): more are nobody's favourites. */
export const MAX_FAVOURITES = 24;

type Range = readonly [min: number, max: number];

/** The first group: small enough to know by name, large enough to feed itself. */
export const FOUNDING_SIZE: Range = [30, 42];
/** Sizes the generator is made for (the most a settlement has). */
export const GROUP_SIZE_LIMITS: Range = [20, 150];

export interface FeelingRanges {
  readonly love: Range;
  readonly fear: Range;
  readonly awe: Range;
}

/** The first group came to the god's effigy by its own will: devotion well above 60. */
export const FOUNDING_FEELINGS: FeelingRanges = { love: [35, 60], fear: [5, 20], awe: [30, 55] };

/** A past is lived through again until it leaves a group like this, or the best of so many. */
export const PLAUSIBLE_GROUP = {
  tries: 40,
  /** Share of those under `ADULT_AGE`. */
  children: [0.28, 0.45] as Range,
  /** From `elderAge` on, at least one. */
  elderAge: 60,
  elders: 0.15,
  /** The largest house has no more than this share. */
  largestHouse: 0.5,
  /** Those who came from elsewhere, by marriage or taken in. */
  strangers: 0.25,
} as const;

/** The group's past, lived through year by year (`lineage.ts`). */
export const LINEAGE = {
  /** The first couples marry this long ago, so nobody of them is left. */
  years: 95 as number,
  peoplePerHouse: 9,
  houses: [3, 12] as Range,
  /** People per couple at the start. */
  peoplePerCouple: 8,
  /** A little more than asked for; the rest stayed behind. */
  surplus: 1.1,
  marryAge: 18,
  /** Those who have no match among their own by then may marry a stranger. */
  strangerAge: 22,
  maxAgeGap: 12,
  /** Chances per year. */
  marry: 0.18,
  marryStranger: 0.1,
  remarry: 0.12,
  remarryUntil: 48,
  motherAge: [18, 42] as Range,
  birth: 0.36,
  /** How far that chance is bent to reach the size asked for. */
  birthControl: [0.7, 1.7] as Range,
  /** Years between two children, and from the wedding to the first. */
  childGap: 1.8,
  firstChildGap: 0.8,
  /** Per birth. */
  motherDies: 0.02,
  /** Chance per year to die below each age. */
  mortality: [
    [1, 0.09],
    [5, 0.02],
    [16, 0.005],
    [45, 0.012],
    [58, 0.03],
    [66, 0.06],
    [74, 0.13],
    [Infinity, 0.25],
  ] as readonly Range[],
  /** Years ago that a feud began, and when a second one is more likely than not. */
  feud: [12, 55] as Range,
  secondFeudSize: 60,
} as const;

/** What people believe about events, and what it does to their feelings (M5-33). */
export const BELIEFS = {
  /** Most a person has. Lowering it needs a migration: saves above it are refused. */
  most: 16,
  /** Smaller children make nothing of events. */
  fromAge: 6,
  /** Below this weight (`beliefWeight`, of 100) a belief is let go at the start of a day. */
  faint: 2,
  /** Part of what a belief added that stays in the settled feelings when it is let go. */
  settles: 0.5,
  /** What is left of each feeling after a day. */
  fade: { love: 0.96, fear: 0.8, awe: 0.88 },
  /** Of several of one kind and reading each counts so much of the one before. */
  repeat: 0.7,
  /** A story counts so much more per step it has grown. */
  grownBy: 0.2,
  /** Highest values: the packed form has room for no more. */
  maxGrown: 3,
  maxHops: 63,
} as const;
