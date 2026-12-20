import { describe, expect, it } from 'vitest';
import { advect, advect2, buildWeatherStencils } from '../../../src/sim/weather';
import { createPlanetGrid } from '../../../src/world/planetGrid';

const grid = createPlanetGrid(32);
const st = buildWeatherStencils(grid);
const N = grid.cellCount;

/** Gaussian tracer around (lat, lon) with angular width `sigma`. */
function blob(lat: number, lon: number, sigma: number): Float32Array {
  const f = new Float32Array(N);
  const bx = Math.cos(lat) * Math.sin(lon);
  const by = Math.sin(lat);
  const bz = Math.cos(lat) * Math.cos(lon);
  for (let c = 0; c < N; c++) {
    const d =
      (grid.centers[3 * c] as number) * bx +
      (grid.centers[3 * c + 1] as number) * by +
      (grid.centers[3 * c + 2] as number) * bz;
    const ang = Math.acos(Math.min(1, d));
    f[c] = Math.exp(-((ang / sigma) ** 2));
  }
  return f;
}

const total = (f: Float32Array): number => {
  let s = 0;
  for (let c = 0; c < N; c++) s += (grid.areas[c] as number) * (f[c] as number);
  return s;
};

/** Area-weighted centroid direction of a tracer. */
function centroid(f: Float32Array): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let c = 0; c < N; c++) {
    const w = (grid.areas[c] as number) * (f[c] as number);
    x += w * (grid.centers[3 * c] as number);
    y += w * (grid.centers[3 * c + 1] as number);
    z += w * (grid.centers[3 * c + 2] as number);
  }
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

describe('advection', () => {
  it('moves a tracer with a solid-body rotation and approximately conserves it', () => {
    // Solid-body rotation about the polar axis: eastward wind U cos(lat), one revolution.
    const windEast = new Float32Array(N);
    const windNorth = new Float32Array(N);
    for (let c = 0; c < N; c++) windEast[c] = Math.cos(st.lat[c] as number);
    const omega = 0.04; // radians per step at the equator (Courant ~0.8 at n = 32)
    const steps = Math.round((2 * Math.PI) / omega);
    let a: Float32Array = blob(0.3, 0, 0.25);
    let b: Float32Array = new Float32Array(N);
    const m0 = total(a);
    const quarter = Math.round(steps / 4);
    for (let k = 0; k < steps; k++) {
      advect(st, a, b, windEast, windNorth, omega);
      [a, b] = [b, a];
      if (k + 1 === quarter) {
        // A quarter turn east: the centroid is near longitude +90 deg.
        const [x, , z] = centroid(a);
        expect((Math.atan2(x, z) * 180) / Math.PI).toBeGreaterThan(75);
        expect((Math.atan2(x, z) * 180) / Math.PI).toBeLessThan(105);
      }
    }
    expect(Math.abs(total(a) / m0 - 1)).toBeLessThan(0.05);
    const [x, y, z] = centroid(a);
    expect(Math.abs((Math.atan2(x, z) * 180) / Math.PI)).toBeLessThan(15);
    expect(Math.abs(Math.asin(y) - 0.3)).toBeLessThan(0.1);
    // Upwind is monotone: no new extrema.
    expect(Math.max(...a)).toBeLessThanOrEqual(1 + 1e-6);
    expect(Math.min(...a)).toBeGreaterThanOrEqual(-1e-6);
  });

  it('leaves a uniform field unchanged and advect2 matches advect', () => {
    const windEast = new Float32Array(N);
    const windNorth = new Float32Array(N);
    for (let c = 0; c < N; c++) {
      windEast[c] = 10 * Math.sin(3 * (st.lat[c] as number));
      windNorth[c] = 5 * Math.cos(2 * (st.lat[c] as number));
    }
    const ones = new Float32Array(N).fill(1);
    const out = new Float32Array(N);
    advect(st, ones, out, windEast, windNorth, 0.01);
    for (const v of out) expect(v).toBeCloseTo(1, 6);
    const f = blob(-0.4, 1, 0.3);
    const g = blob(0.6, -2, 0.2);
    const f1 = new Float32Array(N);
    const g1 = new Float32Array(N);
    const f2 = new Float32Array(N);
    const g2 = new Float32Array(N);
    advect(st, f, f1, windEast, windNorth, 0.003);
    advect(st, g, g1, windEast, windNorth, 0.003);
    advect2(st, f, f2, g, g2, windEast, windNorth, 0.003);
    expect(f2).toEqual(f1);
    expect(g2).toEqual(g1);
  });
});
