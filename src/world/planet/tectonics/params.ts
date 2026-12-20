/**
 * Tectonics parameters (M3-01). Angles are great-circle radians on the unit sphere (Earth scale:
 * 0.01 rad = 64 km of the 1:1000 Earth the climate assumes; one n = 128 cell is ~0.012 rad),
 * speeds in cm/yr (Earth plates move 1-10 cm/yr), elevations normalized (sea level 0, [-1, 1];
 * 1 = 254.8 m, see shared/scale). See docs/ARCHITECTURE.md, "Tectonics".
 */

export interface TectonicsParams {
  /** Plate count range (inclusive), drawn from the seed. */
  readonly minPlates: number;
  readonly maxPlates: number;
  /** Fraction of plates that carry a continent (at least 2 and at least 2 oceanic plates). */
  readonly continentalPlateShare: number;
  /** Minimum angle between plate seeds (radians; relaxed if seeds cannot be placed). */
  readonly seedSeparation: number;
  /** Plate growth rate range (larger grows faster: big and small plates, like Earth's). */
  readonly growthMin: number;
  readonly growthMax: number;
  /**
   * Domain warp of the plate partition (M3-01a): directions are displaced by `plateWarp` (radians,
   * roughly) x a 3-channel fbm of `plateWarpOctaves` octaves from `plateWarpFrequency`, so plate
   * outlines are irregular curves at several scales.
   */
  readonly plateWarp: number;
  readonly plateWarpFrequency: number;
  readonly plateWarpOctaves: number;
  /** Surface speed (cm/yr at 90 degrees from the Euler pole) of continental / oceanic plates. */
  readonly continentalSpeed: readonly [number, number];
  readonly oceanicSpeed: readonly [number, number];
  /**
   * Boundary classification: convergent if the closing speed is >= `obliquity` x the relative
   * speed, divergent if <= -`obliquity` x, else transform (0.35 = within ~70 degrees of head-on).
   */
  readonly obliquity: number;
  /** Smoothing passes of the closing/shear speeds along boundary cells (coherent segments). */
  readonly boundarySmoothPasses: number;
  /** Area share of continental crust (exact, by quantile of the crust score). */
  readonly continentalCrust: number;
  /** Crust score: plate bias (+ continental, - oceanic) and noise amplitude / frequency. */
  readonly crustBias: number;
  readonly crustNoise: number;
  readonly crustNoiseFrequency: number;
  /** Oceanic-crust regions smaller than this share of the cells become continental. */
  readonly minOceanBasin: number;
  /**
   * Divergent boundaries open ocean between continents: the crust score drops by
   * `riftOpening x speed/5` within `riftOpeningWidth x speed/5` of a divergent boundary.
   */
  readonly riftOpening: number;
  readonly riftOpeningWidth: number;
  /** Ocean floor depth: ridge crest and abyssal plain, reached at `oceanAge` from the ridge. */
  readonly ridgeDepth: number;
  readonly abyssDepth: number;
  readonly oceanAge: number;
  /** Continental shelf depth, flat width and where the slope reaches the ocean floor. */
  readonly shelfDepth: number;
  readonly shelfWidth: number;
  readonly slopeWidth: number;
  /** Continental surface: coast height, interior rise and the distance it takes. */
  readonly coastHeight: number;
  readonly interiorRise: number;
  readonly interiorWidth: number;
  /** Broad continental basins and uplands (fbm amplitude / frequency). */
  readonly basinNoise: number;
  readonly basinFrequency: number;
  /** Worn ancient fold belts inside continents: peak height and noise frequency. */
  readonly orogenHeight: number;
  readonly orogenFrequency: number;
  /** Hotspot (plume) count range, volcano radius and spacing along the chain (radians). */
  readonly hotspots: readonly [number, number];
  readonly hotspotRadius: number;
  readonly hotspotSpacing: number;
  /** Soft ceiling of the tectonic elevation: linear up to `peakKnee`, saturating to `peakCeiling`. */
  readonly peakKnee: number;
  readonly peakCeiling: number;
  /** Smoothing passes (3 x 3 binomial) over the tectonic elevation. */
  readonly smoothPasses: number;
}

export const DEFAULT_TECTONICS_PARAMS: TectonicsParams = {
  minPlates: 10,
  maxPlates: 16,
  continentalPlateShare: 0.45,
  seedSeparation: 0.45,
  growthMin: 0.55,
  growthMax: 1.6,
  plateWarp: 0.28,
  plateWarpFrequency: 2.2,
  plateWarpOctaves: 3,
  continentalSpeed: [1.5, 4.5],
  oceanicSpeed: [3, 9],
  obliquity: 0.35,
  boundarySmoothPasses: 2,
  continentalCrust: 0.37,
  crustBias: 0.22,
  crustNoise: 0.8,
  crustNoiseFrequency: 1.5,
  minOceanBasin: 0.006,
  riftOpening: 0.5,
  riftOpeningWidth: 0.12,
  ridgeDepth: -0.24,
  abyssDepth: -0.62,
  oceanAge: 0.55,
  shelfDepth: -0.035,
  shelfWidth: 0.02,
  slopeWidth: 0.07,
  coastHeight: 0.05,
  interiorRise: 0.24,
  interiorWidth: 0.14,
  basinNoise: 0.08,
  basinFrequency: 3,
  orogenHeight: 0.24,
  orogenFrequency: 2.6,
  hotspots: [3, 6],
  hotspotRadius: 0.014,
  hotspotSpacing: 0.04,
  peakKnee: 0.5,
  peakCeiling: 0.82,
  smoothPasses: 1,
};
