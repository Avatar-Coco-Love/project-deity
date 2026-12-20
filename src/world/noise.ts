/**
 * Seeded 3D noise for terrain generation. Pure TypeScript (no three.js, no DOM, no Math.random).
 *
 * - {@link createSimplex3}: 3D simplex noise (Gustavson's formulation) whose permutation table is
 *   shuffled by the seeded RNG, so the same seed always gives the same field.
 * - {@link createSimplex3Grad}: the same noise with its analytic gradient.
 * - {@link createFbm} / {@link createRidged} / {@link createBandLimitedRidged}: fractal sums of
 *   octaves of a base noise.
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

/** The seeded permutation tables of a simplex noise (doubled to 512 to skip index wrapping). */
function permutationTables(seed: number | string): { perm: Uint8Array; permMod12: Uint8Array } {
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
  return { perm, permMod12 };
}

/**
 * Seeded 3D simplex noise in [-1, 1] (continuous, zero mean, feature size ~1 unit).
 * `seed` may be any integer or string (see `createRng`).
 */
export function createSimplex3(seed: number | string): Noise3 {
  const { perm, permMod12 } = permutationTables(seed);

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

/**
 * A scalar 3D noise field that also writes its gradient (d/dx, d/dy, d/dz) into `grad[0..2]`.
 */
export type Noise3Grad = (x: number, y: number, z: number, grad: Float64Array) => number;

/** Adds one simplex corner's gradient (of `corner`, before `SIMPLEX_SCALE`) into `g`. */
function cornerGrad(gradIndex: number, x: number, y: number, z: number, g: Float64Array): number {
  const t = 0.5 - x * x - y * y - z * z;
  if (t <= 0) return 0;
  const gi = gradIndex * 3;
  const ax = GRAD3[gi] as number;
  const ay = GRAD3[gi + 1] as number;
  const az = GRAD3[gi + 2] as number;
  const dot = ax * x + ay * y + az * z;
  const t2 = t * t;
  const t4 = t2 * t2;
  // d/dp of t^4 (a . p) = t^4 a - 8 t^3 (a . p) p.
  const k = 8 * t2 * t * dot;
  g[0] = (g[0] as number) + t4 * ax - k * x;
  g[1] = (g[1] as number) + t4 * ay - k * y;
  g[2] = (g[2] as number) + t4 * az - k * z;
  return t4 * dot;
}

/**
 * {@link createSimplex3} with its analytic gradient (M3-13): same seed, same value (bit-identical)
 * and the gradient of the unclamped field in `grad` (per unit of input). Somewhat slower than the
 * value-only noise; used where the local gradient is needed (band-limited ridges).
 */
export function createSimplex3Grad(seed: number | string): Noise3Grad {
  const { perm, permMod12 } = permutationTables(seed);

  return (x: number, y: number, z: number, grad: Float64Array): number => {
    const s = (x + y + z) * F3;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const k = Math.floor(z + s);
    const t = (i + j + k) * G3;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const z0 = z - (k - t);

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

    grad[0] = 0;
    grad[1] = 0;
    grad[2] = 0;
    const n =
      cornerGrad(h0, x0, y0, z0, grad) +
      cornerGrad(h1, x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3, grad) +
      cornerGrad(h2, x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3, grad) +
      cornerGrad(h3, x0 - 1 + 3 * G3, y0 - 1 + 3 * G3, z0 - 1 + 3 * G3, grad);
    grad[0] = SIMPLEX_SCALE * (grad[0] as number);
    grad[1] = SIMPLEX_SCALE * (grad[1] as number);
    grad[2] = SIMPLEX_SCALE * (grad[2] as number);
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

/**
 * Band-limited ridged multifractal (M3-13): {@link createRidged} with every octave's crease
 * rounded off over a fixed width in input space, so creases never get narrower than the mesh
 * that draws them (a sharp `|n|` crease between two vertices is drawn as a zigzag).
 *
 * Per octave (frequency f, noise n with gradient g = |grad n| at the octave's input point):
 * `|n|` becomes `sqrt(n^2 + w^2) - w` with `w = creaseWidth * f * g`. Since `|n| / (f g)` is the
 * distance to the crease in input units, every crease (any octave, steep or gentle) is rounded
 * over about `creaseWidth` either side, while the crest height stays 1 and flanks farther than a
 * few `creaseWidth` from the crest move by at most ~`w` (tiny for the low octaves, whose
 * gradients per input unit are small). C-infinity in n; `creaseWidth = 0` is exactly
 * {@link createRidged}. Same octaves as the plain ridge; the gradient comes with the value
 * ({@link createSimplex3Grad}).
 */
export function createBandLimitedRidged(
  noise: Noise3Grad,
  params: FractalParams,
  creaseWidth: number,
): Noise3 {
  const { lacunarity, gain } = validate(params);
  const { octaves, frequency } = params;
  if (!(creaseWidth >= 0)) throw new RangeError(`creaseWidth must be >= 0`);
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  const invNorm = 1 / norm;
  const grad = new Float64Array(3);
  return (x: number, y: number, z: number): number => {
    let sum = 0;
    let amp = 1;
    let f = frequency;
    let weight = 1;
    for (let o = 0; o < octaves; o++) {
      const off = octaveOffset(o);
      const n = noise(x * f + off, y * f - off, z * f + off, grad);
      const gx = grad[0] as number;
      const gy = grad[1] as number;
      const gz = grad[2] as number;
      const w = creaseWidth * f * Math.sqrt(gx * gx + gy * gy + gz * gz);
      let r = 1 - (Math.sqrt(n * n + w * w) - w);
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
