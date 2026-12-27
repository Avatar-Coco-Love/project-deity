/** Numbers of how beliefs arise (M5-33), for tuning. Points are those of a score, see `readEvent`. */
export const READING = {
  /** Most that love, fear or awe of 100 add: people see what they feel, but not that alone. */
  feelings: 25,
  /** For those it helped or harmed, their kin (spouse, parents, children, siblings)... */
  self: 32,
  kin: 22,
  /** ...and whoever they love or hate, at a regard of 100. */
  bond: 22,
  /** For the reading of whoever told them (M5-34). */
  told: 30,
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
