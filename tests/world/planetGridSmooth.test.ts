import { describe, expect, it } from 'vitest';
import { FACES, faceUvToSphere, type Face } from '../../src/shared/cubeSphere';
import { createRng, hashToUnit } from '../../src/shared/rng';
import { NEIGHBOUR_DI, PlanetGrid, createPlanetGrid } from '../../src/world/planetGrid';
import {
  FACE_BLEND_MARGIN,
  faceAcross,
  faceLatticeCoords,
  fieldSlopes,
  sampleSmooth,
  sampleSmoothStencil,
} from '../../src/world/planetGridSmooth';

type V = [number, number, number];

const grids = new Map<number, PlanetGrid>();
function grid(n: number): PlanetGrid {
  let g = grids.get(n);
  if (!g) {
    g = createPlanetGrid(n);
    grids.set(n, g);
  }
  return g;
}

const norm = (p: readonly number[]): V => {
  const l = Math.hypot(p[0] as number, p[1] as number, p[2] as number);
  return [(p[0] as number) / l, (p[1] as number) / l, (p[2] as number) / l];
};
const center = (g: PlanetGrid, c: number): V => [
  g.centers[3 * c] as number,
  g.centers[3 * c + 1] as number,
  g.centers[3 * c + 2] as number,
];
const uvPoint = (face: Face, u: number, v: number): V => {
  const p = faceUvToSphere(face, u, v);
  return [p.x, p.y, p.z];
};
function fieldOf(g: PlanetGrid, fn: (p: V, c: number) => number): Float32Array {
  const out = new Float32Array(g.cellCount);
  for (let c = 0; c < g.cellCount; c++) out[c] = fn(center(g, c), c);
  return out;
}
/** Random cell data: smoothness must come from the interpolant, not from the data. */
const noisy = (g: PlanetGrid): Float32Array => fieldOf(g, (_p, c) => hashToUnit(11, c));
const W: V = norm([0.3, -0.7, 0.5]);
const linear3d = (g: PlanetGrid): Float32Array =>
  fieldOf(g, (p) => p[0] * W[0] + p[1] * W[1] + p[2] * W[2]);

const smooth = (g: PlanetGrid, f: Float32Array, s: Float32Array, p: V): number =>
  sampleSmooth(g, f, s, p[0], p[1], p[2]);
const at = (p: V, d: V, t: number): V => norm([p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]);

/**
 * Jump of the directional derivative along `d` at `p` (one-sided differences over `h`), in field
 * units per cell: O(h) for a C1 function, O(1) at a crease.
 */
function slopeJump(fn: (p: V) => number, p: V, d: V, h: number, cell: number): number {
  const f0 = fn(p);
  return Math.abs((fn(at(p, d, h)) - f0) / h - (f0 - fn(at(p, d, -h))) / h) * cell;
}

/** Unit tangent at `p` along the face's u (or v) lattice direction. */
function lattice(face: Face, u: number, v: number, alongU: boolean): V {
  const e = 1e-7;
  const a = alongU ? uvPoint(face, u + e, v) : uvPoint(face, u, v + e);
  const b = alongU ? uvPoint(face, u - e, v) : uvPoint(face, u, v - e);
  return norm([a[0] - b[0], a[1] - b[1], a[2] - b[2]]);
}

describe('fieldSlopes', () => {
  it('is 0 on a field minimum (so all-zero cells sample exactly 0) and exact for lattice-linear data', () => {
    const g = grid(8);
    const f = fieldOf(g, (_p, c) => (hashToUnit(3, c) > 0.6 ? hashToUnit(4, c) : 0));
    const s = fieldSlopes(g, f);
    for (let c = 0; c < g.cellCount; c++) {
      if (f[c] === 0) {
        expect(s[2 * c]).toBe(0);
        expect(s[2 * c + 1]).toBe(0);
      }
    }
    // A field linear in each face's own lattice: interior cells get the exact slopes.
    const lin = fieldOf(g, (_p, c) => 0.25 * g.cellI(c) - 0.5 * g.cellJ(c));
    const ls = fieldSlopes(g, lin);
    for (let c = 0; c < g.cellCount; c++) {
      const i = g.cellI(c);
      const j = g.cellJ(c);
      if (i === 0 || j === 0 || i === g.n - 1 || j === g.n - 1) continue;
      expect(ls[2 * c]).toBeCloseTo(0.25, 6);
      expect(ls[2 * c + 1]).toBeCloseTo(-0.5, 6);
    }
    // Harmonic mean of the one-sided differences: never steeper than twice the smaller one.
    const nz = noisy(g);
    const ns = fieldSlopes(g, nz);
    for (let c = 0; c < g.cellCount; c++) {
      const i = g.cellI(c);
      if (i === 0 || i === g.n - 1 || g.cellJ(c) === 0 || g.cellJ(c) === g.n - 1) continue;
      const dE = Math.abs((nz[c + 1] as number) - (nz[c] as number));
      const dW = Math.abs((nz[c] as number) - (nz[c - 1] as number));
      expect(Math.abs(ns[2 * c] as number)).toBeLessThanOrEqual(2 * Math.min(dE, dW) + 1e-6);
    }
    expect(NEIGHBOUR_DI[0]).toBe(1); // slot 0 is E (the layout fieldSlopes assumes)
  });
});

describe('sampleSmooth (M3-17)', () => {
  it.each([5, 8, 32])(
    'is constant for a constant field and exact at cell centres (n = %i)',
    (n) => {
      const g = grid(n);
      const k = new Float32Array(g.cellCount).fill(2.5);
      const ks = fieldSlopes(g, k);
      const f = noisy(g);
      const fs = fieldSlopes(g, f);
      const rng = createRng(`smooth-const-${n}`);
      for (let s = 0; s < 3000; s++) {
        const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
        expect(Math.abs(smooth(g, k, ks, p) - 2.5)).toBeLessThan(1e-12);
      }
      for (let c = 0; c < g.cellCount; c++) {
        expect(Math.abs(smooth(g, f, fs, center(g, c)) - (f[c] as number))).toBeLessThan(1e-12);
      }
    },
  );

  it('approximates a smooth field about as well as bilinear sampleField', () => {
    for (const n of [16, 32]) {
      const g = grid(n);
      const f = linear3d(g);
      const s = fieldSlopes(g, f);
      const rng = createRng(`smooth-acc-${n}`);
      let errSmooth = 0;
      let errBilinear = 0;
      for (let k = 0; k < 6000; k++) {
        const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
        const exact = p[0] * W[0] + p[1] * W[1] + p[2] * W[2];
        errSmooth = Math.max(errSmooth, Math.abs(smooth(g, f, s, p) - exact));
        errBilinear = Math.max(errBilinear, Math.abs(g.sampleField(f, p[0], p[1], p[2]) - exact));
      }
      // Second order like bilinear (n = 128: 9e-5 vs 5e-5, max in the face-edge strips).
      expect(errSmooth).toBeLessThan(3 * errBilinear);
      expect(errSmooth).toBeLessThan(2 / (n * n));
    }
  });

  it('the stencil form equals sampleSmooth bit for bit inside faces', () => {
    const g = grid(32);
    const f = noisy(g);
    const s = fieldSlopes(g, f);
    const st = new Float64Array(2);
    const rng = createRng('smooth-stencil');
    let inside = 0;
    for (let k = 0; k < 4000; k++) {
      const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
      const base = g.stencilOf(p[0], p[1], p[2], st);
      if (base < 0) continue;
      inside++;
      const v = sampleSmoothStencil(g.n, f, s, base, st[0] as number, st[1] as number);
      expect(Object.is(v, smooth(g, f, s, p))).toBe(true);
    }
    expect(inside).toBeGreaterThan(3000);
  });

  it.each([5, 8, 32])(
    'neighbour faces have no weight inside a face (the interior fast path is exact, n = %i)',
    (n) => {
      // Points on each face's outermost cell-centre rows lie at least 1 - margin cells past the
      // neighbour faces' outermost rows (in their extended charts), where their weight is 0.
      const g = grid(n);
      const st = new Float64Array(2);
      const past = (x: number): number => (x > n - 1 ? x - (n - 1) : x < 0 ? -x : 0);
      let least = Infinity;
      for (const face of FACES) {
        for (let a = 0; a <= 40 * n; a++) {
          const w = -1 + 1 / n + ((2 - 2 / n) * a) / (40 * n);
          for (const [u, v] of [
            [1 - 1 / n, w],
            [-1 + 1 / n, w],
            [w, 1 - 1 / n],
            [w, -1 + 1 / n],
          ] as const) {
            const p = uvPoint(face, u, v);
            for (let k = 0; k < 4; k++) {
              faceLatticeCoords(n, faceAcross(face, k), p[0], p[1], p[2], st);
              least = Math.min(least, Math.max(past(st[0] as number), past(st[1] as number)));
            }
          }
        }
      }
      expect(least).toBeGreaterThan(1 - FACE_BLEND_MARGIN + 0.05);
      void g;
    },
  );

  it.each([8, 32])(
    'is C1: no slope jump across cell-centre lines, face edges or cube corners (n = %i)',
    (n) => {
      const g = grid(n);
      const f = noisy(g);
      const s = fieldSlopes(g, f);
      const fn = (p: V): number => smooth(g, f, s, p);
      const bil = (p: V): number => g.sampleField(f, p[0], p[1], p[2]);
      const cell = Math.PI / 2 / n;
      const h = 1e-5 * cell;
      let centreLines = 0;
      let centreBilinear = 0;
      let edges = 0;
      let corners = 0;
      let seam = 0;
      for (const face of FACES) {
        for (let a = 0; a < 60; a++) {
          const w = -0.97 + (1.94 * (a + 0.31)) / 60;
          // A cell-centre column (u at a centre) crossed along u, and a centre row along v.
          const uc = -1 + (Math.floor(n / 3) + 0.5) * (2 / n);
          const pc = uvPoint(face, uc, w);
          centreLines = Math.max(
            centreLines,
            slopeJump(fn, pc, lattice(face, uc, w, true), h, cell),
          );
          centreBilinear = Math.max(
            centreBilinear,
            slopeJump(bil, pc, lattice(face, uc, w, true), h, cell),
          );
          const pr = uvPoint(face, w, uc);
          centreLines = Math.max(
            centreLines,
            slopeJump(fn, pr, lattice(face, w, uc, false), h, cell),
          );
          // Face edges u = +-1, v = +-1, crossed along the lattice and obliquely.
          for (const [u, v, alongU] of [
            [1, w, true],
            [-1, w, true],
            [w, 1, false],
            [w, -1, false],
          ] as const) {
            const pe = uvPoint(face, u, v);
            const d1 = lattice(
              face,
              u - Math.sign(u) * 1e-6 * (alongU ? 1 : 0),
              v - Math.sign(v) * 1e-6 * (alongU ? 0 : 1),
              alongU,
            );
            const d2 = norm([
              d1[0] + pe[1] * 0.7,
              d1[1] - pe[0] * 0.7 + pe[2] * 0.3,
              d1[2] - pe[1] * 0.3,
            ]);
            edges = Math.max(edges, slopeJump(fn, pe, d1, h, cell), slopeJump(fn, pe, d2, h, cell));
            // Values agree across the edge to rounding.
            seam = Math.max(seam, Math.abs(fn(at(pe, d1, 1e-9)) - fn(at(pe, d1, -1e-9))));
          }
        }
        // Around the cube corners: points on and near the corner, in several directions.
        for (const [cu, cv] of [
          [1, 1],
          [1, -1],
          [-1, 1],
          [-1, -1],
        ] as const) {
          for (let a = 0; a < 12; a++) {
            const r = (a / 12) * (1 / n);
            const pc = uvPoint(face, cu * (1 - r * 0.4), cv * (1 - r));
            const t1 = norm([-pc[1], pc[0], 0.3]);
            const t2 = norm([
              pc[1] * t1[2] - pc[2] * t1[1],
              pc[2] * t1[0] - pc[0] * t1[2],
              pc[0] * t1[1] - pc[1] * t1[0],
            ]);
            for (const ang of [0.2, 1.3, 2.4]) {
              const d = norm(
                [0, 1, 2].map(
                  (i) => Math.cos(ang) * (t1[i] as number) + Math.sin(ang) * (t2[i] as number),
                ),
              );
              corners = Math.max(corners, slopeJump(fn, pc, d, h, cell));
            }
          }
        }
      }
      // The bilinear sampleField creases (O(1) per cell for random data); the smooth one does not.
      expect(centreBilinear).toBeGreaterThan(0.3);
      expect(centreLines).toBeLessThan(1e-4);
      expect(edges).toBeLessThan(2e-3);
      expect(corners).toBeLessThan(2e-3);
      expect(seam).toBeLessThan(1e-6);
    },
  );
});
