import { describe, expect, it } from 'vitest';
import { elevationToMetres, metresToElevation } from '../../../../src/shared/scale';
import {
  NO_LAKE,
  computeFlowTo,
  floodFromOcean,
  identifyLakes,
} from '../../../../src/world/planet/hydrology';
import { createPlanetGrid } from '../../../../src/world/planetGrid';
import { BOWL_R1, bowlPlanet, fieldFrom, polarOf, terminalOf } from './synthetic';

describe('priority-flood depression filling and lakes', () => {
  it('a bowl becomes one flat lake that spills at its lowest rim', () => {
    const { grid, elevation } = bowlPlanet(16);
    const flood = floodFromOcean(grid, elevation);
    const lakes = identifyLakes(grid, elevation, flood);
    expect(lakes.lakeCount).toBe(1);

    const pole = grid.cellOf(0, 1, 0);
    expect(lakes.lakeId[pole]).toBe(0);
    const level = lakes.lakeLevel[pole] as number;
    const outlet = lakes.lakeOutlet[0] as number;

    // The outlet is a land cell outside the lake at exactly the lake level, on the low side.
    expect(lakes.lakeId[outlet]).toBe(NO_LAKE);
    expect(elevation[outlet]).toBe(level);
    const { r, lon } = polarOf(grid, outlet);
    expect(Math.abs(lon)).toBeLessThan(0.4);
    expect(Math.abs(r - BOWL_R1)).toBeLessThan(0.25);

    // Level = the lowest pass out of the bowl: well below the high rim, above the floor.
    expect(level).toBeGreaterThan(0.1);
    expect(level).toBeLessThan(0.45);

    let lakeCells = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if (lakes.lakeId[c] === NO_LAKE) {
        expect(Number.isNaN(lakes.lakeLevel[c])).toBe(true);
        continue;
      }
      lakeCells++;
      expect(lakes.lakeLevel[c]).toBe(level); // flat water surface
      expect(elevation[c]).toBeLessThan(level); // submerged
      expect(flood.filled[c]).toBe(level);
      expect(polarOf(grid, c).r).toBeLessThan(BOWL_R1 + 0.1);
    }
    expect(lakeCells).toBeGreaterThan(20);

    // Every lake cell routes out of the lake through a spill cell at the lake level (the outlet
    // or an equally low rim cell), then on to the ocean.
    const flowTo = computeFlowTo(grid, elevation, flood, lakes.lakeId);
    for (let c = 0; c < grid.cellCount; c++) {
      if (lakes.lakeId[c] !== 0) continue;
      let cur = c;
      let steps = 0;
      while (lakes.lakeId[cur] === 0 && steps++ < grid.cellCount) cur = flowTo[cur] as number;
      expect(lakes.lakeId[cur]).toBe(NO_LAKE);
      expect(elevation[cur]).toBe(level);
      expect(elevation[terminalOf(flowTo, c)]).toBeLessThan(0);
    }
  });

  it('fills shallow or tiny pits as land instead of making lakes', () => {
    const grid = createPlanetGrid(16);
    const pit = grid.cellOf(0, 1, 0);
    const pitDepth = metresToElevation(1); // 1 m < LAKE_MIN_DEPTH_M
    const elevation = fieldFrom(grid, ({ r }) => (r > 1.9 ? -0.2 : 0.5 * (1 - r / 1.9) + 0.01));
    const rim = Math.min(
      ...Array.from(grid.neighbours.subarray(pit * 8, pit * 8 + 8))
        .filter((nb) => nb >= 0)
        .map((nb) => elevation[nb] as number),
    );
    elevation[pit] = rim - pitDepth;
    const flood = floodFromOcean(grid, elevation);
    expect(flood.filled[pit]).toBeGreaterThan(elevation[pit] as number);
    const lakes = identifyLakes(grid, elevation, flood);
    expect(lakes.lakeCount).toBe(0);
    expect(lakes.pitCellsFilled).toBe(1);
    expect(elevation[pit]).toBe(flood.filled[pit]);
    expect(lakes.lakeId[pit]).toBe(NO_LAKE);

    // A deep enough pit is a lake (cells at n = 16 are ~0.33 km^2, far above the area minimum).
    const deep = Float32Array.from(elevation);
    deep[pit] = rim - metresToElevation(10);
    const lakes2 = identifyLakes(grid, deep, floodFromOcean(grid, deep));
    expect(lakes2.lakeCount).toBe(1);
    expect(
      elevationToMetres((lakes2.lakeLevel[pit] as number) - (deep[pit] as number)),
    ).toBeCloseTo(10, 3);
  });

  it('spill levels are minimax path heights: never below the cell, never above a neighbour path', () => {
    const { grid, elevation } = bowlPlanet(12);
    const { filled, order } = floodFromOcean(grid, elevation);
    for (let c = 0; c < grid.cellCount; c++) {
      const e = elevation[c] as number;
      if (e < 0) {
        expect(filled[c]).toBe(0);
        continue;
      }
      expect(filled[c]).toBeGreaterThanOrEqual(e);
      // filled[c] = max(e, min over neighbours of filled[nb]) (ocean neighbours count as 0).
      let minNb = Infinity;
      for (let k = 0; k < 8; k++) {
        const nb = grid.neighbours[c * 8 + k] as number;
        if (nb >= 0) minNb = Math.min(minNb, filled[nb] as number);
      }
      expect(filled[c]).toBe(Math.max(e, minNb));
    }
    // Flood order lists every land cell once, with non-decreasing spill level.
    expect(new Set(order).size).toBe(order.length);
    for (let o = 1; o < order.length; o++) {
      expect(filled[order[o] as number]).toBeGreaterThanOrEqual(
        filled[order[o - 1] as number] as number,
      );
    }
  });

  it('an ocean-less planet drains to its lowest cell', () => {
    const grid = createPlanetGrid(8);
    const elevation = fieldFrom(grid, ({ r }) => 0.3 + 0.2 * Math.cos(r));
    const flood = floodFromOcean(grid, elevation);
    const lakes = identifyLakes(grid, elevation, flood);
    const flowTo = computeFlowTo(grid, elevation, flood, lakes.lakeId);
    let low = 0;
    for (let c = 1; c < grid.cellCount; c++)
      if ((elevation[c] as number) < (elevation[low] as number)) low = c;
    expect(flowTo[low]).toBe(-1);
    for (let c = 0; c < grid.cellCount; c++) expect(terminalOf(flowTo, c)).toBe(low);
  });
});
