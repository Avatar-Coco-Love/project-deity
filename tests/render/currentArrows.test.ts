import { describe, expect, it } from 'vitest';
import {
  ARROW_VERTICES,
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

  it('builds one LineSegments object', () => {
    const layer = createVectorArrows(grid, ...field(VECTOR_ARROW_DEFAULTS.refSpeed));
    expect(layer.object.type).toBe('LineSegments');
    expect(layer.count).toBeGreaterThan(1200);
    layer.dispose();
  });
});
