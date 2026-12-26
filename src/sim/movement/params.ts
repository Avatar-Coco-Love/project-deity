/** Numbers of the movement of people (M5-04), for tuning. */

type Range = readonly [min: number, max: number];

/** When people decide; see docs/ARCHITECTURE.md, "Where people think". */
export const THINK = {
  /** Each person is stepped at their own one of so many ticks (5 s at 1x). */
  stepTicks: 50,
  /** A thought is asked for at least so long before it is needed. */
  leadTicks: 100,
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
  readyPerTick: 2,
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

/** How people move about, by age group: metres per second at 1x, ages in years. */
export const PACE = {
  child: [0.95, 1.3] as Range,
  adult: [1.15, 1.45] as Range,
  elder: [0.75, 1] as Range,
  elderAge: 60,
} as const;

/** What people do until they have needs and a schedule (M5-05). Ticks and metres. */
export const ERRANDS = {
  /** Time spent at a place. */
  rest: { child: [100, 500] as Range, adult: [200, 900] as Range, elder: [400, 1500] as Range },
  /** Share of the walks that go to the others in the middle of the settlement. */
  toMiddle: { child: 0.25, adult: 0.3, elder: 0.5 },
  /** Share of the walks that lead out of the settlement. */
  out: { child: 0, adult: 0.4, elder: 0.08 },
  /** Places in the middle: a ring where people stand and face each other. */
  middleM: [4, 8] as Range,
  /** Places on the ground of the settlement. */
  aroundM: [10, 31] as Range,
  /** Places outside it. */
  outM: [45, 130] as Range,
  /** Nobody chooses a place nearer than this to where another stands or goes. */
  apartM: 2,
  /** Places tried before giving up until later. */
  tries: 8,
} as const;
