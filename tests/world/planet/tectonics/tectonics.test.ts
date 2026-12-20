import { describe, expect, it } from 'vitest';
import { generatePlanet } from '../../../../src/world/planet';
import {
  BoundaryType,
  BucketQueue,
  Crust,
  DEFAULT_TECTONICS_PARAMS,
  Landform,
  NOISE_DETAIL,
  classifyMotion,
  computeTectonics,
  growRegions,
  neighbourAngles,
  noiseDetail,
  pairMotion,
  type TectonicsResult,
} from '../../../../src/world/planet/tectonics';
import { NO_NEIGHBOUR, type PlanetGrid, createPlanetGrid } from '../../../../src/world/planetGrid';

const N = 48;
const grid = createPlanetGrid(N);
const cache = new Map<string, TectonicsResult>();
function tect(seed: string): TectonicsResult {
  let r = cache.get(seed);
  if (!r) {
    r = computeTectonics(grid, seed);
    cache.set(seed, r);
  }
  return r;
}
const SEEDS = ['deity', 'atlas', 'pangaea', '7'];

function components(g: PlanetGrid, label: Uint8Array, value: number): number {
  const seen = new Uint8Array(g.cellCount);
  let count = 0;
  for (let s = 0; s < g.cellCount; s++) {
    if (seen[s] || label[s] !== value) continue;
    count++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const c = stack.pop() as number;
      for (let k = 0; k < 8; k++) {
        const d = g.neighbours[8 * c + k] as number;
        if (d === NO_NEIGHBOUR || seen[d] || label[d] !== value) continue;
        seen[d] = 1;
        stack.push(d);
      }
    }
  }
  return count;
}

describe('plate partition', () => {
  it('gives every cell exactly one valid plate, with 10-16 plates of both kinds', () => {
    for (const seed of SEEDS) {
      const { plates, plateId } = tect(seed);
      expect(plates.length).toBeGreaterThanOrEqual(DEFAULT_TECTONICS_PARAMS.minPlates);
      expect(plates.length).toBeLessThanOrEqual(DEFAULT_TECTONICS_PARAMS.maxPlates);
      expect(plateId.length).toBe(grid.cellCount);
      const sizes = new Array<number>(plates.length).fill(0);
      for (const p of plateId) {
        expect(p).toBeLessThan(plates.length);
        sizes[p] = (sizes[p] as number) + 1;
      }
      for (const s of sizes) expect(s).toBeGreaterThan(0);
      expect(plates.some((p) => p.continental)).toBe(true);
      expect(plates.some((p) => !p.continental)).toBe(true);
      for (const p of plates) {
        expect(Math.hypot(p.pole[0], p.pole[1], p.pole[2])).toBeCloseTo(1, 6);
        expect(p.rate).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every plate contiguous', () => {
    for (const seed of SEEDS) {
      const { plates, plateId } = tect(seed);
      for (let p = 0; p < plates.length; p++) expect(components(grid, plateId, p)).toBe(1);
    }
  });
});

describe('boundaries', () => {
  it('marks exactly the cells with a neighbour on another plate, on both sides', () => {
    const { plateId, boundary, boundarySpeed, landform } = tect('deity');
    for (let c = 0; c < grid.cellCount; c++) {
      let cross = false;
      for (let k = 0; k < 8; k++) {
        const d = grid.neighbours[8 * c + k] as number;
        if (d !== NO_NEIGHBOUR && plateId[d] !== plateId[c]) {
          cross = true;
          expect(boundary[d]).not.toBe(BoundaryType.None);
        }
      }
      expect(boundary[c] !== BoundaryType.None).toBe(cross);
      if (!cross) {
        expect(boundarySpeed[c]).toBe(0);
        expect(landform[c]).toBe(Landform.None);
      }
    }
  });

  it('computes pair motion symmetrically and mostly agrees on the type across a boundary', () => {
    const { plates, plateId, boundary } = tect('atlas');
    const a = { closing: 0, shear: 0 };
    const b = { closing: 0, shear: 0 };
    let pairs = 0;
    let agree = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      for (let k = 0; k < 8; k++) {
        const d = grid.neighbours[8 * c + k] as number;
        if (d === NO_NEIGHBOUR || plateId[d] === plateId[c]) continue;
        pairMotion(grid, plates, plateId, c, d, a);
        pairMotion(grid, plates, plateId, d, c, b);
        expect(a.closing).toBe(b.closing);
        expect(a.shear).toBe(b.shear);
        pairs++;
        if (boundary[c] === boundary[d]) agree++;
      }
    }
    expect(pairs).toBeGreaterThan(0);
    expect(agree / pairs).toBeGreaterThan(0.85);
  });

  it('classifies motion by closing speed against the obliquity threshold', () => {
    expect(classifyMotion(3, 4, 0.35)).toBe(BoundaryType.Convergent);
    expect(classifyMotion(-3, 4, 0.35)).toBe(BoundaryType.Divergent);
    expect(classifyMotion(0.5, 4, 0.35)).toBe(BoundaryType.Transform);
    expect(classifyMotion(-0.5, 4, 0.35)).toBe(BoundaryType.Transform);
    expect(classifyMotion(0, 0, 0.35)).toBe(BoundaryType.Transform);
  });

  it('produces every boundary type and several landforms', () => {
    const { boundary, landform } = tect('deity');
    for (const t of [BoundaryType.Convergent, BoundaryType.Divergent, BoundaryType.Transform]) {
      expect(boundary.includes(t)).toBe(true);
    }
    const kinds = new Set(landform);
    kinds.delete(Landform.None);
    expect(kinds.size).toBeGreaterThanOrEqual(4);
  });
});

describe('elevation', () => {
  it('raises collision zones above continental plate interiors on average', () => {
    for (const seed of SEEDS) {
      const { elevation, landform, boundary, crust } = tect(seed);
      let up = 0;
      let nUp = 0;
      let inner = 0;
      let nInner = 0;
      for (let c = 0; c < grid.cellCount; c++) {
        // Coastal-range cells sit on the coast (their range peaks inland), so only collision
        // boundaries are compared directly.
        if (landform[c] === Landform.Collision) {
          up += elevation[c] as number;
          nUp++;
        } else if (boundary[c] === BoundaryType.None && crust[c] === Crust.Continental) {
          inner += elevation[c] as number;
          nInner++;
        }
      }
      if (nUp === 0) continue;
      expect(up / nUp).toBeGreaterThan(inner / nInner + 0.2);
    }
  });

  it('puts continental crust above oceanic crust on average and keeps uplift non-negative', () => {
    const { elevation, crust, uplift } = tect('pangaea');
    let land = 0;
    let nl = 0;
    let sea = 0;
    let ns = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      expect(uplift[c]).toBeGreaterThanOrEqual(0);
      expect(elevation[c]).toBeGreaterThanOrEqual(-1);
      if (crust[c] === Crust.Continental) {
        land += elevation[c] as number;
        nl++;
      } else {
        sea += elevation[c] as number;
        ns++;
      }
    }
    expect(land / nl).toBeGreaterThan(0);
    expect(sea / ns).toBeLessThan(-0.2);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = computeTectonics(grid, 'deity');
    const b = tect('deity');
    expect(a.plateId).toEqual(b.plateId);
    expect(a.elevation).toEqual(b.elevation);
    expect(a.boundary).toEqual(b.boundary);
    expect(tect('atlas').plateId).not.toEqual(b.plateId);
  });
});

describe('planet ocean/land fraction (documented range 30-50% land)', () => {
  it('stays in range across seeds', () => {
    for (const seed of ['deity', 'atlas', 42, 'pangaea', 'thalassa']) {
      const data = generatePlanet(seed, { gridN: 48 });
      const e = data.fields.elevation;
      let land = 0;
      for (const v of e) if (v > 0) land++;
      const frac = land / data.cellCount;
      expect(frac).toBeGreaterThan(0.3);
      expect(frac).toBeLessThan(0.5);
    }
  });
});

describe('graph helpers', () => {
  it('growRegions matches a brute-force shortest-path reference', () => {
    const g = createPlanetGrid(6);
    const na = neighbourAngles(g);
    const src = new Int32Array(g.cellCount).fill(-1);
    src[0] = 0;
    src[100] = 1;
    src[171] = 2;
    const cost = new Float32Array(g.cellCount);
    for (let c = 0; c < g.cellCount; c++) cost[c] = 1 + ((c * 7919) % 13) / 13;
    const dist = new Float64Array(g.cellCount);
    const label = new Int32Array(g.cellCount);
    growRegions(g, na, src, new BucketQueue(16), dist, label, { cellCost: cost });
    // Bellman-Ford reference.
    const ref = new Float64Array(g.cellCount).fill(Infinity);
    for (let c = 0; c < g.cellCount; c++) if ((src[c] as number) >= 0) ref[c] = 0;
    for (let changed = true; changed;) {
      changed = false;
      for (let c = 0; c < g.cellCount; c++) {
        for (let k = 0; k < 8; k++) {
          const d = g.neighbours[8 * c + k] as number;
          if (d === NO_NEIGHBOUR) continue;
          const w = (na.angles[8 * c + k] as number) * (cost[d] as number);
          if ((ref[c] as number) + w < (ref[d] as number) - 1e-12) {
            ref[d] = (ref[c] as number) + w;
            changed = true;
          }
        }
      }
    }
    for (let c = 0; c < g.cellCount; c++) {
      expect(dist[c]).toBeCloseTo(ref[c] as number, 9);
      expect(label[c]).toBeGreaterThanOrEqual(0);
    }
  });

  it('noise detail is continuous where uplift starts', () => {
    expect(noiseDetail(0.2, 0.7, 0.1, 0)).toBeCloseTo(noiseDetail(0.2, 0.7, 0.1, 1e-6), 5);
    expect(noiseDetail(0.2, 0.7, 0.1, 0)).toBeCloseTo(
      NOISE_DETAIL.continent * 0.2 + NOISE_DETAIL.detail * 0.1,
      9,
    );
  });
});
