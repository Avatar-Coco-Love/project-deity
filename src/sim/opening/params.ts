/** Numbers of the opening (M5-40), for tuning. See docs/systems/simulation.md, "The opening". */

import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import type { FeelingRanges } from '../people';

export const OPENING = {
  /** Start sites a village is looked for at; so many for a need that is hard to find. */
  sites: 24,
  sitesKnown: 200,
  /** The village has always been there: since tick 0, days before the first look. */
  founded: 0,
  /** What everyone but the believer feels for a god they do not believe in. */
  villagers: { love: [0, 4], fear: [0, 4], awe: [0, 4] } as FeelingRanges,
  /** What the believer has come to feel, besides their belief about the rescue. */
  believer: { love: 45, fear: 8, awe: 35 },
  /** Age of the believer: somebody with a life before them, and strong enough to build. */
  age: [18, 45],
  /** So long before the first look: the rescue, and the effigy of straw. */
  rescueTicks: 2 * TICKS_PER_DAY,
  effigyTicks: 1.25 * TICKS_PER_DAY,
  /** How sure the believer is that it was mercy, and the others that it was chance. */
  mercy: 90,
  chance: [84, 95],
  /** Whoever is younger has not understood what happened. */
  chanceAge: 6,
  /** What is in the god's hand: two showers, or ten dabs. */
  faith: 50,
  /** The effigy: outside the village, in sight of it and on ground one can walk to. */
  effigy: {
    /** Metres from the middle of the village, the best first. */
    away: [110, 95, 130, 150, 80],
    directions: 12,
    maxSlope: 0.25,
    /** So far from where the god's hand is needed. */
    clearM: 125,
    /** Eyes at the effigy see the village over the ground between, so high above it (metres). */
    eyeM: 12,
    roofM: 4,
  },
  /**
   * The summer stays dry for so long: rain is what they lack, whatever else they pray for, so there is
   * something to give again every day until they believe.
   */
  dryTicks: 6.5 * TICKS_PER_DAY,
  drySpell: {
    /** It has gone on for so long. */
    drySince: 1.5 * TICKS_PER_DAY,
    wetness: 0.25,
    waterDays: 0.6,
    /** Rain in a year (mm) below which nobody waits for any. */
    leastRainMm: 250,
  },
  cutOff: {
    /** A slide took the path: they have gone round since. */
    since: 1.5 * TICKS_PER_DAY,
    /** The summer is dry here, too: the next need is on its way. */
    wetness: 0.8,
    waterDays: 0.7,
    /**
     * What the search may cost, and what it costs to look for steep ground, at a home, at a dab
     * there and at the ground they walk on: about milliseconds, but counted, so that it is the same
     * on every phone.
     */
    effort: 110,
    costs: { slope: 0.01, look: 2, dab: 1, walk: 45 },
    /** Homes looked at more closely around one site. */
    perSite: 4,
    /** Steep places are looked for so many metres apart, so many steps to each side of a site. */
    spreadM: 80,
    steps: 4,
    slope: 0.36,
    /** From the steep place to the water, by the coarse map (metres). */
    waterM: [20, 200],
    homeM: { from: [130, -130, 170, -170], slope: 0.15, mostWaterM: 330 },
  },
  /** The people who live there decide once in so many ticks whether they believe. */
  wonStepTicks: TICKS_PER_HOUR / 8,
  /** Mean devotion of the adults from which on the village is the god's (DESIGN.md, "Can a village be won?"). */
  wonFrom: 60,
} as const;
