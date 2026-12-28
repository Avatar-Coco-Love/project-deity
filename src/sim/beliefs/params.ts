import { TICKS_PER_DAY } from '../clock';

/** Numbers of how beliefs arise (M5-33), for tuning. Points are those of a score, see `readEvent`. */
export const READING = {
  /** Most that love, fear or awe of 100 add: people see what they feel, but not that alone. */
  feelings: 25,
  /** For those it helped or harmed, their kin (spouse, parents, children, siblings)... */
  self: 32,
  kin: 22,
  /** ...and whoever they love or hate, at a regard of 100. */
  bond: 22,
  /** For those whose need it eased, at a need of 100 (M5-36). */
  eased: 30,
  /** For whoever had prayed for it, whoever answered (M5-38). */
  prayed: 24,
  /** For the reading of whoever told them (M5-34). */
  told: 12,
  /** Chance, for each person, event and reading: from 0 to this. */
  noise: 15,
  /** A term smaller than this is no reason to give. */
  reason: 5,
  /** Certainty with no lead over the second reading, per point of lead, and at most. */
  unsure: 30,
  perPoint: 2,
  sure: 95,
} as const;

/** Share of those right beside it who notice an event; it falls evenly to 0 at `seenFromM`. */
export const NOTICE = {
  outdoors: 1,
  /** Awake in their hut. */
  indoors: 0.4,
  /** Of the sleepers, if it is loud. */
  asleep: 0.15,
} as const;

/** How stories are told (M5-34). Traits add to `trust` and `growth` (`Effect`). */
export const RUMOUR = {
  /** Everyone tells something once in so many ticks, each at their own. */
  everyTicks: TICKS_PER_DAY / 24,
  /** How far apart they may stand (metres), outdoors and within a hut. */
  reachM: 15,
  hutM: 1,
  /** Nobody tells what they are less sure of than this... */
  certain: 20,
  /** ...or what weighs less by now (`beliefWeight`, of 100, from the day it happened). */
  stale: 4,
  /** A listener's trust in the teller, 0-1. */
  trust: {
    base: 0.75,
    kin: 0.2,
    /** At a regard of 100; a grudge takes as much away. */
    bond: 0.3,
    /** Between houses at feud. */
    feud: 0.5,
    /** Less is not believed. */
    least: 0.35,
  },
  /** Certainty that is left when a story is passed on in full trust. */
  keeps: 0.85,
  /** Told the same, they come so much nearer to being sure (`READING.sure`), in full trust. */
  surer: 0.2,
  /** How much more their own eyes count than what they heard. */
  ownEyes: 1.5,
  /** Chance that a story grows when it is told. */
  growth: 0.15,
} as const;
