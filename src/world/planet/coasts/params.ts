/**
 * Coast constants (M3-02). See docs/ARCHITECTURE.md, "Coasts". Distances along the grid are in
 * planet-grid cells (one cell is pi / (2 n) radians, ~78 m at n = 128), heights and depths in
 * metres (shared/scale, the default land relief).
 */

/** Coast class of a shore cell (`coast` field). */
export const CoastType = {
  /** Not a shore cell (inland or open sea). */
  None: 0,
  /** Sandy beach: gentle, the default. */
  Beach: 1,
  /** Cliff: steep coast, a rock face down to the water. */
  Cliff: 2,
  /** Rocky shore: moderately steep, exposed or ice-scoured. */
  Rocky: 3,
  /** Marsh / delta: river mouths and sheltered flat coasts (mud, reeds, murky water). */
  Marsh: 4,
  /** Coral / tropical shallows: warm all year, white sand and reefs on a light shelf. */
  Coral: 5,
} as const;
export type CoastType = (typeof CoastType)[keyof typeof CoastType];

/** Display names, indexed by {@link CoastType}. */
export const COAST_NAMES: readonly string[] = [
  'none',
  'beach',
  'cliff',
  'rocky',
  'marsh / delta',
  'coral shallows',
];

/** Tuning of the `coasts` and `shelf` stages. */
export interface CoastParams {
  /** Coastal slope (rise over run) from which a coast is a cliff. */
  readonly cliffSlope: number;
  /** A wave-cut cliff: at least this slope with at least {@link CoastParams.cliffExposure}. */
  readonly exposedCliffSlope: number;
  readonly cliffExposure: number;
  /** Rocky from this slope, or from {@link CoastParams.exposedRockySlope} when exposed. */
  readonly rockySlope: number;
  readonly exposedRockySlope: number;
  readonly rockyExposure: number;
  /** Ice-scoured rocky coasts: annual mean below this (C) and slope above `coldRockySlope`. */
  readonly coldRockyC: number;
  readonly coldRockySlope: number;
  /** Delta: a river mouth with at least this discharge (km^2-equivalent). */
  readonly deltaMinDischarge: number;
  /** Marsh: sheltered (exposure below), flat (slope below), not frozen (mean above, C). */
  readonly marshMaxExposure: number;
  readonly marshMaxSlope: number;
  readonly marshMinC: number;
  /** Coral: annual mean at least this, coldest season at least `coralColdestC` (C). */
  readonly coralMeanC: number;
  readonly coralColdestC: number;
  /** Fetch rays: steps of one cell, at most this many (open water beyond counts as 1). */
  readonly fetchSteps: number;
  /** Half spread (radians) of the two side rays around the upwind ray. */
  readonly fetchSpread: number;
  /** Wind speed (m/s) at which the wind term is full; weaker winds raise smaller waves. */
  readonly fullWindMs: number;
  /** Share of the exposure from the omnidirectional openness (swell from any side). */
  readonly opennessShare: number;
  /** Openness ring radius (cells). */
  readonly opennessRadius: number;
  /** Shelf depth (m) one cell off the coast and at the shelf break. */
  readonly shelfCoastDepthM: number;
  readonly shelfBreakDepthM: number;
  /** Shelf width (cells from the coast) on passive and active (convergent) margins. */
  readonly shelfWidthPassive: number;
  readonly shelfWidthActive: number;
  /** Width (cells) over which the shelf blends back into the tectonic ocean floor. */
  readonly shelfSlopeWidth: number;
  /** A convergent boundary within this many cells makes a margin active (narrow shelf). */
  readonly activeMarginReach: number;
  /** Shallowest allowed sea floor (m below sea level): shaping never makes new land. */
  readonly minDepthM: number;
  /**
   * Furthest (share of a cell) the shelf may move the coastline toward the sea (M3-12). The drawn
   * coast is where the bilinear elevation between a land cell and an ocean neighbour crosses 0;
   * raising that ocean cell to the shallow coast depth would pull the crossing to just off the
   * ocean cell's centre everywhere, so a coast along a grid line became a ruler-straight line.
   * First-ring ocean cells keep at least the depth that holds the crossing within this share.
   */
  readonly shelfCoastShift: number;
}

export const DEFAULT_COAST_PARAMS: CoastParams = {
  cliffSlope: 0.75,
  exposedCliffSlope: 0.5,
  cliffExposure: 0.4,
  rockySlope: 0.38,
  exposedRockySlope: 0.22,
  rockyExposure: 0.4,
  coldRockyC: -3,
  coldRockySlope: 0.15,
  deltaMinDischarge: 0.4,
  marshMaxExposure: 0.2,
  marshMaxSlope: 0.12,
  marshMinC: 2,
  coralMeanC: 23,
  coralColdestC: 19,
  fetchSteps: 32,
  fetchSpread: 0.6,
  fullWindMs: 7,
  opennessShare: 0.3,
  opennessRadius: 3,
  shelfCoastDepthM: 6,
  shelfBreakDepthM: 16,
  shelfWidthPassive: 6,
  shelfWidthActive: 2,
  shelfSlopeWidth: 4,
  activeMarginReach: 5,
  minDepthM: 0.5,
  shelfCoastShift: 0.15,
};
