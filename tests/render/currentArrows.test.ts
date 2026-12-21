import { describe, expect, it } from 'vitest';
import {
  ARROW_LEVEL_SPACING_DEG,
  ARROW_MIN_SPACING_PX,
  ARROW_VERTICES,
  arrowLevelFor,
  VECTOR_ARROW_DEFAULTS,
  createVectorArrows,
  vectorArrowPositions,
} from '../../src/render/currentArrows';
import { createPlanetGrid } from '../../src/world/planetGrid';

const grid = createPlanetGrid(8);
const n = grid.cellCount;

/** Uniform eastward flow of `speed` m/s north of ~24 N only (cell centres with y > 0.4). */
function field(speed: number): [Float32Array, Float32Array] {
  const east = new Float32Array(n);
  for (let c = 0; c < n; c++) east[c] = (grid.centers[3 * c + 1] as number) > 0.4 ? speed : 0;
  return [east, new Float32Array(n)];
}

describe('vector arrows (M3-03)', () => {
  it('draws one 3-segment arrow per lattice point with enough speed, on the arrow sphere', () => {
    const [e, no] = field(VECTOR_ARROW_DEFAULTS.refSpeed);
    const pos = vectorArrowPositions(grid, e, no);
    expect(pos.length % (3 * ARROW_VERTICES)).toBe(0);
    const count = pos.length / (3 * ARROW_VERTICES);
    // The equal-area lattice (spacing 2.5 degrees: ~6,600 points) north of ~12-24 N (the field
    // is interpolated over the coarse n = 8 cells), up to 82 degrees.
    expect(count).toBeGreaterThan(1200);
    expect(count).toBeLessThan(2600);
    for (let v = 0; v < pos.length; v += 3) {
      const r = Math.hypot(pos[v] as number, pos[v + 1] as number, pos[v + 2] as number);
      expect(r).toBeCloseTo(VECTOR_ARROW_DEFAULTS.radius, 6);
      expect(pos[v + 1] as number).toBeGreaterThan(0.15);
    }
    expect(vectorArrowPositions(grid, ...field(0.01)).length).toBe(0);
  });

  it('points the shaft along the vector (eastward = increasing longitude)', () => {
    const pos = vectorArrowPositions(grid, ...field(VECTOR_ARROW_DEFAULTS.refSpeed));
    for (let a = 0; a < pos.length; a += 3 * ARROW_VERTICES * 37) {
      const lon = (i: number): number =>
        Math.atan2(pos[a + 3 * i] as number, pos[a + 3 * i + 2] as number);
      let d = lon(1) - lon(0);
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      expect(d).toBeGreaterThan(0);
      // Barbs start at the head.
      expect(pos[a + 6]).toBe(pos[a + 3]);
      expect(pos[a + 12]).toBe(pos[a + 3]);
    }
  });

  it('scales arrows with speed up to the reference speed', () => {
    // The longest shaft (arrows away from the equator see the full speed).
    const len = (speed: number): number => {
      const p = vectorArrowPositions(grid, ...field(speed));
      let max = 0;
      for (let a = 0; a < p.length; a += 3 * ARROW_VERTICES) {
        const d = Math.hypot(
          (p[a + 3] as number) - (p[a] as number),
          (p[a + 4] as number) - (p[a + 1] as number),
          (p[a + 5] as number) - (p[a + 2] as number),
        );
        if (d > max) max = d;
      }
      return max;
    };
    const ref = VECTOR_ARROW_DEFAULTS.refSpeed;
    expect(len(ref / 4)).toBeCloseTo(len(ref) / 2, 3);
    expect(len(4 * ref)).toBeCloseTo(len(ref), 6);
  });

  it('lifts arrows above land by the lift field, not below sea level (M3-15)', () => {
    const [e, no] = field(VECTOR_ARROW_DEFAULTS.refSpeed);
    const height = new Float32Array(n).fill(-0.5);
    for (let c = 0; c < n; c++) if ((grid.centers[3 * c] as number) > 0.5) height[c] = 1;
    const pos = vectorArrowPositions(grid, e, no, { lift: { field: height, scale: 0.04 } });
    let lifted = 0;
    for (let v = 0; v < pos.length; v += 3) {
      const r = Math.hypot(pos[v] as number, pos[v + 1] as number, pos[v + 2] as number);
      expect(r).toBeGreaterThanOrEqual(VECTOR_ARROW_DEFAULTS.radius - 1e-6);
      expect(r).toBeLessThanOrEqual(VECTOR_ARROW_DEFAULTS.radius + 0.04 + 1e-6);
      if (r > VECTOR_ARROW_DEFAULTS.radius + 0.03) lifted++;
    }
    expect(lifted).toBeGreaterThan(0);
  });

  it('builds one LineSegments object', () => {
    const layer = createVectorArrows(grid, ...field(VECTOR_ARROW_DEFAULTS.refSpeed));
    expect(layer.object.type).toBe('LineSegments');
    expect(layer.count).toBeGreaterThan(1200);
    layer.dispose();
  });

  it('thins out with zoom: the finest level that stays readable on screen (M3-15)', () => {
    const last = ARROW_LEVEL_SPACING_DEG.length - 1;
    // Far away: the coarsest; close up: the finest.
    expect(arrowLevelFor(8, 45, 860)).toBe(0);
    expect(arrowLevelFor(1.1, 45, 860)).toBe(last);
    let prev = 0;
    for (let d = 8; d >= 1.05; d -= 0.05) {
      const k = arrowLevelFor(d, 45, 860);
      expect(k).toBeGreaterThanOrEqual(prev);
      prev = k;
      // The chosen level's on-screen spacing is at least the minimum (unless coarsest).
      const focal = 860 / (2 * Math.tan((45 * Math.PI) / 360));
      const px = (((ARROW_LEVEL_SPACING_DEG[k] as number) * Math.PI) / 180 / (d - 1)) * focal;
      if (k > 0) expect(px).toBeGreaterThanOrEqual(ARROW_MIN_SPACING_PX);
      if (k < last) {
        const finer =
          (px * (ARROW_LEVEL_SPACING_DEG[k + 1] as number)) /
          (ARROW_LEVEL_SPACING_DEG[k] as number);
        expect(finer).toBeLessThan(ARROW_MIN_SPACING_PX);
      }
    }
  });

  it('swaps one object between lazily built levels, fewer arrows when coarser', () => {
    const layer = createVectorArrows(grid, ...field(VECTOR_ARROW_DEFAULTS.refSpeed));
    const object = layer.object;
    const counts: number[] = [];
    for (const d of [8, 3, 1.6, 1.1]) {
      layer.setView(d, 45, 860);
      expect(layer.object).toBe(object);
      counts.push(layer.count);
      expect(object.geometry.getAttribute('position').count).toBe(layer.count * ARROW_VERTICES);
    }
    expect(counts[0]).toBeGreaterThan(0);
    for (let k = 1; k < counts.length; k++)
      expect(counts[k] as number).toBeGreaterThan(counts[k - 1] as number);
    layer.dispose();
  });
});
