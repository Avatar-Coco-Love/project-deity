import { describe, expect, it } from 'vitest';
import {
  createBandLimitedRidged,
  createFbm,
  createRidged,
  createSimplex3,
  createSimplex3Grad,
  type Noise3,
} from '../../src/world/noise';
import { createRng } from '../../src/shared/rng';
import { chunkVertexSpacing } from '../../src/world/planetTerrain';
import {
  FINEST_VERTEX_SPACING,
  RIDGE_CREASE_WIDTH,
  createTerrainNoise,
} from '../../src/world/terrain';
import { DRAWN_MAX_LOD } from '../../src/world/quadtree';
import { DEFAULT_CHUNK_RESOLUTION } from '../../src/world/faceMesh';
import { fastExpect } from '../support/fastExpect';

/** Deterministic pseudo-random sample points (no Math.random in tests either). */
function points(n: number, spread: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    out.push([
      Math.sin(i * 12.9898) * spread,
      Math.sin(i * 78.233 + 1) * spread,
      Math.sin(i * 37.719 + 2) * spread,
    ]);
  }
  return out;
}

const PTS = points(20000, 20);

describe('createSimplex3', () => {
  it('matches golden values (fails if the algorithm or seeding changes)', () => {
    const n = createSimplex3(1337);
    expect(n(0.1, 0.2, 0.3)).toBeCloseTo(0.48390633666666666, 12);
    expect(n(1.5, -2.25, 3.75)).toBeCloseTo(-0.5938720703124996, 12);
    expect(n(-7.1, 4.4, 0.05)).toBeCloseTo(-0.5729755662408371, 12);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = createSimplex3(7);
    const b = createSimplex3(7);
    const c = createSimplex3(8);
    const s = createSimplex3('seven');
    let diff = 0;
    for (const [x, y, z] of PTS.slice(0, 500)) {
      expect(a(x, y, z)).toBe(b(x, y, z));
      if (a(x, y, z) !== c(x, y, z)) diff++;
      expect(Number.isFinite(s(x, y, z))).toBe(true);
    }
    expect(diff).toBeGreaterThan(450);
  });

  it('stays in [-1, 1], has ~zero mean and uses most of its range', () => {
    const n = createSimplex3(3);
    let sum = 0;
    let max = 0;
    for (const [x, y, z] of PTS) {
      const v = n(x, y, z);
      fastExpect(v).toBeGreaterThanOrEqual(-1);
      fastExpect(v).toBeLessThanOrEqual(1);
      sum += v;
      max = Math.max(max, Math.abs(v));
    }
    expect(Math.abs(sum / PTS.length)).toBeLessThan(0.02);
    expect(max).toBeGreaterThan(0.7);
  });

  it('is continuous: nearby points have nearby values', () => {
    const n = createSimplex3(11);
    const h = 1e-4;
    for (const [x, y, z] of PTS.slice(0, 2000)) {
      const v = n(x, y, z);
      expect(Math.abs(n(x + h, y, z) - v)).toBeLessThan(0.01);
      expect(Math.abs(n(x, y - h, z) - v)).toBeLessThan(0.01);
      expect(Math.abs(n(x, y, z + h) - v)).toBeLessThan(0.01);
    }
  });

  it('is zero at lattice points', () => {
    const n = createSimplex3(5);
    expect(n(0, 0, 0)).toBe(0);
    expect(n(3, -2, 7)).toBe(0);
  });
});

describe('createFbm / createRidged', () => {
  const base = createSimplex3(99);

  it('fbm stays in [-1, 1] and is deterministic', () => {
    const f = createFbm(base, { octaves: 5, frequency: 1.3 });
    const g = createFbm(createSimplex3(99), { octaves: 5, frequency: 1.3 });
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      const v = f(x, y, z);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(g(x, y, z)).toBe(v);
    }
  });

  it('one-octave fbm equals the scaled base noise plus the octave offset', () => {
    const f = createFbm(base, { octaves: 1, frequency: 2 });
    const off = 7.31;
    expect(f(0.3, 0.4, 0.5)).toBe(base(0.6 + off, 0.8 - off, 1.0 + off));
  });

  it('ridged stays in [0, 1]', () => {
    const r = createRidged(base, { octaves: 5, frequency: 2 });
    let max = 0;
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      const v = r(x, y, z);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      max = Math.max(max, v);
    }
    expect(max).toBeGreaterThan(0.5);
  });

  it('rejects invalid parameters', () => {
    expect(() => createFbm(base, { octaves: 0, frequency: 1 })).toThrow(RangeError);
    expect(() => createFbm(base, { octaves: 2.5, frequency: 1 })).toThrow(RangeError);
    expect(() => createRidged(base, { octaves: 2, frequency: 0 })).toThrow(RangeError);
  });
});

describe('band-limited ridges (M3-13)', () => {
  const H = FINEST_VERTEX_SPACING;
  const MOUNTAINS = { octaves: 5, frequency: 2.4, gain: 0.5 };

  /** `n` random great-circle-ish lines on the unit sphere: start point and unit tangent. */
  function lines(n: number, seed: string): number[][] {
    const rng = createRng(seed);
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      let [x, y, z] = [rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1];
      const l = Math.hypot(x, y, z);
      [x, y, z] = [x / l, y / l, z / l];
      let [tx, ty, tz] = [rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1];
      const d = tx * x + ty * y + tz * z;
      [tx, ty, tz] = [tx - d * x, ty - d * y, tz - d * z];
      const tl = Math.hypot(tx, ty, tz);
      out.push([x, y, z, tx / tl, ty / tl, tz / tl]);
    }
    return out;
  }

  /**
   * Largest |second difference| / step^2 of `f` along each line (length 40 H, whatever the step),
   * per line.
   */
  function curvatures(f: Noise3, ls: number[][], step: number): number[] {
    const samples = Math.round((40 * H) / step);
    return ls.map(([x, y, z, tx, ty, tz]) => {
      let prev2 = 0;
      let prev = 0;
      let max = 0;
      for (let k = 0; k < samples; k++) {
        const v = f(
          (x as number) + (tx as number) * k * step,
          (y as number) + (ty as number) * k * step,
          (z as number) + (tz as number) * k * step,
        );
        if (k >= 2) max = Math.max(max, Math.abs(v - 2 * prev + prev2) / (step * step));
        prev2 = prev;
        prev = v;
      }
      return max;
    });
  }
  const quantile = (a: number[], q: number): number =>
    [...a].sort((p, r) => p - r)[Math.floor(q * (a.length - 1))] as number;

  it('the finest vertex spacing comes from the drawn lod and chunk resolution', () => {
    expect(FINEST_VERTEX_SPACING).toBe(chunkVertexSpacing(DRAWN_MAX_LOD, DEFAULT_CHUNK_RESOLUTION));
    expect(FINEST_VERTEX_SPACING).toBeCloseTo((0.044 * Math.PI) / 180, 5);
  });

  it('the gradient simplex has the same values and the analytic gradient', () => {
    const plain = createSimplex3(5);
    const withGrad = createSimplex3Grad(5);
    const g = new Float64Array(3);
    const e = 1e-6;
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      expect(withGrad(x, y, z, g)).toBe(plain(x, y, z));
      const fd = [
        (plain(x + e, y, z) - plain(x - e, y, z)) / (2 * e),
        (plain(x, y + e, z) - plain(x, y - e, z)) / (2 * e),
        (plain(x, y, z + e) - plain(x, y, z - e)) / (2 * e),
      ];
      for (let i = 0; i < 3; i++)
        expect(Math.abs((g[i] as number) - (fd[i] as number))).toBeLessThan(1e-6);
    }
  });

  it('is the plain ridge at creaseWidth 0, deterministic, in [0, 1], and rejects bad widths', () => {
    const plain = createRidged(createSimplex3(7), MOUNTAINS);
    const zero = createBandLimitedRidged(createSimplex3Grad(7), MOUNTAINS, 0);
    const a = createBandLimitedRidged(createSimplex3Grad(7), MOUNTAINS, 0.01);
    const b = createBandLimitedRidged(createSimplex3Grad(7), MOUNTAINS, 0.01);
    for (const [x, y, z] of PTS.slice(0, 3000)) {
      expect(zero(x, y, z)).toBe(plain(x, y, z));
      const v = a(x, y, z);
      expect(b(x, y, z)).toBe(v);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(() => createBandLimitedRidged(createSimplex3Grad(7), MOUNTAINS, -1)).toThrow(RangeError);
  });

  it('has bounded curvature at lod-6 spacing where the sharp ridge has kinks', () => {
    // One octave at the mountains' base frequency: a kink's |second difference| / step^2 grows
    // as 1 / step; a smooth crest's converges. Refining the step 8x must not raise the band-
    // limited ridge's curvature much, while the sharp ridge's grows several times.
    const oct = { octaves: 1, frequency: 2.4 };
    const sharp = createRidged(createSimplex3(11), oct);
    const smooth = createBandLimitedRidged(createSimplex3Grad(11), oct, RIDGE_CREASE_WIDTH);
    const ls = lines(400, 'curvature');
    const ratio = (f: Noise3): number =>
      quantile(curvatures(f, ls, H / 8), 0.99) / quantile(curvatures(f, ls, H), 0.99);
    expect(ratio(sharp)).toBeGreaterThan(3);
    expect(ratio(smooth)).toBeLessThan(1.3);
  });

  it('the terrain ridges turn less per lod-6 vertex than the sharp ridge (no zigzag creases)', () => {
    // Slope change per vertex (|second difference| / spacing) along lines on the sphere, max
    // per line, for the mountains' ridged noise at the domain-warped point. Measured p90: sharp
    // ~22, band-limited ~10 (the smooth high octaves alone, crease-free, give ~9).
    const seed = 'deity';
    const noise = createTerrainNoise(seed);
    const root = createRng(seed).fork('terrain');
    const sharp = createRidged(createSimplex3(root.fork('mountains').seed), MOUNTAINS);
    const s = { continent: 0, ridge: 0, detail: 0 };
    const w = new Float64Array(3);
    const at =
      (ridge: Noise3): Noise3 =>
      (x, y, z) => {
        const l = Math.hypot(x, y, z);
        noise.sample(x / l, y / l, z / l, s, false, w, 0);
        return ridge(w[0] as number, w[1] as number, w[2] as number);
      };
    const ls = lines(600, 'terrain ridges');
    const turn = (f: Noise3): number => quantile(curvatures(f, ls, H), 0.9) * H;
    const sharpTurn = turn(at(sharp));
    const newTurn = turn(at(noise.ridgeAt));
    expect(newTurn).toBeLessThan(0.6 * sharpTurn);
  });

  it('keeps the crests and the coarse octave close to the sharp ridge', () => {
    // The base octave (the shape seen from orbit and mid zoom) moves by ~0.01 on average (the
    // rounding's flank offset, at most ~2 w); the full ridge keeps its crest height and rises by
    // ~0.035 on average (the high octaves are rounded most; `NOISE_DETAIL.ridgeMean` absorbs it).
    const oct = { octaves: 1, frequency: 2.4 };
    const sharp1 = createRidged(createSimplex3(13), oct);
    const smooth1 = createBandLimitedRidged(createSimplex3Grad(13), oct, RIDGE_CREASE_WIDTH);
    const sharp5 = createRidged(createSimplex3(13), MOUNTAINS);
    const smooth5 = createBandLimitedRidged(createSimplex3Grad(13), MOUNTAINS, RIDGE_CREASE_WIDTH);
    let sum1 = 0;
    let max1 = 0;
    let sum5 = 0;
    let crestSharp = 0;
    let crestSmooth = 0;
    const pts = points(20000, 1);
    for (const [x, y, z] of pts) {
      const d1 = smooth1(x, y, z) - sharp1(x, y, z);
      fastExpect(d1).toBeGreaterThanOrEqual(0);
      sum1 += d1;
      max1 = Math.max(max1, d1);
      sum5 += smooth5(x, y, z) - sharp5(x, y, z);
      crestSharp = Math.max(crestSharp, sharp5(x, y, z));
      crestSmooth = Math.max(crestSmooth, smooth5(x, y, z));
    }
    expect(sum1 / pts.length).toBeLessThan(0.02);
    expect(max1).toBeLessThan(0.08);
    expect(sum5 / pts.length).toBeGreaterThan(0.02);
    expect(sum5 / pts.length).toBeLessThan(0.05);
    expect(Math.abs(crestSmooth - crestSharp)).toBeLessThan(0.03);
  });
});
