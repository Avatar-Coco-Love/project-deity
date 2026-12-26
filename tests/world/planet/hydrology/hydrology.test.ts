import { describe, expect, it } from 'vitest';
import { hashPlanetField } from '../../../../src/world/planet';
import { CLIMATE_RIVER_MIN_DISCHARGE } from '../../../../src/world/planet/climate';
import {
  DEFAULT_HYDROLOGY_PARAMS,
  NO_LAKE,
  classifyRivers,
  computeDischarge,
  runHydrology,
} from '../../../../src/world/planet/hydrology';
import { PlanetGrid } from '../../../../src/world/planetGrid';
import { bowlPlanet, landVolume, roughPlanet, terminalOf } from './synthetic';
import { sharedPlanet } from '../../../support/sharedPlanet';
import { fastExpect } from '../../../support/fastExpect';

function checkConsistent(
  grid: PlanetGrid,
  elevation: Float32Array,
  r: ReturnType<typeof runHydrology>,
): void {
  for (let c = 0; c < grid.cellCount; c++) {
    const e = elevation[c] as number;
    // Erosion never changes which cells are ocean.
    fastExpect(e < 0).toBe((r.elevationBase[c] as number) < 0);
    if (e < 0) {
      fastExpect(r.flowTo[c]).toBe(-1);
      fastExpect(r.discharge[c]).toBe(0);
      fastExpect(r.river[c]).toBe(0);
      fastExpect(r.lakeId[c]).toBe(NO_LAKE);
      continue;
    }
    const end = terminalOf(r.flowTo, c);
    fastExpect(end).toBeGreaterThanOrEqual(0);
    fastExpect(elevation[end]).toBeLessThan(0);
    const to = r.flowTo[c] as number;
    if ((elevation[to] as number) >= 0) {
      fastExpect(r.discharge[to]).toBeGreaterThanOrEqual(r.discharge[c] as number);
    }
    if (r.lakeId[c] !== NO_LAKE) {
      expect(e).toBeLessThan(r.lakeLevel[c] as number);
      expect(r.river[c]).toBe(0);
    }
  }
}

describe('runHydrology', () => {
  it('returns consistent fields on the eroded surface and keeps the original elevation', () => {
    for (const salt of [1, 2]) {
      const { grid, elevation } = roughPlanet(16, salt);
      const original = Float32Array.from(elevation);
      const r = runHydrology(grid, elevation);
      expect(r.elevationBase).toEqual(original);
      checkConsistent(grid, elevation, r);
      // Discharge and rivers are exactly the standalone seam's output.
      expect(computeDischarge(grid, r.flowTo, elevation)).toEqual(r.discharge);
      expect(classifyRivers(r.discharge, elevation, r.lakeId)).toEqual(r.river);
    }
  });

  it('keeps the bowl lake and its lowest-rim outlet through erosion', () => {
    const { grid, elevation } = bowlPlanet(16);
    const r = runHydrology(grid, elevation);
    checkConsistent(grid, elevation, r);
    expect(r.lakeCount).toBe(1);
    const pole = grid.cellOf(0, 1, 0);
    expect(r.lakeId[pole]).toBe(0);
    expect(elevation[r.lakeOutlet[0] as number]).toBe(r.lakeLevel[pole]);
  });

  it('erosion does not increase land volume beyond what pit filling added', () => {
    const { grid, elevation } = roughPlanet(16, 3);
    const noErosion = Float32Array.from(elevation);
    runHydrology(grid, noErosion, { ...DEFAULT_HYDROLOGY_PARAMS, erosionPasses: 0 });
    runHydrology(grid, elevation);
    // Pits filled as land raise volume; erosion and diffusion must then only remove material.
    expect(landVolume(grid, elevation)).toBeLessThan(landVolume(grid, noErosion));
  });

  it('is deterministic and reports progress up to 1', () => {
    const a = roughPlanet(12, 4);
    const b = roughPlanet(12, 4);
    const fractions: number[] = [];
    const ra = runHydrology(a.grid, a.elevation, undefined, (f) => fractions.push(f));
    const rb = runHydrology(b.grid, b.elevation);
    expect(a.elevation).toEqual(b.elevation);
    for (const key of ['lakeId', 'lakeLevel', 'flowTo', 'discharge', 'river'] as const) {
      expect(hashPlanetField(ra[key])).toBe(hashPlanetField(rb[key]));
    }
    expect(fractions.at(-1)).toBe(1);
    expect([...fractions].sort((x, y) => x - y)).toEqual(fractions);
  });
});

describe('hydrology on the real planet', () => {
  it("seed 'deity' at n = 128: sane lakes and a river network that reaches the ocean", () => {
    const data = sharedPlanet('deity', 128);
    const grid = PlanetGrid.fromBuffers(data.grid);
    const { elevation, elevationBase, lakeId, lakeLevel, flowTo, discharge, river } = data.fields;
    checkConsistent(grid, elevation, {
      elevationBase,
      lakeId,
      lakeLevel,
      flowTo,
      discharge,
      river,
      lakeCount: 0,
      lakeOutlet: new Int32Array(0),
    });

    let land = 0;
    let riverCells = 0;
    let mouths = 0;
    let majorMouths = 0;
    const lakes = new Set<number>();
    let cutRiver = 0;
    let cutLand = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if ((elevation[c] as number) < 0) continue;
      land++;
      const cut = (elevationBase[c] as number) - (elevation[c] as number);
      cutLand += cut;
      if (lakeId[c] !== NO_LAKE) lakes.add(lakeId[c] as number);
      if (!river[c]) continue;
      riverCells++;
      cutRiver += cut;
      // The final `discharge` stage reclassifies rivers with climate rain (M2-06).
      expect(discharge[c]).toBeGreaterThanOrEqual(CLIMATE_RIVER_MIN_DISCHARGE);
      const to = flowTo[c] as number;
      if ((elevation[to] as number) < 0) {
        mouths++;
        if ((discharge[c] as number) >= 1) majorMouths++;
      }
    }
    // Measured: ~1-3% of land is river, ~100 river mouths, ~15-25 of them >= 1 km^2.
    expect(riverCells / land).toBeGreaterThan(0.005);
    expect(riverCells / land).toBeLessThan(0.08);
    expect(mouths).toBeGreaterThan(30);
    expect(mouths).toBeLessThan(400);
    expect(majorMouths).toBeGreaterThan(5);
    expect(lakes.size).toBeGreaterThan(0);
    expect(lakes.size).toBeLessThan(200);
    // Valleys: rivers are cut deeper than the average land cell.
    expect(cutRiver / riverCells).toBeGreaterThan(3 * (cutLand / land));
  }, 30_000);
});
