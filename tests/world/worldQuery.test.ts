import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { elevationToMetres } from '../../src/shared/scale';
import { Biome } from '../../src/world/biomes';
import { createPlanetView, generatePlanet, type PlanetView } from '../../src/world/planet';
import type { Terrain } from '../../src/world/terrain';
import {
  FRESH_WATER_MAX_DISTANCE_M,
  createWorld,
  fertility,
  freshWaterDistanceField,
  type FertilityInputs,
} from '../../src/world/worldQuery';
import { sharedPlanet } from '../support/sharedPlanet';

const view: PlanetView = createPlanetView(sharedPlanet('deity', 16));
const world = createWorld(view);
const { grid } = view;
const f = view.data.fields;

function center(c: number): [number, number, number] {
  return [
    grid.centers[3 * c] as number,
    grid.centers[3 * c + 1] as number,
    grid.centers[3 * c + 2] as number,
  ];
}

/** A spread of points, including some off cell centres. */
const points: [number, number, number][] = [];
for (let i = 0; i < 200; i++) {
  const p = latLonToVec3(
    Math.asin(((i * 0.618034) % 1) * 2 - 1),
    ((i * 0.754877) % 1) * 2 * Math.PI - Math.PI,
  );
  points.push([p.x, p.y, p.z]);
}

const temperate: FertilityInputs = {
  water: 'none',
  biome: Biome.Forest,
  warmestC: 22,
  precipitationAnnualMm: 1000,
  freshWaterDistanceM: 1000,
  slope: 0.02,
};

describe('fertility formula', () => {
  it('is in [0, 1] and zero on ocean, lakes, sea ice and ice caps', () => {
    expect(fertility(temperate)).toBeGreaterThan(0.9);
    expect(fertility(temperate)).toBeLessThanOrEqual(1);
    expect(fertility({ ...temperate, water: 'ocean' })).toBe(0);
    expect(fertility({ ...temperate, water: 'lake' })).toBe(0);
    expect(fertility({ ...temperate, biome: Biome.SeaIce })).toBe(0);
    expect(fertility({ ...temperate, biome: Biome.Snow })).toBe(0);
    expect(fertility({ ...temperate, slope: NaN })).toBe(0);
  });

  it('is higher in a temperate wet cell than in a desert or a polar cell', () => {
    const desert = { ...temperate, biome: Biome.Desert, warmestC: 35, precipitationAnnualMm: 80 };
    const polar = { ...temperate, biome: Biome.Tundra, warmestC: 3, precipitationAnnualMm: 250 };
    expect(fertility(temperate)).toBeGreaterThan(fertility(desert) + 0.5);
    expect(fertility(temperate)).toBeGreaterThan(fertility(polar) + 0.5);
    expect(fertility(polar)).toBe(0);
  });

  it('rises next to fresh water in a desert, falls on steep slopes', () => {
    const desert = {
      ...temperate,
      warmestC: 30,
      precipitationAnnualMm: 50,
      freshWaterDistanceM: 5000,
    };
    expect(fertility({ ...desert, freshWaterDistanceM: 0 })).toBeGreaterThan(
      fertility(desert) + 0.5,
    );
    expect(fertility({ ...temperate, slope: 0.6 })).toBe(0);
    expect(fertility({ ...temperate, slope: 0.3 })).toBeLessThan(fertility(temperate));
  });
});

describe('createWorld', () => {
  it('matches the underlying planet fields', () => {
    for (const [x, y, z] of points) {
      const s = world.sample(x, y, z);
      const cell = grid.cellOf(x, y, z);
      expect(s.cell).toBe(cell);
      expect(world.cellAt(x, y, z)).toBe(cell);
      expect(s.elevationM).toBeCloseTo(
        elevationToMetres(grid.sampleField(f.elevation, x, y, z)),
        9,
      );
      expect(s.temperatureMeanC).toBeCloseTo(grid.sampleField(f.temperatureMean, x, y, z), 9);
      expect(s.temperatureSeasonsC[1]).toBeCloseTo(
        grid.sampleField(f.temperatureSummer, x, y, z),
        9,
      );
      expect(world.temperatureC(x, y, z, 3)).toBeCloseTo(
        grid.sampleField(f.temperatureWinter, x, y, z),
        9,
      );
      expect(s.precipitationAnnualMm).toBeCloseTo(
        grid.sampleField(f.precipitationAnnual, x, y, z),
        9,
      );
      expect(world.precipitationMm(x, y, z, 0)).toBeCloseTo(
        grid.sampleField(f.precipitationSpring, x, y, z),
        9,
      );
      expect(s.biome).toBe(f.biome[cell]);
      expect(world.biomeAt(x, y, z)).toBe(f.biome[cell]);
      const expectedWater =
        (f.lakeId[cell] as number) >= 0
          ? 'lake'
          : grid.sampleField(f.elevation, x, y, z) < 0
            ? 'ocean'
            : f.river[cell] === 1
              ? 'river'
              : 'none';
      expect(s.water).toBe(expectedWater);
      expect(world.isOcean(x, y, z)).toBe(expectedWater === 'ocean');
      expect(s.fertility).toBe(world.fertilityAt(x, y, z));
      expect(s.slope).toBe(world.slopeAt(x, y, z));
      expect(s.coast).toBe(f.coast[cell]);
      expect(world.coastAt(x, y, z)).toBe(f.coast[cell]);
      expect(world.coastExposureAt(x, y, z)).toBe(f.coastExposure[cell]);
    }
  });

  it('currentAt and seaTemperatureAnomalyAt read the M3-03 current fields', () => {
    const out = [0, 0];
    let moving = 0;
    for (const [x, y, z] of points) {
      const cell = grid.cellOf(x, y, z);
      const speed = world.currentAt(x, y, z, out);
      const lake = (f.lakeId[cell] as number) >= 0;
      const e = lake ? 0 : grid.sampleField(f.currentEast, x, y, z);
      const n = lake ? 0 : grid.sampleField(f.currentNorth, x, y, z);
      expect(out[0]).toBeCloseTo(e, 9);
      expect(out[1]).toBeCloseTo(n, 9);
      expect(speed).toBeCloseTo(Math.hypot(e, n), 9);
      expect(world.currentAt(x, y, z)).toBe(speed);
      expect(world.seaTemperatureAnomalyAt(x, y, z)).toBeCloseTo(
        grid.sampleField(f.sstAnomaly, x, y, z),
        9,
      );
      const s = world.sample(x, y, z);
      expect(s.currentSpeed).toBe(speed);
      expect([s.currentEast, s.currentNorth]).toEqual(out);
      expect(s.sstAnomaly).toBe(world.seaTemperatureAnomalyAt(x, y, z));
      if (speed > 0.02) moving++;
    }
    expect(moving).toBeGreaterThan(20);
    // No current at land cell centres.
    for (let c = 0; c < grid.cellCount; c++) {
      if ((f.elevation[c] as number) >= 0) expect(world.currentAt(...center(c))).toBeCloseTo(0, 9);
    }
  });

  it('coastAt reads a class on shore cells and none inland and on the open sea (M3-02)', () => {
    let shore = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      const t = world.coastAt(...center(c));
      let land = 0;
      let sea = 0;
      for (let k = 0; k < 8; k++) {
        const nb = grid.neighbours[c * 8 + k] as number;
        if (nb < 0) continue;
        const ocean = (f.elevation[nb] as number) < 0 && (f.lakeId[nb] as number) < 0;
        if (ocean) sea++;
        else land++;
      }
      const ocean = (f.elevation[c] as number) < 0 && (f.lakeId[c] as number) < 0;
      const isShore = ocean ? land > 0 : sea > 0 && (f.lakeId[c] as number) < 0;
      if (isShore) {
        // Ocean shore cells next to a lake cell only may stay unclassified.
        if (!ocean) expect(t).toBeGreaterThan(0);
        if (t > 0) shore++;
      } else {
        expect(t).toBe(0);
      }
      expect(t).toBeLessThanOrEqual(5);
    }
    expect(shore).toBeGreaterThan(50);
  });

  it('gives fresh-water distance 0 at river and lake cells, capped elsewhere', () => {
    const dist = freshWaterDistanceField(view);
    let sources = 0;
    for (let c = 0; c < view.data.cellCount; c++) {
      const d = dist[c] as number;
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(FRESH_WATER_MAX_DISTANCE_M);
      if (f.river[c] === 1 || (f.lakeId[c] as number) >= 0) {
        expect(d).toBe(0);
        sources++;
        expect(world.freshWaterDistanceM(...center(c))).toBeCloseTo(0, 3);
      }
    }
    expect(sources).toBeGreaterThan(0);
  });

  it('fertility is in [0, 1] everywhere and zero in the ocean', () => {
    let ocean = 0;
    for (let c = 0; c < view.data.cellCount; c++) {
      const [x, y, z] = center(c);
      const v = world.fertilityAt(x, y, z);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      if (world.isOcean(x, y, z)) {
        ocean++;
        expect(v).toBe(0);
        expect(world.dischargeAt(x, y, z)).toBe(0);
      }
    }
    expect(ocean).toBeGreaterThan(0);
  });

  it('temperate wet biomes are more fertile than deserts and polar cells on a generated planet', () => {
    const mean = (biomes: number[]): number => {
      let s = 0;
      let n = 0;
      for (let c = 0; c < view.data.cellCount; c++) {
        if (!biomes.includes(f.biome[c] as number)) continue;
        s += world.fertilityAt(...center(c));
        n++;
      }
      expect(n).toBeGreaterThan(0);
      return s / n;
    };
    const wet = mean([Biome.Forest, Biome.Rainforest]);
    expect(wet).toBeGreaterThan(mean([Biome.Desert]) + 0.3);
    expect(wet).toBeGreaterThan(mean([Biome.Tundra, Biome.Snow]) + 0.3);
  });

  it('sampleLatLon equals sample at the direction', () => {
    const p = latLonToVec3(0.3, 2.1);
    expect(world.sampleLatLon(0.3, 2.1)).toEqual(world.sample(p.x, p.y, p.z));
  });

  it('is deterministic across planets generated from the same seed', () => {
    // Generated here, not shared: two copies of one planet would always agree.
    const other = createWorld(createPlanetView(generatePlanet('deity', { gridN: 16 })));
    for (const [x, y, z] of points.slice(0, 40)) {
      expect(other.sample(x, y, z)).toEqual(world.sample(x, y, z));
    }
  });

  it('uses the terrain for elevation when given', () => {
    const flat = createWorld(view, {
      terrain: { elevationAt: () => 0.5 } as unknown as Terrain,
    });
    const [x, y, z] = points[3] as [number, number, number];
    expect(flat.elevationM(x, y, z)).toBeCloseTo(elevationToMetres(0.5), 12);
    expect(flat.slopeAt(x, y, z)).toBe(0);
  });
});
