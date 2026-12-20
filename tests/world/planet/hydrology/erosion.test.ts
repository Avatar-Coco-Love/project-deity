import { describe, expect, it } from 'vitest';
import {
  computeDischarge,
  computeFlowTo,
  diffuseLand,
  floodFromOcean,
  identifyLakes,
  streamPowerErode,
} from '../../../../src/world/planet/hydrology';
import { landVolume, roughPlanet } from './synthetic';

function erodeOnce(salt: number, k: number) {
  const { grid, elevation } = roughPlanet(14, salt);
  const flood = floodFromOcean(grid, elevation);
  const lakes = identifyLakes(grid, elevation, flood);
  const flowTo = computeFlowTo(grid, elevation, flood, lakes.lakeId);
  const discharge = computeDischarge(grid, flowTo, elevation);
  const before = Float32Array.from(elevation);
  streamPowerErode(grid, elevation, flowTo, discharge, lakes.lakeId, lakes.lakeLevel, flood.order, {
    k,
    m: 0.5,
    minDischarge: 0,
  });
  return { grid, elevation, before, flowTo, lakes };
}

describe('stream-power erosion', () => {
  it('only lowers land, never below its receiver base or sea level, and leaves lakes and ocean', () => {
    for (const k of [1, 100, 1e6]) {
      const { grid, elevation, before, flowTo, lakes } = erodeOnce(1, k);
      let lowered = 0;
      for (let c = 0; c < grid.cellCount; c++) {
        const b = before[c] as number;
        const e = elevation[c] as number;
        expect(e).toBeLessThanOrEqual(b);
        if (b < 0 || lakes.lakeId[c] !== -1) {
          expect(e).toBe(b);
          continue;
        }
        expect(e).toBeGreaterThanOrEqual(0);
        const r = flowTo[c] as number;
        const er = elevation[r] as number;
        const base = er < 0 ? 0 : lakes.lakeId[r] !== -1 ? (lakes.lakeLevel[r] as number) : er;
        expect(e).toBeGreaterThanOrEqual(Math.min(b, base));
        if (e < b) lowered++;
      }
      expect(lowered).toBeGreaterThan(0);
      expect(landVolume(grid, elevation)).toBeLessThan(landVolume(grid, before));
    }
  });

  it('erodes more where more water flows (channels cut deeper than hillslopes)', () => {
    const { grid, elevation, before, flowTo } = erodeOnce(2, 50);
    const q = computeDischarge(grid, flowTo, before);
    let sumHigh = 0;
    let nHigh = 0;
    let sumLow = 0;
    let nLow = 0;
    const sorted = Array.from(q)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const p80 = sorted[Math.floor(sorted.length * 0.8)] as number;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((before[c] as number) < 0) continue;
      const cut = (before[c] as number) - (elevation[c] as number);
      if ((q[c] as number) >= p80) [sumHigh, nHigh] = [sumHigh + cut, nHigh + 1];
      else [sumLow, nLow] = [sumLow + cut, nLow + 1];
    }
    expect(sumHigh / nHigh).toBeGreaterThan(sumLow / nLow);
  });
});

describe('diffuseLand', () => {
  it('conserves land volume, keeps land above sea level and leaves the ocean alone', () => {
    const { grid, elevation } = roughPlanet(12, 3);
    const before = Float32Array.from(elevation);
    diffuseLand(grid, elevation, 0.125, 10);
    const v0 = landVolume(grid, before);
    expect(landVolume(grid, elevation)).toBeCloseTo(v0, 5);
    let maxBefore = 0;
    let maxAfter = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      const b = before[c] as number;
      if (b < 0) {
        expect(elevation[c]).toBe(b);
        continue;
      }
      expect(elevation[c]).toBeGreaterThanOrEqual(0);
      maxBefore = Math.max(maxBefore, b);
      maxAfter = Math.max(maxAfter, elevation[c] as number);
    }
    expect(maxAfter).toBeLessThan(maxBefore); // smoothed
  });

  it('rejects unstable rates and is a no-op at rate 0', () => {
    const { grid, elevation } = roughPlanet(4, 1);
    const before = Float32Array.from(elevation);
    expect(() => diffuseLand(grid, elevation, 0.2, 1)).toThrow(RangeError);
    diffuseLand(grid, elevation, 0, 5);
    expect(elevation).toEqual(before);
  });
});
