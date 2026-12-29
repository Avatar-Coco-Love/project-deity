/** Numbers of the opening (M5-40), for tuning. See docs/systems/simulation.md, "The opening". */

import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import type { FeelingRanges } from '../people';
import { PRAYER } from '../worship/params';

export const OPENING = {
  /** Start sites a village is looked for at; so many for a need that is hard to find. */
  sites: 24,
  sitesKnown: 200,
  /** The sun stands at least so high there (sine), at the first look and so many ticks later. */
  sun: { least: 0.3, ticks: 2 * TICKS_PER_HOUR },
  /** The village has always been there: since tick 0, days before the first look. */
  founded: 0,
  /** What everyone but the believer feels for a god they do not believe in. */
  villagers: { love: [0, 4], fear: [0, 4], awe: [0, 4] } as FeelingRanges,
  /** So many of the grown-ups at most doubt by nature: with a quarter and more no way wins them. */
  mostDoubting: 0.2,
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
    /**
     * The first look comes from behind the effigy, turned aside from the line to the village
     * (`RANK_ZOOM.look` in render/cameraFeel.ts; a test holds them together). Trees there would hide
     * everything: more cover than `trees`, so many metres behind it, makes a spot worse, by the
     * cover (0-1) beyond that; a village hidden by the ground by `hidden`.
     */
    view: { aside: 0.4, behindM: [0, 20, 45, 70], trees: 0.2, hidden: 0.25 },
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
    effort: 70,
    costs: { slope: 0.01, look: 2, dab: 1, walk: 45 },
    /** Homes looked at more closely around one site. */
    perSite: 4,
    /** Steep places are looked for so many metres apart, so many steps to each side of a site. */
    spreadM: 80,
    steps: 4,
    /** Where it is steeper, one dab does not open the way. */
    slope: [0.36, 0.42],
    /** From the steep place to the water, by the coarse map (metres). */
    waterM: [20, 200],
    /**
     * The home: so far up the slope from there, on flat ground so high above it and not in deep
     * woods. With these bounds and those of `slope` a search without end costs less than half and
     * still finds a place on 23 of the 39 seeds (of 1 to 100) that have one at all.
     */
    homeM: { from: [130, 170], slope: 0.15, mostWaterM: 330, aboveM: [5, 45], trees: 0.55 },
  },
  lost: {
    /** They did not come home last night. */
    since: 0.6 * TICKS_PER_DAY,
    /** If nobody helps they know the way again when the prayer of the first day goes unanswered. */
    staysTicks: PRAYER.openTicks,
    /** As where the way is cut off: the next need is on its way. */
    wetness: 0.8,
    waterDays: 0.7,
    /**
     * Metres from the middle of the village, the best first: out of the huts, and two or three
     * screens of a whisper away.
     */
    away: [135, 120, 150, 165],
    directions: 16,
    slope: 0.3,
    trees: 0.2,
    /** The way home is no longer than the direct one by this factor. */
    detour: 1.5,
    /** The effigy, with whoever prays there, stands so far from them (metres). */
    clearM: 70,
    /** Old enough to be out alone, and to tell of it. */
    fromAge: 6,
  },
  /** No firewood (M5-59). */
  cold: {
    /** The fire went out last night. */
    since: 0.5 * TICKS_PER_DAY,
    /** If nobody helps they find some when the prayer of the first day goes unanswered. */
    staysTicks: PRAYER.openTicks,
    /** As with whoever is lost: the next need is on its way. */
    wetness: 0.8,
    waterDays: 0.7,
    /** So many trees at least stand within so many metres of the middle of the village: the god finds one at once. */
    treesM: 150,
    leastTrees: 12,
  },
  /** The people who live there decide once in so many ticks whether they believe. */
  wonStepTicks: TICKS_PER_HOUR / 8,
  /** Mean devotion of the adults from which on the village is the god's (DESIGN.md, "Can a village be won?"). */
  wonFrom: 60,
} as const;
