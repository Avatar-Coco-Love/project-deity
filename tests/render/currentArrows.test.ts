import { describe, expect, it } from 'vitest';
import {
  ARROW_LEVEL_SPACING_DEG,
  ARROW_MIN_SPACING_PX,
  ARROW_VERTICES,
  ArrowBuild,
  arrowLevelFor,
  VECTOR_ARROW_DEFAULTS,
  createVectorArrows,
  vectorArrowPositions,
  type VectorArrowSource,
  type VectorArrows,
} from '../../src/render/currentArrows';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { fastExpect } from '../support/fastExpect';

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
      fastExpect(r).toBeCloseTo(VECTOR_ARROW_DEFAULTS.radius, 6);
      fastExpect(pos[v + 1] as number).toBeGreaterThan(0.15);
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
      fastExpect(r).toBeGreaterThanOrEqual(VECTOR_ARROW_DEFAULTS.radius - 1e-6);
      fastExpect(r).toBeLessThanOrEqual(VECTOR_ARROW_DEFAULTS.radius + 0.04 + 1e-6);
      if (r > VECTOR_ARROW_DEFAULTS.radius + 0.03) lifted++;
    }
    expect(lifted).toBeGreaterThan(0);
  });

  it('gives the same arrows however the build is split (M3-23)', () => {
    const [e, no] = field(VECTOR_ARROW_DEFAULTS.refSpeed);
    const whole = vectorArrowPositions(grid, e, no);
    const build = new ArrowBuild(grid, e, no);
    let runs = 0;
    while (!build.run(() => true)) runs++;
    // One lattice row per run at least, never more when told to stop.
    expect(runs).toBeGreaterThan(50);
    expect(build.positions).toEqual(whole);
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
});

describe('arrow layer (M3-23: built over frames)', () => {
  const REF: number = VECTOR_ARROW_DEFAULTS.refSpeed;
  /** Camera distances whose levels are 0..3 at 45 degrees and 860 px. */
  const DISTANCES = [8, 3, 1.6, 1.1];

  /** A layer whose clock moves 0.5 ms per reading: a few lattice rows per frame. */
  function makeLayer(): { layer: VectorArrows; frame: (d: number) => void } {
    let t = 0;
    const layer = createVectorArrows(() => (t += 0.5));
    return { layer, frame: (d) => layer.setView(d, 45, 860) };
  }
  function source(speed = REF): VectorArrowSource {
    const [east, north] = field(speed);
    return { grid, east, north };
  }
  function finish(layer: VectorArrows, frame: (d: number) => void, d: number): number {
    let frames = 0;
    do {
      frame(d);
      frames++;
    } while (layer.building && frames < 1000);
    expect(layer.building).toBe(false);
    return frames;
  }

  it('swaps one object between lazily built levels, fewer arrows when coarser', () => {
    const { layer, frame } = makeLayer();
    const object = layer.object;
    expect(object.type).toBe('LineSegments');
    layer.setSource(source());
    const counts: number[] = [];
    DISTANCES.forEach((d, k) => {
      const frames = finish(layer, frame, d);
      if (k >= 2) expect(frames).toBeGreaterThan(5);
      expect(layer.object).toBe(object);
      expect(layer.level).toBe(k);
      counts.push(layer.count);
      expect(object.geometry.getAttribute('position').count).toBe(layer.count * ARROW_VERTICES);
    });
    expect(counts[0]).toBeGreaterThan(0);
    for (let k = 1; k < counts.length; k++)
      expect(counts[k] as number).toBeGreaterThan(counts[k - 1] as number);
    // Built levels come back at once.
    frame(DISTANCES[1] as number);
    expect(layer.level).toBe(1);
    expect(layer.count).toBe(counts[1]);
    layer.dispose();
  });

  it('keeps the old level on screen until the new one is complete', () => {
    const { layer, frame } = makeLayer();
    layer.setSource(source());
    finish(layer, frame, 3);
    const shown = layer.object.geometry;
    const count = layer.count;
    let waited = 0;
    for (frame(1.1); layer.building; frame(1.1)) {
      expect(layer.object.geometry).toBe(shown);
      expect(layer.level).toBe(1);
      expect(layer.count).toBe(count);
      waited++;
    }
    expect(waited).toBeGreaterThan(10);
    expect(layer.level).toBe(3);
    layer.dispose();
  });

  it('does not build a level the zoom has left', () => {
    const { layer, frame } = makeLayer();
    layer.setSource(source());
    finish(layer, frame, 3);
    // One frame of the 2.5 degree level on the way in, then the finest is wanted.
    frame(1.6);
    expect(layer.building).toBe(true);
    const direct = makeLayer();
    direct.layer.setSource(source());
    expect(finish(layer, frame, 1.1)).toBe(finish(direct.layer, direct.frame, 1.1));
    layer.dispose();
    direct.layer.dispose();
  });

  it('returns to a built level in the middle of a build', () => {
    const { layer, frame } = makeLayer();
    layer.setSource(source());
    finish(layer, frame, 3);
    frame(1.1);
    expect(layer.building).toBe(true);
    frame(3);
    expect(layer.building).toBe(false);
    expect(layer.level).toBe(1);
    layer.dispose();
  });

  it('switches fields mid-build: old arrows stay if asked, and every geometry is freed', () => {
    const { layer, frame } = makeLayer();
    const live = new Set<unknown>();
    const track = (): void => {
      const g = layer.object.geometry;
      if (layer.count === 0 || live.has(g)) return;
      live.add(g);
      g.addEventListener('dispose', () => live.delete(g));
    };
    layer.setSource(source());
    finish(layer, frame, 3);
    track();
    const first = layer.object.geometry;
    const count = layer.count;
    // Two switches in a row, the first one still building.
    layer.setSource(source(REF / 4), true);
    frame(3);
    expect(layer.object.geometry).toBe(first);
    layer.setSource(source(REF / 2), true);
    frame(3);
    expect(layer.count).toBe(count);
    finish(layer, frame, 3);
    track();
    expect(layer.object.geometry).not.toBe(first);
    expect(live.has(first)).toBe(false);
    // Another planet: nothing is drawn until its arrows are there.
    frame(1.1);
    layer.setSource(source());
    expect(layer.count).toBe(0);
    expect(layer.level).toBe(-1);
    expect(live.size).toBe(0);
    frame(1.1);
    expect(layer.count).toBe(0);
    finish(layer, frame, 1.1);
    track();
    expect(layer.level).toBe(3);
    // No source, and disposal mid-build.
    layer.setSource(source(), true);
    frame(1.1);
    layer.setSource(null);
    frame(1.1);
    expect(layer.count).toBe(0);
    expect(layer.building).toBe(false);
    layer.setSource(source());
    frame(1.1);
    layer.dispose();
    frame(1.1);
    expect(layer.building).toBe(false);
    expect(live.size).toBe(0);
  });
});
