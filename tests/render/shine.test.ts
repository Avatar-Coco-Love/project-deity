import { describe, expect, it } from 'vitest';
import {
  ICE_ROUGHNESS,
  LEAF_GLSL,
  SHINE_GLSL,
  SNOW_ROUGHNESS,
  WET_SAND_M,
  WET_SAND_ROUGHNESS,
  leafLight,
  shine,
  shineOf,
  wetSand,
} from '../../src/render/shine';
import { glslFunction } from './glslEval';

const steps = Array.from({ length: 21 }, (_, i) => i / 10 - 1);

describe('shine', () => {
  it('is the same in the shader', () => {
    const glsl = glslFunction(SHINE_GLSL, 'shine');
    const wet = glslFunction(SHINE_GLSL, 'wetSand');
    for (const roughness of [SNOW_ROUGHNESS, ICE_ROUGHNESS, WET_SAND_ROUGHNESS]) {
      const { exponent, peak } = shineOf(roughness);
      expect(SHINE_GLSL).toContain(`vec2(${exponent}, ${peak})`);
      for (const h of steps) {
        for (const s of steps) {
          expect(glsl(h, s, [exponent, peak])).toBeCloseTo(shine(h, s, roughness), 9);
        }
      }
    }
    for (const h of steps) expect(wet(h, 0.4)).toBeCloseTo(wetSand(h, 0.4), 9);
  });

  it('is brighter and narrower the smoother the surface, and never on a face turned away', () => {
    expect(shine(1, 1, ICE_ROUGHNESS)).toBeGreaterThan(shine(1, 1, SNOW_ROUGHNESS));
    expect(shine(0.85, 1, ICE_ROUGHNESS)).toBeLessThan(shine(0.85, 1, SNOW_ROUGHNESS));
    expect(shine(1, 0, ICE_ROUGHNESS)).toBe(0);
    expect(shine(1, -1, ICE_ROUGHNESS)).toBe(0);
  });

  it('wets the sand at the water only, and only where the band can be seen', () => {
    expect(wetSand(0, 0)).toBe(1);
    expect(wetSand(WET_SAND_M[1], 0)).toBe(0);
    // Ground away from any water is stored as 1 m above its level.
    expect(wetSand(1, 0)).toBe(0);
    expect(wetSand(0, 2)).toBe(0);
  });
});

describe('leaves', () => {
  it('are the same in the shader', () => {
    const glsl = glslFunction(LEAF_GLSL, 'leafLight');
    for (const a of steps) {
      for (const b of steps) expect(glsl(a, b)).toBeCloseTo(leafLight(a, b), 9);
    }
  });

  it('glow only with the sun behind them, most when looking toward it', () => {
    expect(leafLight(0.5, 1)).toBeCloseTo(0, 12);
    expect(leafLight(-1, 1)).toBeGreaterThan(3 * leafLight(-1, 0));
    expect(leafLight(-1, -1)).toBe(leafLight(-1, 0));
    expect(leafLight(-1, 1)).toBeLessThanOrEqual(1.2);
  });
});
