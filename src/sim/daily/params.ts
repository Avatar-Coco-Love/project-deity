/** Numbers of the needs, the day and what people do with it (M5-05), for tuning. */

type Range = readonly [min: number, max: number];

/** The local day, in hours of 1/24 day (400 ticks). */
export const DAY = {
  /** Where the sun does not rise or set that day, the hours of the clock count. */
  clockDawn: 6,
  clockDusk: 18,
  /** The day people go by is never shorter or longer than this, near the polar circles. */
  shortest: 8,
  longest: 16,
  /** They get up so long before dawn, pray and go to work so long after it. */
  wakeBefore: 0.5,
  worshipAfter: 1,
  workAfter: 2,
  /** Work ends so long before dusk: the way home takes an hour or two. */
  homeBefore: 1.5,
  /** Bedtime is so long after dusk, or later if the night is longer than they sleep. */
  bedAfter: 1,
  sleep: 9,
  /** Children and the old go to bed earlier. */
  bedEarlier: { child: 1.5, adult: 0, elder: 0.5 },
  /** Everyone lives by a clock of their own, so much ahead or behind. */
  spread: 0.6,
} as const;

/** Cold, as people feel it. */
export const COLD = {
  /** Below this (C) they get cold outside, faster by one per so many degrees less. */
  comfortC: 12,
  perC: 8,
  fastest: 4,
  /** Nights are colder and noons warmer than the season's mean by this (C). */
  dayNightC: 4,
  /** The wet makes it feel so much colder (C), and nobody warms up in it, however mild it is. */
  chillC: { rain: 8, storm: 14 },
  wetLeast: 1,
} as const;

/** How long a storm or much rain keeps people in their huts at a stretch (M5-36). */
export const SHELTER = {
  stormTicks: 4800,
  rainTicks: 2400,
} as const;

/** What a step (50 ticks) adds to the needs. */
export const PER_STEP = {
  hunger: 1,
  thirst: 1,
  /** Awake and outdoors in a dry spell. */
  thirstDry: 2,
  /** Awake; small children and the old tire twice as fast. */
  awake: 1,
  awakeWeak: 2,
  asleep: -3,
  warmWeather: -3,
  indoors: -6,
  byFire: -8,
} as const;

/** Up to this age a child tires fast and does not pray. */
export const SMALL_CHILD_AGE = 6;

/** From this age on people are old. */
export const ELDER_AGE = 60;

/**
 * People see to a need from here on, long before it is urgent (steps): in free time, and those who
 * are at home while the others work.
 */
export const APPETITE = { hunger: 60, thirst: 40, atHome: 64 } as const;

/** Where people go (metres). */
export const PLACES = {
  /** Around the fire, facing it. */
  byFire: [3.6, 9] as Range,
  /** To pray: behind the fire as seen from the effigy, within this angle (radians) to each side. */
  worship: [5, 12] as Range,
  worshipSpread: 1.3,
  /** To pray at the effigy itself (M5-40): around it, facing it, clear of its foot. */
  visit: [16, 22] as Range,
  visitSpread: Math.PI / 3,
  /** Around the store, beyond its foot. */
  byStore: [0.6, 4.5] as Range,
  /** About the settlement. */
  about: [9, 31] as Range,
  /** Out at work. */
  out: [45, 110] as Range,
  /** Around the place where they are lost (M5-58): they do not go far from it. */
  astray: [1.5, 7] as Range,
  /** Nobody chooses a place nearer than this to where another stands or goes. */
  apartM: 1.5,
  /** Places tried before giving up until later. */
  tries: 10,
} as const;

/** What the hours are spent with: shares by age group, the rest goes about the settlement. */
export const PASTIME = {
  free: { byFire: { child: 0.45, adult: 0.7, elder: 0.8 } },
  /** While the others work. */
  day: { byFire: { child: 0.2, elder: 0.45 }, store: { child: 0, elder: 0.2 } },
} as const;
