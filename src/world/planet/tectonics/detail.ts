/**
 * Noise detail on top of the tectonic relief (M3-01): the M1-04 noise fields (`createTerrainNoise`)
 * recombined as detail: continent fbm (coastline wiggle, hills and basins), ridged noise scaled by
 * the tectonic uplift (rugged mountain belts, plains stay smooth) and the small detail fbm. Used
 * at cell centres by the planet stage and per vertex by the chunk terrain (`planetTerrain.ts`),
 * so the chunks reproduce the planet at the centres and keep full-resolution detail in between.
 */

import { type TerrainNoiseSample, createTerrainNoise } from '../../terrain';

export const NOISE_DETAIL = {
  /** Weight of the M1-04 continent fbm (minus its sea level, ~[-0.7, 0.7]). */
  continent: 0.12,
  /** Weight of the ridged noise at full uplift. */
  ridge: 0.42,
  /** Uplift (normalized) at which the ridges reach full weight. */
  upliftFull: 0.45,
  /**
   * Subtracted from the ridged noise (in [0, 1]) so it roughens without lifting much on average.
   * 0.3 until M3-13, whose band-limited ridges are ~0.035 higher on average (rounded high-octave
   * creases): raised by the same amount so the mean mountain lift is unchanged.
   */
  ridgeMean: 0.335,
  /** Weight of the small detail fbm. */
  detail: 0.05,
} as const;

/**
 * Detail elevation from the noise components and the uplift at a point. `ridge` is only read
 * when `uplift > 0` (the ridge weight is 0 otherwise, so the result is continuous).
 */
export function noiseDetail(
  continent: number,
  ridge: number,
  detail: number,
  uplift: number,
): number {
  let e = NOISE_DETAIL.continent * continent + NOISE_DETAIL.detail * detail;
  if (uplift > 0) {
    const r = uplift >= NOISE_DETAIL.upliftFull ? 1 : uplift / NOISE_DETAIL.upliftFull;
    e += NOISE_DETAIL.ridge * r * (ridge - NOISE_DETAIL.ridgeMean);
  }
  return e;
}

/** Per-point noise detail of a seed: `at(x, y, z, uplift)` (unit direction). Allocation-free. */
export interface NoiseDetailFn {
  at(x: number, y: number, z: number, uplift: number): number;
}

export function createNoiseDetail(seed: number | string): NoiseDetailFn {
  const noise = createTerrainNoise(seed);
  const s: TerrainNoiseSample = { continent: 0, ridge: 0, detail: 0 };
  return {
    at(x, y, z, uplift) {
      noise.sample(x, y, z, s, uplift > 0);
      return noiseDetail(s.continent, s.ridge, s.detail, uplift);
    },
  };
}
