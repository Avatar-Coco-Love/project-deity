import { describe, expect, it } from 'vitest';
import {
  WATER_EDGE_M,
  WATER_EXTINCTION,
  WATER_F0,
  WATER_GLSL,
  waterEdge,
  waterFresnel,
  waterPathLength,
  waterTransmittance,
} from '../../src/render/water';

describe('ocean ray path', () => {
  it('is the chord inside the sea sphere, clipped to the terrain fragment', () => {
    // Straight through the centre from z = 3: the whole diameter.
    expect(waterPathLength(0, 0, 3, 0, 0, -1, Infinity, 1)).toBeCloseTo(2, 12);
    // Terrain 0.01 below the surface straight down: 0.01 of water.
    expect(waterPathLength(0, 0, 3, 0, 0, -1, 2.01, 1)).toBeCloseTo(0.01, 12);
    // Land above the water (fragment before the entry): no water.
    expect(waterPathLength(0, 0, 3, 0, 0, -1, 1.99, 1)).toBe(0);
    // A ray that misses the sphere.
    expect(waterPathLength(0, 2, 3, 0, 0, -1, Infinity, 1)).toBe(0);
    // Grazing chord at closest approach 0.8: 2 * sqrt(1 - 0.64) = 1.2.
    expect(waterPathLength(0, 0.8, 3, 0, 0, -1, Infinity, 1)).toBeCloseTo(1.2, 12);
    // A ray leaving the water before the terrain (the limb): the chord, not the distance.
    expect(waterPathLength(0, 0.8, 3, 0, 0, -1, 10, 1)).toBeCloseTo(1.2, 12);
  });

  it('is continuous at the shoreline (path -> 0 as the floor meets the surface)', () => {
    let prev = waterPathLength(0, 0, 3, 0, 0, -1, 2, 1);
    expect(prev).toBe(0);
    for (let k = 1; k <= 10; k++) {
      const p = waterPathLength(0, 0, 3, 0, 0, -1, 2 + k * 1e-5, 1);
      expect(p).toBeCloseTo(k * 1e-5, 9);
      expect(p).toBeGreaterThan(prev);
      prev = p;
    }
  });
});

describe('water optics', () => {
  it('transmittance: 1 at the waterline, red absorbed first, floor hidden in deep water', () => {
    expect(waterTransmittance(0)).toEqual([1, 1, 1]);
    const t5 = waterTransmittance(5);
    expect(t5[0]).toBeLessThan(t5[1]);
    expect(t5[1]).toBeLessThan(t5[2]);
    expect(t5[2]).toBeGreaterThan(0.4); // the sea floor shows through 5 m
    const t50 = waterTransmittance(50);
    expect(Math.max(...t50)).toBeLessThan(0.01); // hidden by 50 m
    expect(waterTransmittance(-1)).toEqual([1, 1, 1]);
    expect(t5[0]).toBeCloseTo(Math.exp(-5 * WATER_EXTINCTION[0]), 12);
  });

  it('Fresnel: F0 looking straight down, total at grazing angles, monotone', () => {
    expect(waterFresnel(1)).toBeCloseTo(WATER_F0, 12);
    expect(waterFresnel(0)).toBeCloseTo(1, 12);
    let prev = 2;
    for (let k = 0; k <= 10; k++) {
      const fr = waterFresnel(k / 10);
      expect(fr).toBeLessThan(prev);
      prev = fr;
    }
  });

  it('surface terms fade in at the shoreline', () => {
    expect(waterEdge(0)).toBe(0);
    expect(waterEdge(WATER_EDGE_M)).toBe(1);
    expect(waterEdge(WATER_EDGE_M / 2)).toBeCloseTo(0.5, 12);
  });

  it('the shader mirror defines the shared entry points', () => {
    expect(WATER_GLSL).toContain('waterShade(');
    expect(WATER_GLSL).toContain('oceanPath(');
    expect(WATER_GLSL).toContain('6371.0');
    expect(WATER_GLSL).not.toMatch(/NaN|undefined/);
  });
});
