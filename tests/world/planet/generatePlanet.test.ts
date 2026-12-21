import { describe, expect, it } from 'vitest';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  PLANET_STAGES,
  type PlanetData,
  type PlanetStage,
  createNoiseDetail,
  createPlanetView,
  generatePlanet,
  gridStage,
  hashPlanetField,
  planetTransferables,
} from '../../../src/world/planet';

const SMALL_N = 16;
type Call = [stage: string, fraction: number, overall: number];

describe('generatePlanet', () => {
  it('produces versioned data with every registered field on the grid', () => {
    const data = generatePlanet('deity', { gridN: SMALL_N });
    expect(data.version).toBe(PLANET_GEN_VERSION);
    expect(data.seed).toBe('deity');
    expect(data.gridN).toBe(SMALL_N);
    expect(data.cellCount).toBe(6 * SMALL_N * SMALL_N);
    for (const name of PLANET_FIELD_NAMES) {
      expect(data.fields[name].length).toBe(data.cellCount);
      expect(PLANET_FIELD_INFO[name].stage).toSatisfy((s: string) =>
        PLANET_STAGES.some((st) => st.name === s),
      );
    }
  });

  it('composes elevationBase from the tectonic base and the M1-04 noise detail (M3-01)', () => {
    const data = generatePlanet(42, { gridN: SMALL_N });
    const detail = createNoiseDetail(42);
    const grid = createPlanetGrid(SMALL_N);
    const f = data.fields;
    for (let c = 0; c < grid.cellCount; c += 7) {
      const e = f.elevationBase[c] as number;
      if (Math.abs(e) >= 0.999) continue;
      const d = detail.at(
        grid.centers[3 * c] as number,
        grid.centers[3 * c + 1] as number,
        grid.centers[3 * c + 2] as number,
        f.uplift[c] as number,
      );
      expect(Math.abs(e - ((f.tectonicElevation[c] as number) + d))).toBeLessThan(1e-6);
    }
  });

  it('matches the snapshot hash (bump PLANET_GEN_VERSION and this hash together)', () => {
    const data = generatePlanet('deity', { gridN: SMALL_N });
    expect(PLANET_GEN_VERSION).toBe(10);
    const hashes = Object.fromEntries(
      PLANET_FIELD_NAMES.map((name) => [name, hashPlanetField(data.fields[name])]),
    );
    expect(hashes).toEqual({
      elevation: 3880433044,
      elevationBase: 4193334019,
      plateId: 3446769765,
      crust: 37790627,
      boundary: 4283844390,
      boundarySpeed: 4294241461,
      landform: 2327551718,
      tectonicElevation: 3234188913,
      uplift: 1639363093,
      lakeId: 3074890997,
      lakeLevel: 61877037,
      flowTo: 3913574903,
      discharge: 1369350231,
      river: 1713519667,
      temperatureSpring: 1913477711,
      temperatureSummer: 1857526644,
      temperatureAutumn: 1167666366,
      temperatureWinter: 1627851986,
      temperatureMean: 4226826784,
      windEast: 3599923637,
      windNorth: 593963754,
      precipitationSpring: 2932837410,
      precipitationSummer: 73041835,
      precipitationAutumn: 1369758825,
      precipitationWinter: 1853699573,
      precipitationAnnual: 2200975256,
      biome: 992355435,
      coast: 2122122423,
      coastExposure: 3356996555,
      currentEast: 186516946,
      currentNorth: 2793289180,
      sstAnomaly: 3639185865,
      vegetationCover: 675421972,
      treeCover: 1472094552,
      vegetationType: 1438183329,
    });
  });

  it('different seeds give different planets', () => {
    const a = generatePlanet('a', { gridN: SMALL_N });
    const b = generatePlanet('b', { gridN: SMALL_N });
    expect(hashPlanetField(a.fields.elevation)).not.toBe(hashPlanetField(b.fields.elevation));
  });

  it('reports progress in stage order with monotonic overall progress ending at 1', () => {
    const calls: Call[] = [];
    generatePlanet('deity', {
      gridN: SMALL_N,
      onProgress: (stage, fraction, overall) => calls.push([stage, fraction, overall]),
    });
    const stageOrder = [...new Set(calls.map((c) => c[0]))];
    expect(stageOrder).toEqual(PLANET_STAGES.map((s) => s.name));
    for (let i = 1; i < calls.length; i++) {
      expect((calls[i] as Call)[2]).toBeGreaterThanOrEqual((calls[i - 1] as Call)[2]);
    }
    for (const [, fraction, overall] of calls) {
      expect(fraction).toBeGreaterThanOrEqual(0);
      expect(fraction).toBeLessThanOrEqual(1);
      expect(overall).toBeGreaterThanOrEqual(0);
      expect(overall).toBeLessThanOrEqual(1);
    }
    for (const s of PLANET_STAGES) {
      expect(calls.some((c) => c[0] === s.name && c[1] === 0)).toBe(true);
      expect(calls.some((c) => c[0] === s.name && c[1] === 1)).toBe(true);
    }
    expect((calls.at(-1) as Call)[2]).toBeCloseTo(1, 12);
  });

  it('throws when a registered field is not produced', () => {
    const stages: PlanetStage[] = [gridStage];
    expect(() => generatePlanet('deity', { gridN: 4, stages })).toThrow(/elevation/);
  });

  it('full-size generation is deterministic and within the CI time limit', () => {
    const t0 = performance.now();
    const a = generatePlanet('deity');
    const ms = performance.now() - t0;
    const b = generatePlanet('deity');
    expect(a.gridN).toBe(128);
    expect(a.cellCount).toBe(98_304);
    for (const name of PLANET_FIELD_NAMES) {
      expect(hashPlanetField(a.fields[name])).toBe(hashPlanetField(b.fields[name]));
    }
    expect(a.fields.elevation).toEqual(b.fields.elevation);
    expect(a.fields.precipitationAnnual).toEqual(b.fields.precipitationAnnual);
    expect(a.fields.biome).toEqual(b.fields.biome);
    // Target < 3 s on a mid-range phone (~0.2 s in node); generous for slow CI machines.
    expect(ms).toBeLessThan(10_000);
  }, 30_000);
});

describe('PlanetData transfer and view', () => {
  function transfer(data: PlanetData): PlanetData {
    return structuredClone(data, { transfer: planetTransferables(data) });
  }

  it('lists every buffer exactly once', () => {
    const data = generatePlanet('deity', { gridN: 4 });
    const buffers = planetTransferables(data);
    expect(new Set(buffers).size).toBe(buffers.length);
    expect(buffers).toContain(data.fields.elevation.buffer);
    expect(buffers).toContain(data.grid.centers.buffer);
    expect(buffers).toContain(data.grid.neighbours.buffer);
  });

  it('survives a transferring structured clone and builds a view without regenerating', () => {
    const data = generatePlanet('deity', { gridN: 8 });
    const hash = hashPlanetField(data.fields.elevation);
    const received = transfer(data);
    expect(data.fields.elevation.length).toBe(0); // sender detached
    expect(hashPlanetField(received.fields.elevation)).toBe(hash);

    const view = createPlanetView(received);
    const fresh = createPlanetGrid(8);
    expect(view.grid.n).toBe(8);
    expect(Array.from(view.grid.neighbours)).toEqual(Array.from(fresh.neighbours));
    for (let c = 0; c < view.grid.cellCount; c += 5) {
      const x = fresh.centers[3 * c] as number;
      const y = fresh.centers[3 * c + 1] as number;
      const z = fresh.centers[3 * c + 2] as number;
      const e = received.fields.elevation[c] as number;
      expect(view.cellValue('elevation', x, y, z)).toBe(e);
      expect(view.sample('elevation', x, y, z)).toBeCloseTo(e, 6);
      expect(view.sample('elevation', x, y, z)).toBe(
        fresh.sampleField(received.fields.elevation, x, y, z),
      );
    }
    expect(view.field('elevation')).toBe(received.fields.elevation);
    // Biome ids are read per cell.
    for (let c = 0; c < view.grid.cellCount; c += 3) {
      const x = fresh.centers[3 * c] as number;
      const y = fresh.centers[3 * c + 1] as number;
      const z = fresh.centers[3 * c + 2] as number;
      expect(view.cellValue('biome', x, y, z)).toBe(received.fields.biome[c]);
    }
  });

  it('reads integer fields with cellValue and refuses to interpolate them', () => {
    const data = generatePlanet('deity', { gridN: 16 });
    const view = createPlanetView(data);
    for (let c = 0; c < view.grid.cellCount; c += 3) {
      const x = view.grid.centers[3 * c] as number;
      const y = view.grid.centers[3 * c + 1] as number;
      const z = view.grid.centers[3 * c + 2] as number;
      expect(view.cellValue('flowTo', x, y, z)).toBe(data.fields.flowTo[c]);
      expect(view.cellValue('lakeId', x, y, z)).toBe(data.fields.lakeId[c]);
      expect(view.cellValue('river', x, y, z)).toBe(data.fields.river[c]);
    }
    // Compile-time error for typed callers; runtime guard for untyped ones.
    const untyped = view.sample as (name: string, x: number, y: number, z: number) => number;
    expect(() => untyped('flowTo', 0, 1, 0)).toThrow(/cellValue/);
    expect(view.sample('discharge', 0, 1, 0)).toBeGreaterThanOrEqual(0);
  });

  it('rejects data from another generator version', () => {
    const data = generatePlanet('deity', { gridN: 4 });
    expect(() => createPlanetView({ ...data, version: PLANET_GEN_VERSION + 1 })).toThrow(/version/);
  });
});
