import { describe, expect, it } from 'vitest';
import { metresToElevation } from '../../src/shared/scale';
import {
  BEACH_SAND_LINEAR,
  CLIFF_FACE_LINEAR,
  CLIFF_RISE_M,
  CORAL_SAND_LINEAR,
  MARSH_LINEAR,
  SHORE_ROCK_LINEAR,
  cliffOffset,
  cliffProfile,
  computeCoastDetailFields,
  shoreFloorColor,
  shoreLandColor,
  type CoastWeights,
} from '../../src/world/coastDetail';
import { CoastType } from '../../src/world/planet';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { smoothCellFields } from '../../src/world/planetTerrain';

const P = cliffProfile(0.04);
const m = (metres: number): number => metresToElevation(metres);
const none: CoastWeights = { sand: 0, cliff: 0, rock: 0, marsh: 0, reef: 0 };
const rgb = (r: number, g: number, b: number): Float64Array => Float64Array.of(r, g, b);

describe('cliff profile (M3-02)', () => {
  it('is continuous at the waterline, raises a face of CLIFF_RISE_M and is monotone', () => {
    expect(cliffOffset(0, 1, P)).toBe(0);
    expect(Math.abs(cliffOffset(1e-7, 1, P))).toBeLessThan(1e-9);
    expect(Math.abs(cliffOffset(-1e-7, 1, P))).toBeLessThan(1e-9);
    expect(cliffOffset(m(5), 1, P)).toBeCloseTo(m(CLIFF_RISE_M), 9);
    expect(cliffOffset(m(5), 0.5, P)).toBeCloseTo(m(CLIFF_RISE_M / 2), 9);
    expect(cliffOffset(m(-5), 1, P)).toBeLessThan(0);
    expect(cliffOffset(m(80), 1, P)).toBe(0);
    expect(cliffOffset(m(5), 0, P)).toBe(0);
    let last = -Infinity;
    for (let h = -70; h <= 70; h += 0.05) {
      const e = m(h);
      const out = e + cliffOffset(e, 1, P);
      expect(out).toBeGreaterThanOrEqual(last - 1e-12);
      last = out;
    }
    // The face: most of the rise within the first CLIFF_FOOT_M (steep).
    expect(cliffOffset(m(2), 1, P)).toBeCloseTo(m(CLIFF_RISE_M), 9);
  });
});

describe('shore colours (M3-02)', () => {
  const grass = [0.1, 0.3, 0.05] as const;
  it('paints sand, rock, marsh and cliff faces only near the waterline', () => {
    const cases: [Partial<CoastWeights>, readonly number[]][] = [
      [{ sand: 1 }, BEACH_SAND_LINEAR as unknown as number[]],
      [{ sand: 1, reef: 1 }, CORAL_SAND_LINEAR],
      [{ rock: 1 }, SHORE_ROCK_LINEAR],
      [{ marsh: 1 }, MARSH_LINEAR],
      [{ cliff: 1 }, CLIFF_FACE_LINEAR],
    ];
    for (const [w, colour] of cases) {
      const at = (hM: number): Float64Array => {
        const c = rgb(...grass);
        shoreLandColor(c, hM, { ...none, ...w }, 1);
        return c;
      };
      const low = at(0.2);
      for (let k = 0; k < 3; k++) expect(low[k]).toBeCloseTo(colour[k] as number, 6);
      const high = at(30);
      for (let k = 0; k < 3; k++) expect(high[k]).toBeCloseTo(grass[k] as number, 9);
    }
    // No coast: unchanged.
    const c = rgb(...grass);
    shoreLandColor(c, 0.5, none, 1);
    expect([...c]).toEqual([...grass]);
  });

  it('tints the sea floor only from the waterline on (continuous colours)', () => {
    const floor = [0.5, 0.45, 0.3] as const;
    const w: CoastWeights = { sand: 1, cliff: 0, rock: 0.5, marsh: 0.5, reef: 1 };
    const c = rgb(...floor);
    shoreFloorColor(c, 0.01, w, 0.5, 0);
    expect([...c]).toEqual([...floor]);
    const d = rgb(...floor);
    shoreFloorColor(d, 2, w, 0.5, 1);
    expect([...d]).not.toEqual([...floor]);
    const deep = rgb(...floor);
    shoreFloorColor(deep, 40, w, 0.5, 1);
    expect([...deep]).toEqual([...floor]);
  });
});

describe('coast detail fields (M3-02)', () => {
  it('weights each class from the coast field, smoothed, in [0, 1]', () => {
    const grid = createPlanetGrid(8);
    const coast = new Uint8Array(grid.cellCount);
    const exposure = new Float32Array(grid.cellCount);
    coast[10] = CoastType.Coral;
    exposure[10] = 1;
    coast[200] = CoastType.Cliff;
    coast[300] = CoastType.Marsh;
    const f = computeCoastDetailFields(grid, coast, exposure);
    // Bit-identical to the dense smoothing of the colour fields.
    const dense = new Float32Array(grid.cellCount);
    dense[200] = 1;
    smoothCellFields(grid.neighbours, [dense], 2);
    expect([...f.coastCliff]).toEqual([...dense]);
    expect(f.coastSand[10]).toBeGreaterThan(0);
    expect(f.coastReef[10]).toBeCloseTo(f.coastSand[10] as number, 6);
    expect(f.coastCliff[200]).toBeGreaterThan(0);
    expect(f.coastMarsh[300]).toBeGreaterThan(0);
    // Reefs and marshes damp the surf relative to an exposed coral cell with the same exposure.
    expect(f.coastSurf[300]).toBeLessThan(f.coastSurf[10] as number);
    for (const a of Object.values(f)) {
      for (const v of a as Float32Array) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    // A neighbour of the coral cell gets part of its weight; a far cell none.
    expect(f.coastSand[grid.neighbours[10 * 8] as number]).toBeGreaterThan(0);
    expect(f.coastSand[150]).toBe(0);
  });
});
