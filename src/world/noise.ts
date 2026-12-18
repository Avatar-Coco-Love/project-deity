/**
 * Seeded 3D noise for terrain generation. Pure TypeScript (no three.js, no DOM, no Math.random).
 *
 * - {@link createSimplex3}: 3D simplex noise (Gustavson's formulation) whose permutation table is
 *   shuffled by the seeded RNG, so the same seed always gives the same field.
 * - {@link createFbm} / {@link createRidged}: fractal sums of octaves of a base noise.
 *
 * Terrain samples these at unit-sphere directions (x, y, z), so there are no seams or polar
 * pinching: the field is defined in 3D and the sphere just slices it.
 */

import { createRng } from '../shared/rng';

/** A scalar 3D noise field. */
export type Noise3 = (x: number, y: number, z: number) => number;

/** The 12 gradient directions (cube edge midpoints), flattened xyz. */
const GRAD3 = new Float64Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1,
  0, 1, -1, 0, -1, -1,
]);

/** Corner offsets (i1, j1, k1, i2, j2, k2) of the six tetrahedra of a skewed cube cell. */
const CORNERS = new Int8Array([
  1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0,
  1, 1, 0,
]);

/** Contribution of one simplex corner (radial falloff with r^2 = 0.5, C1-continuous). */
function corner(gradIndex: number, x: number, y: number, z: number): number {
  let t = 0.5 - x * x - y * y - z * z;
  if (t <= 0) return 0;
  t *= t;
  const g = gradIndex * 3;
  return (
    t * t * ((GRAD3[g] as number) * x + (GRAD3[g + 1] as number) * y + (GRAD3[g + 2] as number) * z)
  );
}

const F3 = 1 / 3;
const G3 = 1 / 6;

/**
 * Output scale so that simplex values fill [-1, 1]. With the r^2 = 0.5 kernel (which keeps the
 * field C1-continuous) the raw extreme is ~0.014 (measured over 2M samples: max |v| ~0.91 after
 * scaling); the result is clamped to [-1, 1] as a guarantee.
 */
const SIMPLEX_SCALE = 70;

/**
 * Seeded 3D simplex noise in [-1, 1] (continuous, zero mean, feature size ~1 unit).
 * `seed` may be any integer or string (see `createRng`).
 */
export function createSimplex3(seed: number | string): Noise3 {
  const rng = createRng(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  rng.shuffle(p);
  const perm = new Uint8Array(512);
  const permMod12 = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    const v = p[i & 255] as number;
    perm[i] = v;
    permMod12[i] = v % 12;
  }

  return (x: number, y: number, z: number): number => {
    // Skew to the simplex lattice and find the containing cell.
    const s = (x + y + z) * F3;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const k = Math.floor(z + s);
    const t = (i + j + k) * G3;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const z0 = z - (k - t);

    // Which of the six tetrahedra are we in? Pick the 2nd and 3rd corner offsets.
    let c: number;
    if (x0 >= y0) c = y0 >= z0 ? 0 : x0 >= z0 ? 1 : 2;
    else c = y0 < z0 ? 3 : x0 < z0 ? 4 : 5;
    c *= 6;
    const i1 = CORNERS[c] as number;
    const j1 = CORNERS[c + 1] as number;
    const k1 = CORNERS[c + 2] as number;
    const i2 = CORNERS[c + 3] as number;
    const j2 = CORNERS[c + 4] as number;
    const k2 = CORNERS[c + 5] as number;

    const ii = i & 255;
    const jj = j & 255;
    const kk = k & 255;
    const h0 = permMod12[ii + (perm[jj + (perm[kk] as number)] as number)] as number;
    const h1 = permMod12[ii + i1 + (perm[jj + j1 + (perm[kk + k1] as number)] as number)] as number;
    const h2 = permMod12[ii + i2 + (perm[jj + j2 + (perm[kk + k2] as number)] as number)] as number;
    const h3 = permMod12[ii + 1 + (perm[jj + 1 + (perm[kk + 1] as number)] as number)] as number;

    const n =
      corner(h0, x0, y0, z0) +
      corner(h1, x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3) +
      corner(h2, x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3) +
      corner(h3, x0 - 1 + 3 * G3, y0 - 1 + 3 * G3, z0 - 1 + 3 * G3);
    const v = SIMPLEX_SCALE * n;
    return v > 1 ? 1 : v < -1 ? -1 : v;
  };
}

/** Parameters of a fractal (multi-octave) noise sum. */
export interface FractalParams {
  /** Number of octaves, >= 1. */
  readonly octaves: number;
  /** Frequency of the first octave (input is multiplied by it). */
  readonly frequency: number;
  /** Frequency multiplier per octave. Default 2. */
  readonly lacunarity?: number;
  /** Amplitude multiplier per octave. Default 0.5. */
  readonly gain?: number;
}

/**
 * Per-octave input offsets. Octaves of one base noise would otherwise all share a lattice point at
 * the origin; offsetting them decorrelates the octaves.
 */
function octaveOffset(octave: number): number {
  return octave * 19.19 + 7.31;
}

function validate(params: FractalParams): { lacunarity: number; gain: number } {
  if (!Number.isInteger(params.octaves) || params.octaves < 1) {
    throw new RangeError(`octaves must be an integer >= 1, got ${params.octaves}`);
  }
  if (!(params.frequency > 0)) throw new RangeError(`frequency must be > 0`);
  return { lacunarity: params.lacunarity ?? 2, gain: params.gain ?? 0.5 };
}

/** Fractal Brownian motion: amplitude-normalized sum of octaves, in [-1, 1]. */
export function createFbm(noise: Noise3, params: FractalParams): Noise3 {
  const { lacunarity, gain } = validate(params);
  const { octaves, frequency } = params;
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  const invNorm = 1 / norm;
  return (x: number, y: number, z: number): number => {
    let sum = 0;
    let amp = 1;
    let f = frequency;
    for (let o = 0; o < octaves; o++) {
      const off = octaveOffset(o);
      sum += amp * noise(x * f + off, y * f - off, z * f + off);
      amp *= gain;
      f *= lacunarity;
    }
    return sum * invNorm;
  };
}

/**
 * Ridged multifractal noise in [0, 1]: octaves of `(1 - |n|)^2`, each weighted by the previous
 * octave so detail concentrates on the ridges. Sharp crests, good for mountain ranges.
 */
export function createRidged(noise: Noise3, params: FractalParams): Noise3 {
  const { lacunarity, gain } = validate(params);
  const { octaves, frequency } = params;
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  const invNorm = 1 / norm;
  return (x: number, y: number, z: number): number => {
    let sum = 0;
    let amp = 1;
    let f = frequency;
    let weight = 1;
    for (let o = 0; o < octaves; o++) {
      const off = octaveOffset(o);
      let r = 1 - Math.abs(noise(x * f + off, y * f - off, z * f + off));
      r *= r;
      r *= weight;
      sum += amp * r;
      weight = r * 2 > 1 ? 1 : r * 2;
      amp *= gain;
      f *= lacunarity;
    }
    return sum * invNorm;
  };
}
