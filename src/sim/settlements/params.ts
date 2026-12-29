/** Numbers of the settlements (M5-03), for tuning. */

import { VILLAGE_CLEARING_M } from '../../world/vegetation/clearing';

export const SETTLEMENT_PARAMS = {
  /** Stocks move, and a group looks for a place, every so many ticks (1/8 game hour, 5 s at 1x). */
  stepTicks: 50,
  /** The first group comes this long after the effigy that calls it was raised. */
  arrivalTicks: 100,
} as const;

/**
 * What people call a dry spell, a storm and much rain (M5-36). All but the storm is measured by what
 * is normal for the place and the season, so that it comes about as often in a dry land as in a wet
 * one. How often: "Settlements" in docs/systems/people.md.
 */
export const SKY = {
  /** `wetness` is the mean of about so many hours. */
  memoryHours: 36,
  /** Wetness at which a dry spell begins and ends. */
  dry: { below: 0.4, until: 0.7 },
  /** Strength of the hour, 0-100 (`PlaceHour.storm`). */
  storm: { from: 20, until: 5 },
  /**
   * Percent of the normal rain; and at least so many tenths of mm per day, half of it to go on: less
   * is hardly seen (`VISIBLE_PRECIP_MM`).
   */
  rain: { from: 150, until: 100, fell: 15 },
  /** Share of the water brought home: in a dry spell this x wetness, but never less; while it rains. */
  water: { dry: 1, least: 0.2, rain: 4 },
} as const;

/** Where a group may live. Metres; distances along the ground. */
export const SITE_PARAMS = {
  /** The ground of the settlement: dry, and out of reach of the god's shaping. */
  radiusM: VILLAGE_CLEARING_M,
  /** Dry this far beyond it. */
  dryMarginM: 10,
  /** Between points asked for water: the narrowest river is twice as wide. */
  waterStepM: 2.5,
  maxSlope: 0.25,
  /** The edge is at most so much higher or lower than the middle: no cliff runs through it. */
  maxStepM: 10,
  /** Between the middle of a settlement and any effigy, whichever came first. */
  effigyClearM: 60,
  /** Between the middles of two settlements. */
  spacingM: 400,
  /**
   * Rings around an effigy (or a lost home) that are searched, the second only if the first has
   * nothing. An effigy reveals ~1,000 m.
   */
  bands: [
    [120, 600],
    [660, 960],
  ],
  ringM: 60,
  /** Between two places compared on one ring. */
  arcM: 100,
  /** Fresh water and the effigy count less with distance: to 1/e at so many metres. */
  freshWaterScaleM: 300,
  nearScaleM: 400,
  /** Farther places are only taken if they are better by this factor, which saves most of the search. */
  worthwhile: 1.25,
} as const;

/**
 * The simple village until people build (M5-07): a hut per house, a store and a fire. Metres. The
 * models are drawn `scale` times their size, so that a house of a dozen fits into a hut and huts
 * can be told from village height.
 */
export const LAYOUT_PARAMS = {
  scale: 1.4,
  /** Foot of the models at true size: to the eaves, round the ladder, round the stones. */
  hutM: 3.2,
  storeM: 2.2,
  fireM: 0.8,
  /** From the middle of a hut to its doorway, at true size: inside the wall, out of sight. */
  insideM: 1.9,
  /** Free ground kept round every foot, and between two of them. */
  passM: 0.3,
  gapM: 3,
  /** Middle of the huts from the fire: one ring, or two when there are more than fit. */
  ringsM: [16, 26],
  onFirstRing: 7,
  /** No more: 5,000 triangles. Further houses share. */
  maxHuts: 13,
  /** How far each may stand from its even place on the ring: radians, metres. */
  jitter: [0.12, 1.2],
  /** Highest less lowest point under the foot: taken in this order. */
  dropsM: [1, 1.8, 3.5],
} as const;
