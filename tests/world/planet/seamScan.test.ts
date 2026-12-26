/**
 * M3-12 cube-face seam scan: every planet field in the registry, on three seeds, across all 12
 * cube edges, compared with 36 ordinary grid lines of the same faces (see `seamScan.ts`).
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  type PlanetData,
  type PlanetFieldName,
} from '../../../src/world/planet';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import { type SeamEdge, seamEdges, seamRatio } from './seamScan';
import { sharedPlanet } from '../../support/sharedPlanet';

/** Small grid: ~2 s for all three planets; seams show at any resolution. */
const N = 64;
const SEEDS = ['deity', 'atlas', 7] as const;
/** An edge fails when its ratio exceeds this many times the worst control line of that field. */
const CONTROL_FACTOR = 2;
/** ...and this absolute ratio (edges of smooth fields sit near 1). */
const MIN_FAIL_RATIO = 1.6;
/** Categorical prior share of changes: a small feature touching a few lines of an edge (an islet
 * whose shore ring starts at the edge) must not read as a seam, a seam along the edge does. */
const CATEGORICAL_PRIOR = 0.05;

const grid = createPlanetGrid(N);
const edges = seamEdges(grid, 4);
const planets = new Map<string | number, PlanetData>();

/** Fields scanned: all of the registry but `flowTo` (cell indices, not values; its effect on the
 * terrain shows in `discharge` and `river`). */
const FIELDS = PLANET_FIELD_NAMES.filter((name) => name !== 'flowTo');

function isCategorical(name: PlanetFieldName): boolean {
  const info = PLANET_FIELD_INFO[name];
  return info.categorical === true || info.array !== 'f32';
}

/** 1 % of the field's 99th-percentile magnitude (flat and mostly-zero fields read ~1). */
function fieldEps(field: ArrayLike<number>): number {
  const a = Float64Array.from(field, Math.abs).filter(Number.isFinite).sort();
  return 0.01 * (a[Math.floor(a.length * 0.99)] ?? 0) + 1e-9;
}

interface ScanResult {
  worstEdge: { label: string; ratio: number };
  worstControl: { label: string; ratio: number };
}

function scan(
  field: ArrayLike<number>,
  categorical: boolean,
  list: readonly SeamEdge[],
): ScanResult {
  const eps = categorical ? CATEGORICAL_PRIOR : fieldEps(field);
  const worstEdge = { label: '', ratio: 0 };
  const worstControl = { label: '', ratio: 0 };
  for (const e of list) {
    const r = seamRatio(field, e, categorical, eps);
    const w = e.control ? worstControl : worstEdge;
    if (r > w.ratio) {
      w.ratio = r;
      w.label = e.label;
    }
  }
  return { worstEdge, worstControl };
}

function failsAt(r: ScanResult): number {
  return Math.max(MIN_FAIL_RATIO, CONTROL_FACTOR * r.worstControl.ratio);
}

beforeAll(() => {
  for (const seed of SEEDS) planets.set(seed, sharedPlanet(seed, N));
});

describe('cube-face seam scan (M3-12)', () => {
  it('walks all 12 cube edges straight across, plus 36 control lines', () => {
    const cube = edges.filter((e) => !e.control);
    expect(cube).toHaveLength(12);
    expect(edges.filter((e) => e.control)).toHaveLength(36);
    const pairs = new Set(cube.map((e) => e.label.split('/').sort().join('/')));
    expect(pairs.size).toBe(12);
    for (const e of cube) {
      expect(e.lines.length).toBe(N - 4);
      for (const line of e.lines) {
        // The two cells either side of the edge are on different faces, the rest on one each.
        const a = grid.faceOfCell(line.cells[3] as number);
        const b = grid.faceOfCell(line.cells[4] as number);
        expect(a).not.toBe(b);
        for (let k = 0; k < 4; k++) expect(grid.faceOfCell(line.cells[k] as number)).toBe(a);
        for (let k = 4; k < 8; k++) expect(grid.faceOfCell(line.cells[k] as number)).toBe(b);
      }
    }
  });

  for (const seed of SEEDS) {
    it(`no planet field steps at a face edge (seed ${seed})`, () => {
      const data = planets.get(seed) as PlanetData;
      const failures: string[] = [];
      for (const name of FIELDS) {
        const r = scan(data.fields[name], isCategorical(name), edges);
        if (r.worstEdge.ratio > failsAt(r)) {
          failures.push(
            `${name}: ${r.worstEdge.label} ${r.worstEdge.ratio.toFixed(2)} ` +
              `(controls up to ${r.worstControl.ratio.toFixed(2)} at ${r.worstControl.label})`,
          );
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it('catches a seam: a step of 4 typical cell steps on one face', () => {
    const data = planets.get('deity') as PlanetData;
    for (const name of ['temperatureMean', 'precipitationAnnual', 'elevation'] as const) {
      const base = data.fields[name];
      // Typical |step| between neighbouring cells of the field.
      let sum = 0;
      let count = 0;
      for (let c = 0; c < grid.cellCount; c++) {
        const d = grid.neighbours[c * 8] as number;
        if (d < 0) continue;
        sum += Math.abs((base[d] as number) - (base[c] as number));
        count++;
      }
      const step = (4 * sum) / count;
      const seamed = Float32Array.from(base);
      for (let c = 0; c < grid.cellCount; c++) {
        if (grid.faceOfCell(c) === 0) seamed[c] = (seamed[c] as number) + step;
      }
      const clean = scan(base, false, edges);
      expect(clean.worstEdge.ratio, name).toBeLessThanOrEqual(failsAt(clean));
      const r = scan(seamed, false, edges);
      expect(r.worstEdge.ratio, name).toBeGreaterThan(failsAt(r));
      expect(r.worstEdge.label.startsWith('PX') || r.worstEdge.label.includes('/PX'), name).toBe(
        true,
      );
    }
    // A categorical seam: one face's crust flipped on its edge row only.
    const crust = Uint8Array.from(data.fields.crust);
    const n = grid.n;
    for (let j = 0; j < n; j++) {
      const c = grid.cellIndex(0, n - 1, j);
      crust[c] = 1 - (crust[c] as number);
    }
    const r = scan(crust, true, edges);
    expect(r.worstEdge.ratio).toBeGreaterThan(failsAt(r));
  });
});
