/** Numbers of the movement of people (M5-04), for tuning. */

type Range = readonly [min: number, max: number];

/** When people decide; see docs/ARCHITECTURE.md, "Where people think". */
export const THINK = {
  /** Each person is stepped at their own one of so many ticks (5 s at 1x). */
  stepTicks: 50,
  /** A thought is asked for at least so long before it is needed. */
  leadTicks: 100,
  /**
   * Whoever stands somewhere without having walked there (they came just now, or found no way) thinks
   * of nothing new for so long, up to three times that by person, so that a group that comes at night
   * does not go to bed as one. Meanwhile all the ground around a new home is looked at.
   */
  settleTicks: 150,
} as const;

/** What people can walk on. */
export const WALK_GROUND = {
  /** Side of a cell (metres). */
  cellM: 16,
  /** Cells along the side of a tile. */
  tileCells: 16,
  /**
   * Points looked at along the side of a cell, both edges included: every ~5.3 m, about the
   * narrowest river (5 m).
   */
  probes: 4,
  /** Steeper ground (rise over run, over ~11 m) is closed. */
  maxSlope: 0.6,
  /** A slope of 1 makes the way so many times longer. */
  slopeCost: 4,
  /** Who is cut off climbs over steep ground: how dear a metre of it is, up to 254 (32 = level). */
  climbCost: 254,
  /** Cells that reach nearer to an effigy are closed: its statue stands there (metres). */
  effigyM: 14,
  /** Cells around each settlement that are looked at ahead of time, and how many per tick. */
  readyRadiusM: 240,
  readyPerTick: 5,
} as const;

/** The way from a village to its water (M5-40). */
export const WATER_WAY = {
  /** Water farther away than this is none that people fetch by foot (metres). */
  reachM: 352,
  /** With full jars nobody goes over steeper ground (rise over run); without, up to `WALK_GROUND.maxSlope`. */
  maxSlope: 0.35,
  /** They are cut off if the way round is longer than the direct one by this factor and so many metres. */
  detour: 1.4,
  extraM: 40,
  /** They bring home less as the way is longer, but never less than this share. */
  least: 0.35,
} as const;

/** The search for a path. */
export const PATH = {
  /** Cells around the straight way that a detour may use. */
  marginCells: 5,
  /** Farther goals are refused (metres). */
  maxM: 1000,
  /** Open ground of fewer cells is a hilltop or pit among steep ground: left, never sought. */
  pocketCells: 6,
  /** Climbing, they walk at this share of their pace. */
  climbPace: 0.5,
  /** The ground this far ahead of a walker is checked at every step (ticks). */
  watchTicks: 60,
} as const;

/** How people move about, by age group: metres per second at 1x. */
export const PACE = {
  child: [0.95, 1.3] as Range,
  adult: [1.15, 1.45] as Range,
  elder: [0.75, 1] as Range,
} as const;
