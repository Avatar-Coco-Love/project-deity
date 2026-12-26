import { describe, expect, it } from 'vitest';
import { localPlane } from '../../../src/shared/localPlane';
import { hashToUnit } from '../../../src/shared/rng';
import type { EntityId, SurfacePoint } from '../../../src/shared/types';
import {
  LAYOUT_PARAMS,
  type LayoutWorld,
  type VillageLayout,
  findSite,
  findStartSite,
  layoutVillage,
  metresBetween,
} from '../../../src/sim';
import { createPlanetView } from '../../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../../src/world/planetTerrain';
import { createTerrain } from '../../../src/world/terrain';
import { createWorld } from '../../../src/world/worldQuery';
import { sharedPlanet } from '../../support/sharedPlanet';

const home: SurfacePoint = { x: 0, y: 0, z: 1 };
const plane = localPlane(home);
const houses = (count: number) => Array.from({ length: count }, (_, i) => (3 * i + 2) as EntityId);

/** Land by metres east and north of the home. */
const land = (
  height: (e: number, n: number) => number = () => 0,
  wet: (e: number, n: number) => boolean = () => false,
): LayoutWorld => {
  const flat = (x: number, y: number, z: number): [number, number] => {
    const out: [number, number] = [0, 0];
    plane.locate({ x, y, z }, out);
    return out;
  };
  return {
    elevationM: (x, y, z) => height(...flat(x, y, z)),
    standingWaterAt: (x, y, z) => (wet(...flat(x, y, z)) ? 'river' : 'none'),
  };
};

/** Every rule for one village; `steepest`: height across a foot that may not be exceeded. */
function check(l: VillageLayout, world: LayoutWorld, steepest: number): void {
  const all = [{ at: l.fire, radiusM: l.fireRadiusM }, ...(l.store ? [l.store] : []), ...l.huts];
  for (const [i, a] of all.entries()) {
    expect(metresBetween(a.at, l.home) + a.radiusM).toBeLessThan(35);
    for (const b of all.slice(0, i)) {
      expect(metresBetween(a.at, b.at)).toBeGreaterThan(a.radiusM + b.radiusM + 2.5);
    }
    const under = localPlane(a.at);
    const heights: number[] = [];
    for (let k = 0; k < 12; k++) {
      const angle = (Math.PI / 6) * k;
      for (const r of [0, 0.5, 0.95]) {
        const p = under.at(r * a.radiusM * Math.cos(angle), r * a.radiusM * Math.sin(angle));
        expect(world.standingWaterAt(p.x, p.y, p.z)).toBe('none');
        heights.push(world.elevationM(p.x, p.y, p.z));
      }
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(steepest);
  }
  for (const h of l.huts) {
    // The door looks at the fire, and one can stand in front of it.
    expect(metresBetween(h.door, l.fire)).toBeLessThan(metresBetween(h.at, l.fire) - h.radiusM);
    for (const b of all) expect(metresBetween(h.door, b.at)).toBeGreaterThan(b.radiusM + 0.5);
    expect(metresBetween(h.inside, h.at)).toBeLessThan(LAYOUT_PARAMS.hutM * LAYOUT_PARAMS.scale);
  }
}

describe('the layout of a settlement', () => {
  it('has a hut per house, a store and a fire, always in the same places', () => {
    for (const count of [1, 3, 5, 9, 13]) {
      const world = land();
      const request = { world, settlement: 1 as EntityId, home, houses: houses(count) };
      const l = layoutVillage(request);
      expect(l.huts.flatMap((h) => h.houses)).toEqual(houses(count));
      expect(l.store).not.toBeNull();
      expect(metresBetween(l.fire, home)).toBeLessThan(0.01);
      check(l, world, 1);
      expect(layoutVillage(request)).toEqual(l);
    }
  });

  it('has room for every house, also when there are more than huts', () => {
    const world = land();
    const l = layoutVillage({ world, settlement: 1 as EntityId, home, houses: houses(30) });
    expect(l.huts).toHaveLength(LAYOUT_PARAMS.maxHuts);
    expect(l.huts.flatMap((h) => h.houses).sort((a, b) => a - b)).toEqual(houses(30));
    const none = layoutVillage({ world, settlement: 1 as EntityId, home, houses: [] });
    expect(none.huts).toEqual([]);
  });

  it('keeps off a pond and steep ground, which the god may have made', () => {
    const wet = (e: number, n: number): boolean => Math.hypot(e - 14, n) < 6;
    const cliff = (e: number): number => Math.min(12, Math.max(0, -10 - e) * 1.5);
    const world = land(cliff, wet);
    const l = layoutVillage({ world, settlement: 1 as EntityId, home, houses: houses(4) });
    expect(l.huts).toHaveLength(4);
    check(l, world, 4);
    // Nowhere to build: the people have a fire.
    const lake = land(undefined, (e, n) => Math.hypot(e, n) > 3);
    const bare = layoutVillage({ world: lake, settlement: 1 as EntityId, home, houses: houses(4) });
    expect(bare.huts).toEqual([]);
    expect(bare.store).toBeNull();
  });

  it('differs from place to place', () => {
    const l = (settlement: number) =>
      layoutVillage({ world: land(), settlement: settlement as EntityId, home, houses: houses(4) });
    expect(l(1).huts[0]?.at).not.toEqual(l(2).huts[0]?.at);
  });

  it('is sound on many sites of a real planet', () => {
    const view = createPlanetView(sharedPlanet('deity', 48));
    const base = createTerrain('deity');
    const detail = planetDetailFor(view.grid, view.data.fields as never, base, 'deity');
    if (!detail) throw new Error('no detail');
    const world = createWorld(view, { terrain: createPlanetTerrain(base, detail) });
    const first = findStartSite(world);
    if (!first) throw new Error('no site');
    let sites = 0;
    let huts = 0;
    for (let k = 0; k < 120 && sites < 40; k++) {
      const near = localPlane(first).at(
        4000 * (hashToUnit(k, 1) - 0.5),
        4000 * (hashToUnit(k, 2) - 0.5),
      );
      const site = findSite({ world, isRevealed: () => true, effigies: [near], homes: [] }, near);
      if (!site) continue;
      sites++;
      const count = 3 + (k % 11);
      const l = layoutVillage({
        world,
        settlement: 1 as EntityId,
        home: site,
        houses: houses(count),
      });
      check(l, world, 4);
      expect(l.store).not.toBeNull();
      expect(l.huts.length).toBeGreaterThanOrEqual(Math.min(count, 7));
      huts += l.huts.length / count;
    }
    expect(sites).toBeGreaterThan(25);
    expect(huts / sites).toBeGreaterThan(0.95);
  });
});
