import { describe, expect, it } from 'vitest';
import {
  BoundaryType,
  Crust,
  DEFAULT_TECTONICS_PARAMS,
  Landform,
  NOISE_DETAIL,
  classifyMotion,
  computeTectonics,
  DistanceScratch,
  latticeField,
  nearestSourceDistance,
  noiseDetail,
  pairMotion,
  type TectonicsResult,
} from '../../../../src/world/planet/tectonics';
import { NO_NEIGHBOUR, type PlanetGrid, createPlanetGrid } from '../../../../src/world/planetGrid';
import { sharedPlanet } from '../../../support/sharedPlanet';
import { fastExpect } from '../../../support/fastExpect';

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
        fastExpect(p).toBeLessThan(plates.length);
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

describe('plate outlines (M3-01a)', () => {
  /**
   * Share of plate-boundary length in straight runs of >= 6 cells along a grid row, column or
   * diagonal (within a face): shortest-path growth on the 8-neighbour grid made polygonal outlines
   * (M3-01: 0.17-0.18 at n = 64 for these seeds); the warped partition is irregular (~0.10-0.12).
   */
  function straightShare(g: PlanetGrid, plateId: Uint8Array): number {
    let total = 0;
    let long = 0;
    const onEdge = (x: number, perp: number): boolean => {
      const d = g.neighbours[8 * x + perp] as number;
      return d !== NO_NEIGHBOUR && plateId[d] !== plateId[x];
    };
    for (let k = 0; k < 4; k++) {
      const perp = (k + 2) % 8;
      for (let c = 0; c < g.cellCount; c++) {
        if (!onEdge(c, perp)) continue;
        const prev = g.neighbours[8 * c + ((k + 4) % 8)] as number;
        if (prev !== NO_NEIGHBOUR && onEdge(prev, perp) && g.faceOfCell(prev) === g.faceOfCell(c)) {
          continue;
        }
        let len = 1;
        for (let x = c; ;) {
          const nx = g.neighbours[8 * x + k] as number;
          if (nx === NO_NEIGHBOUR || !onEdge(nx, perp) || g.faceOfCell(nx) !== g.faceOfCell(x)) {
            break;
          }
          x = nx;
          len++;
        }
        total += len;
        if (len >= 6) long += len;
      }
    }
    return long / total;
  }

  it('are irregular: little of the boundary runs straight along the grid', () => {
    const g = createPlanetGrid(64);
    let sum = 0;
    for (const seed of SEEDS) {
      const share = straightShare(g, computeTectonics(g, seed).plateId);
      expect(share).toBeLessThan(0.15);
      sum += share;
    }
    expect(sum / SEEDS.length).toBeLessThan(0.13);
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
      fastExpect(boundary[c] !== BoundaryType.None).toBe(cross);
      if (!cross) {
        fastExpect(boundarySpeed[c]).toBe(0);
        fastExpect(landform[c]).toBe(Landform.None);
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
      fastExpect(uplift[c]).toBeGreaterThanOrEqual(0);
      fastExpect(elevation[c]).toBeGreaterThanOrEqual(-1);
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
  it.each(['deity', 'atlas', 42, 'pangaea', 'thalassa'])('stays in range: seed %s', (seed) => {
    const data = sharedPlanet(seed, 48);
    const e = data.fields.elevation;
    let land = 0;
    for (const v of e) if (v > 0) land++;
    const frac = land / data.cellCount;
    expect(frac).toBeGreaterThan(0.3);
    expect(frac).toBeLessThan(0.5);
  });
});

describe('graph helpers', () => {
  it('nearestSourceDistance matches the brute-force nearest source', () => {
    const g = createPlanetGrid(24);
    const isSource = new Uint8Array(g.cellCount);
    for (let c = 0; c < g.cellCount; c += 97) isSource[c] = 1;
    const dist = new Float32Array(g.cellCount);
    const src = new Int32Array(g.cellCount);
    nearestSourceDistance(g, isSource, new DistanceScratch(g), dist, src);
    const cellAngle = Math.PI / 2 / 24;
    let exact = 0;
    for (let c = 0; c < g.cellCount; c++) {
      const x = g.centers[3 * c] as number;
      const y = g.centers[3 * c + 1] as number;
      const z = g.centers[3 * c + 2] as number;
      let best = Infinity;
      for (let s = 0; s < g.cellCount; s++) {
        if (!isSource[s]) continue;
        const dot =
          x * (g.centers[3 * s] as number) +
          y * (g.centers[3 * s + 1] as number) +
          z * (g.centers[3 * s + 2] as number);
        best = Math.min(best, Math.acos(Math.max(-1, Math.min(1, dot))));
      }
      const s = src[c] as number;
      expect(isSource[s]).toBe(1);
      // The reported source is at the reported distance, close to the true nearest one.
      const ds = Math.acos(
        Math.min(
          1,
          x * (g.centers[3 * s] as number) +
            y * (g.centers[3 * s + 1] as number) +
            z * (g.centers[3 * s + 2] as number),
        ),
      );
      expect(dist[c]).toBeCloseTo(ds, 4);
      expect((dist[c] as number) - best).toBeLessThan(0.25 * cellAngle);
      if ((dist[c] as number) - best < 1e-6) exact++;
    }
    expect(exact / g.cellCount).toBeGreaterThan(0.97);
  });

  it('nearestSourceDistance stays inside a region and respects the cut-off', () => {
    const g = createPlanetGrid(16);
    const region = new Uint8Array(g.cellCount);
    for (let c = 0; c < g.cellCount; c++) region[c] = (g.centers[3 * c] as number) > 0 ? 1 : 0;
    const isSource = new Uint8Array(g.cellCount);
    isSource[g.cellOf(1, 0, 0)] = 1;
    const dist = new Float32Array(g.cellCount);
    const src = new Int32Array(g.cellCount);
    nearestSourceDistance(g, isSource, new DistanceScratch(g), dist, src, {
      region,
      maxDistance: 1,
    });
    for (let c = 0; c < g.cellCount; c++) {
      if (region[c] === 0) {
        expect(dist[c]).toBe(Infinity);
        expect(src[c]).toBe(-1);
      } else if ((g.centers[3 * c] as number) > Math.cos(0.9)) {
        // Within 0.9 rad of the source (the region is convex there): reached, under the cut-off.
        expect(dist[c]).toBeLessThanOrEqual(1 + 1e-6);
        expect(src[c]).toBe(g.cellOf(1, 0, 0));
      } else if (dist[c] !== Infinity) {
        expect(dist[c]).toBeLessThanOrEqual(1 + 1e-6);
      }
    }
    expect(Array.from(dist).some((d) => d > 0.8 && d < Infinity)).toBe(true);
  });

  it('latticeField interpolates smooth functions accurately and continuously across faces', () => {
    const g = createPlanetGrid(32);
    const out = new Float32Array(g.cellCount);
    latticeField(g, 8, 1, (x, y, z, o) => (o[0] = Math.sin(3 * x + 2 * y) + z), out);
    let maxJump = 0;
    for (let c = 0; c < g.cellCount; c++) {
      const x = g.centers[3 * c] as number;
      const y = g.centers[3 * c + 1] as number;
      const z = g.centers[3 * c + 2] as number;
      expect(Math.abs((out[c] as number) - (Math.sin(3 * x + 2 * y) + z))).toBeLessThan(0.08);
      for (let k = 0; k < 8; k++) {
        const d = g.neighbours[8 * c + k] as number;
        if (d !== NO_NEIGHBOUR)
          maxJump = Math.max(maxJump, Math.abs((out[c] as number) - (out[d] as number)));
      }
    }
    // Neighbours (also across face edges) differ by about one cell's worth of slope only.
    expect(maxJump).toBeLessThan(0.3);
  });

  it('noise detail is continuous where uplift starts', () => {
    expect(noiseDetail(0.2, 0.7, 0.1, 0)).toBeCloseTo(noiseDetail(0.2, 0.7, 0.1, 1e-6), 5);
    expect(noiseDetail(0.2, 0.7, 0.1, 0)).toBeCloseTo(
      NOISE_DETAIL.continent * 0.2 + NOISE_DETAIL.detail * 0.1,
      9,
    );
  });
});
