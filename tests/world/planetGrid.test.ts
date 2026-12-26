import { describe, expect, it } from 'vitest';
import { FACES, faceOf, faceUvToSphere, type Face } from '../../src/shared/cubeSphere';
import { hashToUnit } from '../../src/shared/rng';
import { createRng } from '../../src/shared/rng';
import {
  DEFAULT_PLANET_GRID_N,
  NEIGHBOUR_DI,
  NEIGHBOUR_DJ,
  NO_NEIGHBOUR,
  PlanetGrid,
  createPlanetGrid,
} from '../../src/world/planetGrid';
import { fastExpect } from '../support/fastExpect';

const grids = new Map<number, PlanetGrid>();
function grid(n: number): PlanetGrid {
  let g = grids.get(n);
  if (!g) {
    g = createPlanetGrid(n);
    grids.set(n, g);
  }
  return g;
}

const SMALL = [2, 3, 5, 8];
const ALL = [...SMALL, 128];

type V = [number, number, number];

function center(g: PlanetGrid, c: number): V {
  return [
    g.centers[3 * c] as number,
    g.centers[3 * c + 1] as number,
    g.centers[3 * c + 2] as number,
  ];
}

function angle(a: V, b: V): number {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.hypot(cx, cy, cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

function norm(p: V): V {
  const l = Math.hypot(p[0], p[1], p[2]);
  return [p[0] / l, p[1] / l, p[2] / l];
}

function sample(g: PlanetGrid, f: Float32Array, p: V): number {
  return g.sampleField(f, p[0], p[1], p[2]);
}

/** Field from a per-center function. */
function fieldOf(g: PlanetGrid, fn: (p: V, cell: number) => number): Float32Array {
  const out = new Float32Array(g.cellCount);
  for (let c = 0; c < g.cellCount; c++) out[c] = fn(center(g, c), c);
  return out;
}

/** Pseudo-random (non-smooth) field: continuity must hold for any data, not just smooth data. */
const noisyField = (g: PlanetGrid): Float32Array => fieldOf(g, (_p, c) => hashToUnit(7, c));
const W: V = norm([0.3, -0.7, 0.5]);
const smoothField = (g: PlanetGrid): Float32Array =>
  fieldOf(g, (p) => p[0] * W[0] + p[1] * W[1] + p[2] * W[2]);

/** Points on every face edge, with the tangent pointing across the edge (away from `face`). */
function edgeSamples(perEdge: number): { p: V; across: V; face: Face }[] {
  const out: { p: V; across: V; face: Face }[] = [];
  const delta = 1e-6;
  for (const face of FACES) {
    for (let e = 0; e < 4; e++) {
      for (let s = 0; s <= perEdge; s++) {
        // Along-edge coordinate, including points very close to the corners.
        const a = s === 0 ? -0.9999 : s === perEdge ? 0.9999 : -1 + (2 * s) / perEdge;
        const uv: [number, number] =
          e === 0 ? [1, a] : e === 1 ? [-1, a] : e === 2 ? [a, 1] : [a, -1];
        const inside: [number, number] =
          e === 0
            ? [1 - delta, a]
            : e === 1
              ? [-1 + delta, a]
              : e === 2
                ? [a, 1 - delta]
                : [a, -1 + delta];
        const pe = faceUvToSphere(face, uv[0], uv[1]);
        const pi = faceUvToSphere(face, inside[0], inside[1]);
        const across = norm([pe.x - pi.x, pe.y - pi.y, pe.z - pi.z]);
        out.push({ p: [pe.x, pe.y, pe.z], across, face });
      }
    }
  }
  return out;
}

describe('createPlanetGrid', () => {
  it('has 6 * n * n cells and defaults to n = 128 (98,304 cells)', () => {
    expect(DEFAULT_PLANET_GRID_N).toBe(128);
    const g = grid(128);
    expect(g.n).toBe(128);
    expect(g.cellCount).toBe(98_304);
    expect(g.centers.length).toBe(3 * 98_304);
    expect(g.areas.length).toBe(98_304);
    expect(g.neighbours.length).toBe(8 * 98_304);
    expect(grid(3).cellCount).toBe(54);
    const bytes = g.centers.byteLength + g.areas.byteLength + g.neighbours.byteLength;
    console.info(
      `PlanetGrid n=128 typed-array memory: ${bytes} bytes (${(bytes / 2 ** 20).toFixed(2)} MiB)`,
    );
    expect(bytes).toBeLessThan(8 * 2 ** 20);
  });

  it('rejects invalid n', () => {
    expect(() => createPlanetGrid(1)).toThrow(RangeError);
    expect(() => createPlanetGrid(2.5)).toThrow(RangeError);
  });

  it('indexes cells as face * n*n + j * n + i', () => {
    const g = grid(5);
    for (const face of FACES) {
      for (let j = 0; j < 5; j++) {
        for (let i = 0; i < 5; i++) {
          const c = g.cellIndex(face, i, j);
          expect(c).toBe(face * 25 + j * 5 + i);
          expect(g.faceOfCell(c)).toBe(face);
          expect(g.cellI(c)).toBe(i);
          expect(g.cellJ(c)).toBe(j);
          const p = faceUvToSphere(face, -1 + (i + 0.5) * 0.4, -1 + (j + 0.5) * 0.4);
          const q = center(g, c);
          expect(angle([p.x, p.y, p.z], q)).toBeLessThan(1e-12);
        }
      }
    }
  });

  it('cell centers are unit directions', () => {
    const g = grid(128);
    let worst = 0;
    for (let c = 0; c < g.cellCount; c++)
      worst = Math.max(worst, Math.abs(Math.hypot(...center(g, c)) - 1));
    expect(worst).toBeLessThan(1e-12);
  });
});

describe('areas', () => {
  it.each(ALL)('sum to 4*pi (n = %i)', (n) => {
    const g = grid(n);
    let sum = 0;
    for (let c = 0; c < g.cellCount; c++) sum += g.areas[c] as number;
    expect(Math.abs(sum - 4 * Math.PI)).toBeLessThan(1e-9);
  });

  it('are positive and fairly uniform (spherified cube)', () => {
    const g = grid(16);
    let min = Infinity;
    let max = 0;
    for (let c = 0; c < g.cellCount; c++) {
      min = Math.min(min, g.areas[c] as number);
      max = Math.max(max, g.areas[c] as number);
    }
    expect(min).toBeGreaterThan(0);
    expect(max / min).toBeLessThan(1.25);
  });

  it('match a much finer measurement of the same cells', () => {
    // Merge an n = 32 grid's cells into n = 4 cells (8 x 8 each) and compare.
    const coarse = grid(4);
    const fine = createPlanetGrid(32);
    for (let c = 0; c < coarse.cellCount; c++) {
      const face = coarse.faceOfCell(c);
      let sum = 0;
      for (let b = 0; b < 8; b++)
        for (let a = 0; a < 8; a++)
          sum += fine.areas[
            fine.cellIndex(face, coarse.cellI(c) * 8 + a, coarse.cellJ(c) * 8 + b)
          ] as number;
      expect(Math.abs((coarse.areas[c] as number) - sum) / sum).toBeLessThan(1e-4);
    }
  });
});

describe('neighbours', () => {
  it.each(ALL)('are symmetric, distinct, never self, and close by (n = %i)', (n) => {
    const g = grid(n);
    const nb = g.neighbours;
    // Largest center spacing: ~1.2 x the mean cell angle (pi/2 / n) along an axis, sqrt(2) diagonally.
    const maxAngle = (2 * Math.PI) / 2 / n;
    for (let c = 0; c < g.cellCount; c++) {
      const seen = new Set<number>();
      for (let k = 0; k < 8; k++) {
        const m = nb[c * 8 + k] as number;
        if (m === NO_NEIGHBOUR) continue;
        if (m < 0 || m >= g.cellCount || m === c || seen.has(m))
          throw new Error(`bad neighbour ${m} of ${c} (n=${n})`);
        seen.add(m);
        let back = false;
        for (let q = 0; q < 8; q++) if (nb[m * 8 + q] === c) back = true;
        if (!back) throw new Error(`neighbour ${c} -> ${m} is not symmetric (n=${n})`);
        const ang = angle(center(g, c), center(g, m));
        if (ang > maxAngle) throw new Error(`neighbour ${c} -> ${m} too far: ${ang} rad (n=${n})`);
      }
    }
  });

  it.each(ALL)('only the 24 cube-corner cells have 7 neighbours (n = %i)', (n) => {
    const g = grid(n);
    const counts = new Map<number, number>();
    for (let c = 0; c < g.cellCount; c++) {
      let count = 0;
      for (let k = 0; k < 8; k++) if (g.neighbours[c * 8 + k] !== NO_NEIGHBOUR) count++;
      counts.set(count, (counts.get(count) ?? 0) + 1);
      const i = g.cellI(c);
      const j = g.cellJ(c);
      const corner = (i === 0 || i === n - 1) && (j === 0 || j === n - 1);
      fastExpect(count).toBe(corner ? 7 : 8);
      if (corner) {
        // The missing slot is the diagonal pointing into the cube corner.
        for (let k = 0; k < 8; k++) {
          const ti = i + (NEIGHBOUR_DI[k] as number);
          const tj = j + (NEIGHBOUR_DJ[k] as number);
          const outside = (ti < 0 || ti >= n) && (tj < 0 || tj >= n);
          expect(g.neighbours[c * 8 + k] === NO_NEIGHBOUR).toBe(outside);
        }
      }
    }
    expect(counts.get(7)).toBe(24);
    expect(counts.get(8) ?? 0).toBe(g.cellCount - 24);
  });

  it('the three corner cells at each cube corner are mutual neighbours', () => {
    const g = grid(8);
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) {
          const d = 1e-3;
          const cells = [
            g.cellOf(sx, sy * (1 - d), sz * (1 - d)),
            g.cellOf(sx * (1 - d), sy, sz * (1 - d)),
            g.cellOf(sx * (1 - d), sy * (1 - d), sz),
          ];
          expect(new Set(cells.map((c) => g.faceOfCell(c))).size).toBe(3);
          for (const a of cells)
            for (const b of cells) {
              if (a === b) continue;
              expect(Array.from(g.neighbours.subarray(a * 8, a * 8 + 8))).toContain(b);
            }
        }
  });

  it('within a face, slot k is the cell at (i + DI[k], j + DJ[k])', () => {
    const g = grid(5);
    const c = g.cellIndex(3, 2, 2);
    for (let k = 0; k < 8; k++)
      expect(g.neighbours[c * 8 + k]).toBe(
        g.cellIndex(3, 2 + (NEIGHBOUR_DI[k] as number), 2 + (NEIGHBOUR_DJ[k] as number)),
      );
  });

  it('across an edge, the straight neighbour lies on another face and shares the edge', () => {
    const g = grid(8);
    for (let c = 0; c < g.cellCount; c++) {
      const i = g.cellI(c);
      if (i !== 7) continue;
      const m = g.neighbours[c * 8 + 0] as number; // E, across the u = +1 edge
      expect(g.faceOfCell(m)).not.toBe(g.faceOfCell(c));
      // The edge midpoint of c on that side, pushed slightly across, falls in m.
      const p = faceUvToSphere(g.faceOfCell(c), 1, -1 + (g.cellJ(c) + 0.5) * 0.25);
      const q = faceUvToSphere(g.faceOfCell(c), 1 - 1e-4, -1 + (g.cellJ(c) + 0.5) * 0.25);
      const out = norm([2 * p.x - q.x, 2 * p.y - q.y, 2 * p.z - q.z]);
      expect(g.cellOf(...out)).toBe(m);
    }
  });
});

describe('cellOf', () => {
  it.each(ALL)('maps every cell center back to its cell (n = %i)', (n) => {
    const g = grid(n);
    for (let c = 0; c < g.cellCount; c++) {
      const [x, y, z] = center(g, c);
      if (g.cellOf(x, y, z) !== c) throw new Error(`cellOf(center(${c})) !== ${c} (n=${n})`);
    }
  });

  it('accepts non-unit directions and covers the face corners', () => {
    const g = grid(8);
    const [x, y, z] = center(g, 77);
    expect(g.cellOf(5 * x, 5 * y, 5 * z)).toBe(77);
    expect(g.faceOfCell(g.cellOf(1, 1, 1))).toBe(faceOf({ x: 1, y: 1, z: 1 }));
    expect(g.cellOf(0, 1, 0)).toBeGreaterThanOrEqual(0);
  });
});

describe('stencilOf / sampleStencil (M3-14)', () => {
  it.each([5, 8, 128])(
    'equal sampleField bit for bit inside faces, -1 near edges (n = %i)',
    (n) => {
      const g = grid(n);
      const fields = [noisyField(g), smoothField(g)];
      const st = new Float64Array(2);
      const rng = createRng(`stencil-${n}`);
      const pts: V[] = [];
      for (let s = 0; s < 4000; s++) {
        pts.push(norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]));
      }
      for (const e of edgeSamples(10)) pts.push(e.p);
      for (let c = 0; c < g.cellCount; c += 7) pts.push(center(g, c));
      let inside = 0;
      let edge = 0;
      for (const p of pts) {
        const base = g.stencilOf(p[0], p[1], p[2], st);
        if (base < 0) {
          edge++;
          continue;
        }
        inside++;
        // The stencil's cells are on the point's face, around the cell containing it.
        fastExpect(g.faceOfCell(base)).toBe(g.faceOfCell(g.cellOf(p[0], p[1], p[2])));
        for (const f of fields) {
          fastExpect(
            Object.is(g.sampleStencil(f, base, st[0] as number, st[1] as number), sample(g, f, p)),
          ).toBe(true);
        }
      }
      expect(inside).toBeGreaterThan(pts.length / 4);
      expect(edge).toBeGreaterThan(0);
    },
  );
});

describe('sampleField', () => {
  it('returns the constant for a constant field', () => {
    for (const n of [2, 5, 128]) {
      const g = grid(n);
      const f = new Float32Array(g.cellCount).fill(3.25);
      const rng = createRng(11);
      for (let s = 0; s < 2000; s++) {
        const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
        expect(sample(g, f, p)).toBeCloseTo(3.25, 12);
      }
      for (const e of edgeSamples(8)) expect(sample(g, f, e.p)).toBeCloseTo(3.25, 12);
      expect(sample(g, f, norm([1, 1, 1]))).toBeCloseTo(3.25, 12);
    }
  });

  it('reproduces the cell value at each cell center', () => {
    const g = grid(8);
    const f = noisyField(g);
    for (let c = 0; c < g.cellCount; c++)
      expect(sample(g, f, center(g, c))).toBeCloseTo(f[c] as number, 5);
  });

  it.each([5, 8, 128])('is continuous across every face edge (n = %i)', (n) => {
    const g = grid(n);
    for (const field of [noisyField(g), smoothField(g)]) {
      for (const { p, across, face } of edgeSamples(40)) {
        for (const eps of [1e-3, 1e-5, 1e-7, 1e-9]) {
          const a = norm([p[0] - eps * across[0], p[1] - eps * across[1], p[2] - eps * across[2]]);
          const b = norm([p[0] + eps * across[0], p[1] + eps * across[1], p[2] + eps * across[2]]);
          fastExpect(faceOf({ x: a[0], y: a[1], z: a[2] })).toBe(face);
          expect(faceOf({ x: b[0], y: b[1], z: b[2] })).not.toBe(face);
          const diff = Math.abs(sample(g, field, a) - sample(g, field, b));
          // Lipschitz in angle (no jump): the difference -> 0 with the separation 2 * eps.
          if (diff > 3 * n * eps + 1e-12)
            throw new Error(`jump ${diff} at eps ${eps}, face ${face}`);
        }
      }
    }
  });

  it.each([2, 5, 128])('is continuous around every cube corner (n = %i)', (n) => {
    const g = grid(n);
    const field = noisyField(g);
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) {
          const c = norm([sx, sy, sz]);
          const t1 = norm([sy, -sx, 0]);
          const t2: V = [
            c[1] * t1[2] - c[2] * t1[1],
            c[2] * t1[0] - c[0] * t1[2],
            c[0] * t1[1] - c[1] * t1[0],
          ];
          const atCorner = sample(g, field, c);
          for (const eps of [1e-3, 1e-5, 1e-7, 1e-9]) {
            let worst = 0;
            for (let k = 0; k < 64; k++) {
              const th = (2 * Math.PI * k) / 64;
              const p = norm([
                c[0] + eps * (Math.cos(th) * t1[0] + Math.sin(th) * t2[0]),
                c[1] + eps * (Math.cos(th) * t1[1] + Math.sin(th) * t2[1]),
                c[2] + eps * (Math.cos(th) * t1[2] + Math.sin(th) * t2[2]),
              ]);
              worst = Math.max(worst, Math.abs(sample(g, field, p) - atCorner));
            }
            expect(worst).toBeLessThanOrEqual(3 * n * eps + 1e-12);
          }
        }
  });

  it('approximates a smooth field with error shrinking as n grows', () => {
    const errors: number[] = [];
    for (const n of [8, 16, 32, 64]) {
      const g = n === 8 ? grid(8) : createPlanetGrid(n);
      const f = fieldOf(g, (p) => p[0]);
      const rng = createRng(5);
      let worst = 0;
      for (let s = 0; s < 4000; s++) {
        const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
        worst = Math.max(worst, Math.abs(sample(g, f, p) - p[0]));
      }
      // Include points along the edges and at corners, where ghost cells are used.
      for (const e of edgeSamples(16))
        worst = Math.max(worst, Math.abs(sample(g, f, e.p) - e.p[0]));
      errors.push(worst);
    }
    for (let k = 1; k < errors.length; k++)
      expect(errors[k]).toBeLessThan((errors[k - 1] as number) * 0.35);
    expect(errors[errors.length - 1]).toBeLessThan(5e-4);
  });

  it('is fast enough for per-vertex use (n = 128)', () => {
    const g = grid(128);
    const f = smoothField(g);
    const count = 200_000;
    const pts = new Float64Array(3 * count);
    const rng = createRng(3);
    for (let s = 0; s < count; s++) {
      const p = norm([rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1]);
      pts[3 * s] = p[0];
      pts[3 * s + 1] = p[1];
      pts[3 * s + 2] = p[2];
    }
    let acc = 0;
    for (let s = 0; s < count; s++)
      acc += g.sampleField(
        f,
        pts[3 * s] as number,
        pts[3 * s + 1] as number,
        pts[3 * s + 2] as number,
      );
    const t0 = performance.now();
    for (let s = 0; s < count; s++)
      acc += g.sampleField(
        f,
        pts[3 * s] as number,
        pts[3 * s + 1] as number,
        pts[3 * s + 2] as number,
      );
    const ns = ((performance.now() - t0) * 1e6) / count;
    console.info(`PlanetGrid.sampleField: ${ns.toFixed(0)} ns/sample (n=128)`);
    expect(Number.isFinite(acc)).toBe(true);
    expect(ns).toBeLessThan(5000); // generous CI limit; target well under 1 us
  });
});

describe('PlanetGrid buffers', () => {
  it('round-trips through toBuffers/fromBuffers without recomputation', () => {
    const g = grid(8);
    const r = PlanetGrid.fromBuffers(g.toBuffers());
    expect(r.centers).toBe(g.centers);
    expect(r.neighbours).toBe(g.neighbours);
    const f = new Float32Array(g.cellCount).map((_, i) => Math.sin(i));
    for (const [x, y, z] of [
      [0.3, 0.9, -0.2],
      [1, 1e-3, 1],
      [-0.577, 0.577, 0.577],
    ] as const) {
      const l = Math.hypot(x, y, z);
      expect(r.sampleField(f, x / l, y / l, z / l)).toBe(g.sampleField(f, x / l, y / l, z / l));
    }
  });
  it('rejects buffers of the wrong size', () => {
    expect(() => new PlanetGrid(5, grid(8).toBuffers())).toThrow(RangeError);
  });
});
