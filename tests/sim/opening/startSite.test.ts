import { describe, expect, it } from 'vitest';
import { vec3ToLatLon } from '../../../src/shared/cubeSphere';
import {
  DEFAULT_START_TICK,
  EFFIGY_MAX_SLOPE,
  START_GLIMPSE_RAD,
  START_MAX_SLOPE,
  createSim,
  effigyReach,
  effigyRevealRadius,
  findStartSite,
  groundRefusal,
  solarElevation,
} from '../../../src/sim';
import { Biome } from '../../../src/world/biomes';
import { createPlanetView } from '../../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../../src/world/planetTerrain';
import { createTerrain } from '../../../src/world/terrain';
import { createWorld, type World } from '../../../src/world/worldQuery';
import { sharedPlanet } from '../../support/sharedPlanet';

function worldOf(seed: number | string, gridN: number): World {
  const view = createPlanetView(sharedPlanet(seed, gridN));
  const base = createTerrain(seed);
  const detail = planetDetailFor(view.grid, view.data.fields as never, base, seed);
  if (!detail) throw new Error('no detail');
  return createWorld(view, { terrain: createPlanetTerrain(base, detail) });
}

describe('findStartSite', () => {
  // Small planets, and the default one at its real size (hence the time limit: ~2 s alone, more on
  // a loaded machine).
  it.each([
    ['deity', 128],
    ['atlas', 48],
    [7, 48],
    [1, 48],
    ['ocean', 48],
    [42, 48],
  ])(
    'seed %s: gentle, habitable, sunlit land with land around it',
    (seed, gridN) => {
      const world = worldOf(seed, gridN);
      const p = findStartSite(world);
      expect(p).not.toBeNull();
      if (!p) return;
      const { x, y, z } = p;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 12);
      expect(findStartSite(world)).toEqual(p);
      expect(groundRefusal(world, p)).toBeNull();
      const s = world.sample(x, y, z);
      expect(s.water).toBe('none');
      expect(s.slope).toBeLessThanOrEqual(START_MAX_SLOPE);
      expect([Biome.Snow, Biome.SeaIce]).not.toContain(s.biome);
      expect(s.fertility).toBeGreaterThan(0.3);
      expect(solarElevation(DEFAULT_START_TICK, x, y, z)).toBeGreaterThan(0.3);
      // Most of the glimpse is land the player can build on.
      let land = 0;
      for (let k = 0; k < 40; k++) {
        const r = START_GLIMPSE_RAD * Math.sqrt((k + 0.5) / 40);
        const a = 2.4 * k;
        const { lat, lon } = vec3ToLatLon(p);
        const la = lat + r * Math.cos(a);
        const lo = lon + (r * Math.sin(a)) / Math.cos(lat);
        const q = [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)] as const;
        if (world.standingWaterAt(...q) !== 'ocean') land++;
      }
      expect(land).toBeGreaterThan(24);
      // The sim takes the first effigy there.
      const sim = createSim({ seed });
      sim.setWorld(world);
      expect(sim.check({ type: 'PlaceEffigy', position: p })).toBeNull();
    },
    30_000,
  );

  it('does not open on an island that effigies cannot leave (M4-06)', () => {
    // Without the reach in the score this planet opens on one with 1% of the land.
    const world = worldOf(9, 32);
    const site = findStartSite(world);
    expect(site).not.toBeNull();
    if (!site) return;
    const land = Array.from({ length: 1500 }, (_, i) => {
      const y = 1 - (2 * i + 1) / 1500;
      const r = Math.sqrt(1 - y * y);
      return { x: r * Math.sin(2.4 * i), y, z: r * Math.cos(2.4 * i) };
    }).filter((p) => groundRefusal(world, p) === null);
    expect(effigyReach([site, ...land])[0]).toBeGreaterThan(0.5);
  });

  it('takes what ground there is, and says so when there is none', () => {
    const real = worldOf(3, 16);
    const steep: World = { ...real, slopeAt: () => EFFIGY_MAX_SLOPE };
    const p = findStartSite(steep);
    expect(p && groundRefusal(steep, p)).toBeNull();
    expect(p).not.toBeNull();
    // Only a place no candidate stands on ranks: the poles.
    const poles: World = {
      ...real,
      standingWaterAt: (_x, y) => (Math.abs(y) > 0.98 ? 'none' : 'ocean'),
      slopeAt: () => 0,
    };
    expect(Math.abs(findStartSite(poles)?.y ?? 0)).toBeGreaterThan(0.98);
    expect(findStartSite({ ...real, standingWaterAt: () => 'ocean' })).toBeNull();
  });
});

describe('World.standingWaterAt', () => {
  it('is the water at the point: banks in lake and river cells are dry', () => {
    const world = worldOf('deity', 48);
    const { grid, data } = world.view;
    const counts = { dryBank: 0, lake: 0, river: 0, ocean: 0, none: 0 };
    for (let c = 0; c < grid.cellCount; c++) {
      const [x, y, z] = grid.centers.subarray(3 * c, 3 * c + 3) as unknown as [
        number,
        number,
        number,
      ];
      const l = Math.hypot(x, y, z);
      const q = [x / l, y / l, z / l] as const;
      const water = world.standingWaterAt(...q);
      counts[water]++;
      if (water === 'ocean') expect(world.elevationM(...q)).toBeLessThan(0);
      if (water === 'none') {
        expect(world.elevationM(...q)).toBeGreaterThanOrEqual(0);
        if ((data.fields.lakeId[c] as number) >= 0 || data.fields.river[c] === 1) counts.dryBank++;
      }
    }
    for (const n of Object.values(counts)) expect(n).toBeGreaterThan(0);
    // Without the detailed terrain it is the cell's water.
    const coarse = createWorld(world.view);
    expect(coarse.standingWaterAt(0.6, 0, 0.8)).toBe(coarse.waterAt(0.6, 0, 0.8));
  });
});

describe('effigyReach', () => {
  const at = (rad: number) => ({ x: Math.sin(rad), y: 0, z: Math.cos(rad) });
  it('is the share of the points a chain of effigies gets to', () => {
    const hop = effigyRevealRadius(1) * 0.9;
    // Three in a row, a gap wider than a reveal, two more; the order does not matter.
    const chain = [at(0), at(hop), at(2 * hop)];
    const across = [at(2), at(2 + hop)];
    expect(effigyReach([...chain, ...across])).toEqual([0.6, 0.6, 0.6, 0.4, 0.4]);
    expect(effigyReach([at(2 * hop), at(2), at(0), at(2 + hop), at(hop)])).toEqual([
      0.6, 0.4, 0.6, 0.4, 0.6,
    ]);
    expect(effigyReach([])).toEqual([]);
  });
});
