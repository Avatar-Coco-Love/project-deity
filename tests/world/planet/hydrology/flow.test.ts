import { describe, expect, it } from 'vitest';
import {
  KM2_PER_SR,
  NO_FLOW,
  cellDistanceM,
  computeDischarge,
  computeFlowTo,
  floodFromOcean,
  identifyLakes,
  upstreamOrder,
} from '../../../../src/world/planet/hydrology';

import { roughPlanet, terminalOf } from './synthetic';

function route(n: number, salt: number) {
  const { grid, elevation } = roughPlanet(n, salt);
  const flood = floodFromOcean(grid, elevation);
  const lakes = identifyLakes(grid, elevation, flood);
  const flowTo = computeFlowTo(grid, elevation, flood, lakes.lakeId);
  return { grid, elevation, flood, lakes, flowTo };
}

describe('flow routing', () => {
  it('every land cell drains to the ocean through neighbours, without cycles', () => {
    for (const salt of [1, 2, 3]) {
      const { grid, elevation, flowTo } = route(12, salt);
      for (let c = 0; c < grid.cellCount; c++) {
        const to = flowTo[c] as number;
        if ((elevation[c] as number) < 0) {
          expect(to).toBe(NO_FLOW);
          continue;
        }
        expect(Array.from(grid.neighbours.subarray(c * 8, c * 8 + 8))).toContain(to);
        const end = terminalOf(flowTo, c);
        expect(end).toBeGreaterThanOrEqual(0); // no cycle within cellCount steps
        expect(elevation[end]).toBeLessThan(0);
      }
      expect(upstreamOrder(flowTo).length).toBe(grid.cellCount);
    }
  });

  it('land outside lakes and flats takes the steepest true slope', () => {
    const { grid, elevation, flood, lakes, flowTo } = route(12, 4);
    let checked = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((elevation[c] as number) < 0 || lakes.lakeId[c] !== -1) continue;
      const h = flood.filled[c] as number;
      let best = -1;
      let bestSlope = 0;
      for (let k = 0; k < 8; k++) {
        const nb = grid.neighbours[c * 8 + k] as number;
        if (nb < 0) continue;
        const s = (h - (flood.filled[nb] as number)) / cellDistanceM(grid, c, nb);
        if (s > bestSlope) [best, bestSlope] = [nb, s];
      }
      if (best < 0) continue; // flat: follows the flood parent
      expect(flowTo[c]).toBe(best);
      checked++;
    }
    expect(checked).toBeGreaterThan(grid.cellCount / 4);
  });

  it('upstreamOrder rejects cycles', () => {
    expect(() => upstreamOrder(Int32Array.from([1, 2, 0, -1]))).toThrow(/cycle/);
    expect(Array.from(upstreamOrder(Int32Array.from([1, 3, 1, -1])))).toEqual([0, 2, 1, 3]);
  });
});

describe('computeDischarge', () => {
  it('is non-decreasing downstream and conserves the land area at the river mouths', () => {
    const { grid, elevation, flowTo } = route(14, 5);
    const q = computeDischarge(grid, flowTo, elevation);
    let landKm2 = 0;
    let mouthKm2 = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((elevation[c] as number) < 0) {
        expect(q[c]).toBe(0);
        continue;
      }
      const own = (grid.areas[c] as number) * KM2_PER_SR;
      landKm2 += own;
      expect(q[c]).toBeGreaterThanOrEqual(Math.fround(own) * (1 - 1e-6));
      const r = flowTo[c] as number;
      if ((elevation[r] as number) < 0) mouthKm2 += q[c] as number;
      else expect(q[r]).toBeGreaterThanOrEqual(q[c] as number);
    }
    expect(mouthKm2).toBeCloseTo(landKm2, 3);
  });

  it('weights by per-cell precipitation (the seam for climate)', () => {
    const { grid, elevation, flowTo } = route(10, 6);
    const uniform = computeDischarge(grid, flowTo, elevation, 1);
    const doubled = computeDischarge(
      grid,
      flowTo,
      elevation,
      new Float32Array(grid.cellCount).fill(2),
    );
    for (let c = 0; c < grid.cellCount; c++) {
      expect(doubled[c]).toBeCloseTo(2 * (uniform[c] as number), 4);
    }
    // Rain on one cell only: discharge is that cell's share along its flow path, 0 elsewhere.
    const src = Array.from(elevation).findIndex((e, c) => e > 0.5 && flowTo[c] !== NO_FLOW);
    const precip = new Float32Array(grid.cellCount);
    precip[src] = 1;
    const one = computeDischarge(grid, flowTo, elevation, precip);
    const share = Math.fround((grid.areas[src] as number) * KM2_PER_SR);
    const path = new Set<number>();
    for (let c = src; c >= 0 && (elevation[c] as number) >= 0; c = flowTo[c] as number) path.add(c);
    for (let c = 0; c < grid.cellCount; c++) {
      expect(one[c]).toBe(path.has(c) ? share : 0);
    }
  });
});
