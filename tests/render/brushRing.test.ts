import { describe, expect, it } from 'vitest';
import {
  BRUSH_CIRCLES,
  BRUSH_GLSL,
  brushShade,
  brushTint,
  createBrushRing,
  createBrushUniforms,
} from '../../src/render/brushRing';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';

const R = 80;

describe('brush tint (M4-08)', () => {
  it('covers the brush to its edge and nothing beyond', () => {
    expect(brushTint(R, R, 0.1)).toBe(0);
    expect(brushTint(200, R, 0.1)).toBe(0);
    for (let d = 0; d < R; d += 0.5) {
      const a = brushTint(d, R, 0.1);
      expect(a).toBeGreaterThan(0.1);
      expect(a).toBeLessThan(0.95);
    }
  });

  it('is strongest at the middle, with a circle every quarter of the way out', () => {
    const between = [0, 10, 30, 50, 70].map((d) => brushTint(d, R, 0.1));
    expect([...between].sort((a, b) => b - a)).toEqual(between);
    for (let i = 1; i <= BRUSH_CIRCLES; i++) {
      const d = (R / BRUSH_CIRCLES) * i - 0.01;
      expect(brushTint(d, R, 0.1)).toBeGreaterThan(brushTint(d - 5, R, 0.1) + 0.2);
    }
  });

  it('sets the edge off by darkening the ground just outside it', () => {
    expect(brushShade(R - 0.01, R)).toBe(0);
    expect(brushShade(R, R)).toBeGreaterThan(0.3);
    expect(brushShade(R * 1.2, R)).toBeLessThan(brushShade(R * 1.1, R));
    expect(brushShade(R * 1.5, R)).toBe(0);
  });

  it('drops the circles where they would run together', () => {
    expect(brushTint(40, R, 10)).toBeCloseTo(brushTint(39, R, 10), 1);
  });

  it('reaches the terrain shader through the shared uniforms, and goes with the ring', () => {
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const material = createTerrainMaterial(uniforms);
    expect(material.fragmentShader).toContain(BRUSH_GLSL);
    const { uBrush, uBrushColor } = uniforms.values;
    const ring = createBrushRing(1, () => 0, uniforms.values);
    expect(uBrush.value.w).toBe(0);
    const mark = {
      at: { x: 0, y: 1, z: 0 },
      radiusM: R,
      kind: 'raiseLand',
      refused: false,
    } as const;
    ring.set(mark);
    expect(uBrush.value.toArray()).toEqual([0, 1, 0, R]);
    const gold = uBrushColor.value.getHex();
    ring.set({ ...mark, refused: true });
    expect(uBrushColor.value.getHex()).not.toBe(gold);
    ring.set(null);
    expect(uBrush.value.w).toBe(0);
    expect(createBrushUniforms().uBrush.value.w).toBe(0);
  });
});
