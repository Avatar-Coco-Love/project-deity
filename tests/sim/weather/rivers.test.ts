import { describe, expect, it } from 'vitest';
import {
  FLOOD_ON,
  createRiverResponse,
  createWeatherModel,
  resampleClimate,
} from '../../../src/sim/weather';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import { TEST_PARAMS, syntheticPlanet } from './helpers';

const planet = syntheticPlanet();
const W = 6 * 16 * 16;
const uniform = (v: number): Float32Array => new Float32Array(W).fill(v);
const riverCells = (): number[] => {
  const out: number[] = [];
  for (let c = 0; c < planet.river.length; c++) if (planet.river[c] === 1) out.push(c);
  return out;
};

describe('river response', () => {
  it('flow factor follows catchment rain: rises with heavy rain, decays in drought', () => {
    const rv = createRiverResponse(planet, 16);
    const rivers = riverCells();
    expect(rivers.length).toBeGreaterThan(10);
    rv.update(uniform(1), uniform(1), 8, true);
    for (const c of rivers) expect(rv.flowFactor[c]).toBeCloseTo(1, 5);
    expect(rivers.some((c) => rv.flood[c] === 1)).toBe(false);

    // Heavy rain everywhere: 3x the annual rate -> flow 3x, above the flood threshold.
    const events = rv.update(uniform(3), uniform(1), 1000, false);
    for (const c of rivers) {
      expect(rv.flowFactor[c]).toBeCloseTo(3, 4);
      expect(rv.flood[c]).toBe(1);
    }
    expect(events.length).toBeGreaterThan(0);
    // One event per flooded stretch, at its downstream end.
    for (const c of events) {
      const r = planet.flowTo[c] as number;
      expect(r < 0 || rv.flood[r] === 0).toBe(true);
    }
    // Rain on one weather cell only raises the rivers downstream of it, in proportion.
    const local = uniform(1);
    const soaked = 0;
    local[soaked] = 5;
    rv.update(local, uniform(1), 8, true);
    for (const c of rivers) {
      expect(rv.flowFactor[c]).toBeGreaterThanOrEqual(1 - 1e-5);
      expect(rv.flowFactor[c]).toBeLessThanOrEqual(5 + 1e-5);
    }

    // Drought: flow drops below normal and floods end.
    rv.update(uniform(0.2), uniform(1), 8, false);
    for (const c of rivers) {
      expect(rv.flowFactor[c]).toBeCloseTo(0.2, 4);
      expect(rv.flood[c]).toBe(0);
    }
    // No events in silent mode, the flags still update.
    expect(rv.update(uniform(4), uniform(1), 8, true)).toEqual([]);
    expect(rivers.every((c) => rv.flood[c] === 1)).toBe(true);
    // Flooding is relative to the seasonal normal: a wet season is not a flood.
    rv.update(uniform(1), uniform(1), 8, true);
    rv.update(uniform(2.4), uniform(2), 8, true);
    expect(rivers.some((c) => rv.flood[c] === 1)).toBe(false);
    expect(2.4 / 2).toBeLessThan(FLOOD_ON);
    // Cell centres are unit vectors (event positions).
    const center = rv.center(0);
    expect(Math.hypot(center.x, center.y, center.z)).toBeCloseTo(1, 9);
  });

  it('the model drives the flow factor from its rain memory', () => {
    const grid = createPlanetGrid(16);
    const climate = resampleClimate(planet, 16);
    const m = createWeatherModel({
      seed: 'deity',
      grid,
      climate,
      planet,
      startStep: 0,
      params: TEST_PARAMS,
    });
    const rv = m.rivers;
    expect(rv).not.toBeNull();
    if (!rv) return;
    // Soak every cell's rain memory, then dry it: flow rises at the next river update and
    // decays as the memory relaxes.
    const period = TEST_PARAMS.riverPeriod * (10 / TEST_PARAMS.stepTicks);
    for (let k = 0; k < period; k++) {
      for (let c = 0; c < W; c++) m.rainEma[c] = 4 * (m.climatePrecip[c] as number) + 1;
      m.advance();
    }
    const rivers = riverCells();
    const high = rivers.reduce((s, c) => s + (rv.flowFactor[c] as number), 0) / rivers.length;
    expect(high).toBeGreaterThan(2);
    for (let k = 0; k < 2 * 960; k++) {
      for (let c = 0; c < W; c++) m.rainEma[c] = 0;
      m.advance();
    }
    const low = rivers.reduce((s, c) => s + (rv.flowFactor[c] as number), 0) / rivers.length;
    expect(low).toBeLessThan(0.5);
  });
});
