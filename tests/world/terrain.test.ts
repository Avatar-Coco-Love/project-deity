import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { Biome } from '../../src/world/biomes';
import {
  DEFAULT_TERRAIN_PARAMS,
  SEA_ICE_FREEBOARD,
  createTerrain,
  oceanFloorHeight,
  seabedColor,
} from '../../src/world/terrain';
import { BIOME_COLORS_LINEAR } from '../../src/world/biomes';
import {
  DEFAULT_LAND_RELIEF,
  DEFAULT_OCEAN_RELIEF,
  metresToElevation,
} from '../../src/shared/scale';

/** Near-uniform directions on the unit sphere (Fibonacci lattice). */
function fibonacciSphere(n: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r]);
  }
  return out;
}

const DIRS = fibonacciSphere(4000);

function landFraction(seed: number | string, dirs = DIRS): number {
  const t = createTerrain(seed);
  let land = 0;
  for (const [x, y, z] of dirs) if (t.elevationAt(x, y, z) > 0) land++;
  return land / dirs.length;
}

describe('createTerrain determinism', () => {
  it('matches golden elevations for seed 1337 (fails if generation changes)', () => {
    // Updated in M3-13 (band-limited ridges); the sea points are unchanged.
    const t = createTerrain(1337);
    const golden: [number, number, number, number][] = [
      [1, 0, 0, 0.23307572647440417],
      [0, 1, 0, 0.1953139917423151],
      [0, 0, -1, -0.16846307212130004],
      [0.6, 0.8, 0, -0.057935106120851725],
      [-0.48, 0.6, 0.64, 0.3688251543250557],
      [0.2, -0.3, Math.sqrt(1 - 0.13), 0.03045581772369925],
    ];
    for (const [x, y, z, e] of golden) expect(t.elevationAt(x, y, z)).toBeCloseTo(e, 12);
  });

  it('same seed gives identical heights and samples', () => {
    const a = createTerrain('same');
    const b = createTerrain('same');
    for (const [x, y, z] of DIRS.slice(0, 1000)) {
      expect(a.heightAt(x, y, z)).toBe(b.heightAt(x, y, z));
      expect(a.sample(x, y, z)).toEqual(b.sample(x, y, z));
    }
  });

  it('does not depend on query order (the elevation cache is transparent)', () => {
    const a = createTerrain(9);
    const b = createTerrain(9);
    const forward = DIRS.slice(0, 300).map(([x, y, z]) => a.elevationAt(x, y, z));
    const backward = DIRS.slice(0, 300)
      .reverse()
      .map(([x, y, z]) => b.elevationAt(x, y, z))
      .reverse();
    expect(backward).toEqual(forward);
  });

  it('different seeds give different terrain', () => {
    const a = createTerrain(1);
    const b = createTerrain(2);
    let diff = 0;
    for (const [x, y, z] of DIRS.slice(0, 500)) {
      if (a.elevationAt(x, y, z) !== b.elevationAt(x, y, z)) diff++;
    }
    expect(diff).toBeGreaterThan(490);
  });
});

describe('createTerrain shape', () => {
  it.each([1, 2, 42, 1337, 'deity', 'atlantis'])(
    'seed %s has a sensible land fraction (25-55%%)',
    (seed) => {
      const f = landFraction(seed);
      expect(f).toBeGreaterThan(0.25);
      expect(f).toBeLessThan(0.55);
    },
  );

  it('raising seaLevel shrinks the land', () => {
    const wet = createTerrain(42, { seaLevel: DEFAULT_TERRAIN_PARAMS.seaLevel + 0.1 });
    let land = 0;
    for (const [x, y, z] of DIRS) if (wet.elevationAt(x, y, z) > 0) land++;
    expect(land / DIRS.length).toBeLessThan(landFraction(42) - 0.1);
  });

  it('keeps fields in range; sea floor below sea level (ice shelf above), modest relief', () => {
    const t = createTerrain(5);
    const { landRelief, oceanRelief } = t.params;
    let iceShelf = 0;
    let seaFloor = 0;
    let maxElevation = -Infinity;
    let minElevation = Infinity;
    for (const [x, y, z] of DIRS) {
      const s = t.sample(x, y, z);
      const h = t.heightAt(x, y, z);
      expect(s.elevation).toBeGreaterThanOrEqual(-1);
      expect(s.elevation).toBeLessThanOrEqual(1);
      expect(s.moisture).toBeGreaterThanOrEqual(0);
      expect(s.moisture).toBeLessThanOrEqual(1);
      expect(s.temperature).toBeGreaterThanOrEqual(0);
      expect(s.temperature).toBeLessThanOrEqual(1);
      expect(h).toBeGreaterThanOrEqual(-oceanRelief);
      expect(h).toBeLessThanOrEqual(landRelief);
      if (s.elevation > 0) expect(h).toBeCloseTo(s.elevation * landRelief, 15);
      else if (s.biome === Biome.SeaIce) {
        // Sea ice floats: a flat shelf just above the water surface.
        expect(h).toBeCloseTo(SEA_ICE_FREEBOARD, 12);
        iceShelf++;
      } else {
        expect(h).toBeLessThanOrEqual(SEA_ICE_FREEBOARD);
        if (s.temperature > 0.12) {
          expect(h).toBeCloseTo(s.elevation * oceanRelief, 15);
          seaFloor++;
        }
      }
      maxElevation = Math.max(maxElevation, s.elevation);
      minElevation = Math.min(minElevation, s.elevation);
    }
    // Both mountains and deep ocean exist.
    expect(maxElevation).toBeGreaterThan(0.6);
    expect(minElevation).toBeLessThan(-0.5);
    expect(landRelief).toBeLessThanOrEqual(0.05);
    expect(iceShelf).toBeGreaterThan(10);
    expect(seaFloor).toBeGreaterThan(1000);
  });

  it('sea floor: depth scale equals the land relief by default; ice lifts it to a shelf', () => {
    expect(DEFAULT_TERRAIN_PARAMS.oceanRelief).toBe(DEFAULT_OCEAN_RELIEF);
    expect(DEFAULT_OCEAN_RELIEF).toBe(DEFAULT_LAND_RELIEF);
    expect(oceanFloorHeight(-0.5, 0.04, 0)).toBeCloseTo(-0.02, 15);
    expect(oceanFloorHeight(-0.5, 0.04, 1)).toBeCloseTo(SEA_ICE_FREEBOARD, 15);
    expect(oceanFloorHeight(0, 0.04, 0)).toBe(0);
    // Monotone in the ice weight (no overshoot).
    let prev = -Infinity;
    for (let i = 0; i <= 10; i++) {
      const h = oceanFloorHeight(-0.3, 0.04, i / 10);
      expect(h).toBeGreaterThan(prev);
      prev = h;
    }
  });

  it('sea floor colour: sand in the shallows, the ocean gradient in the deep', () => {
    const out = new Float32Array(3);
    seabedColor(-metresToElevation(1), out, 0);
    for (let c = 0; c < 3; c++) {
      expect(out[c]).toBeCloseTo(BIOME_COLORS_LINEAR[3 * Biome.Beach + c] as number, 6);
    }
    seabedColor(-1, out, 0);
    for (let c = 0; c < 3; c++) {
      expect(out[c]).toBeCloseTo(BIOME_COLORS_LINEAR[3 * Biome.DeepOcean + c] as number, 6);
    }
    // Continuous with depth.
    const a = new Float32Array(3);
    for (let k = 0; k < 2000; k++) {
      seabedColor(-k / 2000, out, 0);
      seabedColor(-(k + 1) / 2000, a, 0);
      for (let c = 0; c < 3; c++)
        expect(Math.abs((a[c] as number) - (out[c] as number))).toBeLessThan(0.02);
    }
  });

  it('is continuous: nearby directions have nearby elevations', () => {
    const t = createTerrain(77);
    const h = 1e-5;
    for (const [x, y, z] of DIRS.slice(0, 1000)) {
      const l = Math.hypot(x + h, y, z);
      const e0 = t.elevationAt(x, y, z);
      const e1 = t.elevationAt((x + h) / l, y / l, z / l);
      expect(Math.abs(e1 - e0)).toBeLessThan(0.01);
    }
  });

  it('produces a variety of biomes, including polar cold and equatorial warmth', () => {
    const t = createTerrain('deity');
    const seen = new Set<number>();
    for (const [x, y, z] of DIRS) seen.add(t.biomeAt(x, y, z));
    for (const b of [Biome.DeepOcean, Biome.Ocean, Biome.Grassland, Biome.Forest, Biome.Snow]) {
      expect(seen).toContain(b);
    }
    expect(seen.size).toBeGreaterThanOrEqual(10);
    expect(t.temperatureAt(0, 1, 0)).toBeLessThan(0.2);
    expect(t.temperatureAt(0, -1, 0)).toBeLessThan(0.2);
  });

  it('accessors agree with sample()', () => {
    const t = createTerrain(3);
    for (const [x, y, z] of DIRS.slice(0, 300)) {
      const s = t.sample(x, y, z);
      expect(t.elevationAt(x, y, z)).toBe(s.elevation);
      expect(t.moistureAt(x, y, z)).toBe(s.moisture);
      expect(t.temperatureAt(x, y, z)).toBe(s.temperature);
      expect(t.biomeAt(x, y, z)).toBe(s.biome);
    }
  });

  it('getHeightAt(lat, lon) equals heightAt at the matching direction', () => {
    const t = createTerrain(8);
    for (const [lat, lon] of [
      [0, 0],
      [0.5, 1],
      [-1.2, -2.5],
      [1.5, 3],
    ] as const) {
      const d = latLonToVec3(lat, lon);
      expect(t.getHeightAt(lat, lon)).toBe(t.heightAt(d.x, d.y, d.z));
    }
  });

  it('writes linear-RGB colors in [0, 1] at the given offset', () => {
    const t = createTerrain(4);
    const out = new Float32Array(9).fill(-1);
    t.colorAt(1, 0, 0, out, 3);
    expect(out[0]).toBe(-1);
    expect(out[6]).toBe(-1);
    for (let i = 3; i < 6; i++) {
      expect(out[i]).toBeGreaterThanOrEqual(0);
      expect(out[i]).toBeLessThanOrEqual(1);
    }
  });
});
