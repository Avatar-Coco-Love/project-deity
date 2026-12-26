/** Deposits and fish stocks (M5-01) on two planets as the app makes them (n = 128). */
import { beforeAll, describe, expect, it } from 'vitest';
import { PLANET_RADIUS_M, elevationToMetres } from '../../src/shared/scale';
import { Guild, SPECIES, buildHabitat, wildlifePlanetInputs } from '../../src/sim/wildlife';
import { Biome } from '../../src/world/biomes';
import { createCellSlope } from '../../src/world/cellSlope';
import { fishOverlayField } from '../../src/world/fish';
import {
  DEPOSITS,
  DEPOSIT_NAMES,
  DepositType,
  Landform,
  type PlanetData,
  type PlanetView,
  createPlanetView,
  depositTonnes,
} from '../../src/world/planet';
import { distanceToOcean } from '../../src/world/planet/climate/continentality';
import { createPlanetGrid, parentCells } from '../../src/world/planetGrid';
import { type World, createWorld } from '../../src/world/worldQuery';
import { sharedPlanet } from '../support/sharedPlanet';
import { fastExpect } from '../support/fastExpect';

const SEEDS = ['deity', 'atlas'] as const;
const KM2 = (PLANET_RADIUS_M / 1000) ** 2;
const { Stone, Clay, Salt, Iron, Copper, Tin } = DepositType;

interface Planet {
  data: PlanetData;
  view: PlanetView;
  world: World;
  /** Cells of dry land. */
  land: number[];
}
const planets = new Map<string, Planet>();
beforeAll(() => {
  for (const seed of SEEDS) {
    const data = sharedPlanet(seed, 128);
    const view = createPlanetView(data);
    const { elevation, lakeId } = data.fields;
    const land = Array.from(elevation.keys()).filter(
      (c) => (elevation[c] as number) >= 0 && (lakeId[c] as number) < 0,
    );
    planets.set(seed, { data, view, world: createWorld(view), land });
  }
}, 30_000);

const centre = ({ grid }: PlanetView, c: number) =>
  [grid.centers[3 * c], grid.centers[3 * c + 1], grid.centers[3 * c + 2]] as [
    number,
    number,
    number,
  ];
/** Metres from every cell to the nearest one that passes. */
const distanceTo = ({ view: { grid } }: Planet, is: (c: number) => boolean): Float64Array =>
  distanceToOcean(
    grid,
    Uint8Array.from({ length: grid.cellCount }, (_, c) => (is(c) ? 1 : 0)),
    PLANET_RADIUS_M,
  );
const mean = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0) / list.length;
const share = <T>(list: readonly T[], is: (t: T) => boolean): number =>
  list.filter(is).length / list.length;

describe.each(SEEDS)('deposits of %s', (seed) => {
  const planet = (): Planet => planets.get(seed) as Planet;
  const cellsOf = (...types: number[]): number[] =>
    planet().land.filter((c) => types.includes(planet().data.fields.deposit[c] as number));

  it('lie on dry land off the ice caps, each with an amount', () => {
    const { deposit, depositRichness, elevation, lakeId, biome } = planet().data.fields;
    for (let c = 0; c < deposit.length; c++) {
      const some = deposit[c] !== 0;
      fastExpect((depositRichness[c] as number) > 0).toBe(some);
      if (!some) continue;
      fastExpect(elevation[c]).toBeGreaterThanOrEqual(0);
      fastExpect(lakeId[c]).toBe(-1);
      expect(biome[c]).not.toBe(Biome.Snow);
    }
  });

  it('are plentiful as stone and clay, rare as ore', () => {
    const { land } = planet();
    const part = (t: number): number => cellsOf(t).length / land.length;
    const within = (t: number, lo: number, hi: number): void => {
      expect(part(t), DEPOSIT_NAMES[t]).toBeGreaterThan(lo);
      expect(part(t), DEPOSIT_NAMES[t]).toBeLessThan(hi);
    };
    within(Stone, 0.18, 0.28);
    within(Clay, 0.045, 0.09);
    within(Salt, 0.008, 0.05);
    within(Iron, 0.006, 0.011);
    within(Copper, 0.0035, 0.007);
    within(Tin, 0.0008, 0.002);
  });

  it('put stone or clay near all good land, and metal a journey away', () => {
    const p = planet();
    const { deposit } = p.data.fields;
    const good = p.land.filter((c) => p.world.fertilityAt(...centre(p.view, c)) > 0.3);
    expect(good.length).toBeGreaterThan(10_000);
    const builds = distanceTo(p, (c) => deposit[c] === Stone || deposit[c] === Clay);
    expect(share(good, (c) => (builds[c] as number) <= 300)).toBeGreaterThan(0.95);
    expect(share(good, (c) => (builds[c] as number) <= 600)).toBeGreaterThan(0.99);
    const ore = distanceTo(p, (c) => (deposit[c] as number) >= Iron);
    expect(share(good, (c) => (ore[c] as number) <= 300)).toBeLessThan(0.2);
    expect(share(good, (c) => (ore[c] as number) <= 3500)).toBeGreaterThan(0.9);
  });

  it('follow the land and its water', () => {
    const p = planet();
    const f = p.data.fields;
    const slope = createCellSlope(p.view.grid, f.elevation);
    const flat = mean(p.land.map(slope));
    expect(mean(cellsOf(Stone).map(slope))).toBeGreaterThan(1.5 * flat);
    expect(mean(cellsOf(Clay).map(slope))).toBeLessThan(0.7 * flat);
    const wet = distanceTo(
      p,
      (c) => f.river[c] === 1 || (f.lakeId[c] as number) >= 0 || (f.elevation[c] as number) < 0,
    );
    for (const c of cellsOf(Clay)) expect(wet[c]).toBeLessThan(150);
    for (const c of cellsOf(Salt)) {
      expect(f.precipitationAnnual[c]).toBeLessThan(260);
      expect(
        Math.max(f.temperatureSummer[c] as number, f.temperatureWinter[c] as number),
      ).toBeGreaterThan(10);
      expect(elevationToMetres(f.elevation[c] as number)).toBeGreaterThanOrEqual(0);
    }
  });

  it('have ores in veins along the plate boundaries, by the kind of range', () => {
    const p = planet();
    const f = p.data.fields;
    const near = (...forms: number[]) =>
      distanceTo(p, (c) => forms.includes(f.landform[c] as number));
    // Veins are laid within 700 m of the boundary, as the crow flies; the grid path is longer.
    const arcs = near(Landform.CoastalRange, Landform.IslandArc, Landform.Rift);
    expect(share(cellsOf(Copper), (c) => (arcs[c] as number) < 900)).toBeGreaterThan(0.8);
    const folds = near(Landform.Collision);
    expect(share(cellsOf(Tin), (c) => (folds[c] as number) < 900)).toBeGreaterThan(0.6);
    // In groups, not strewn: next to nearly every ore cell is another of the same ore.
    const { neighbours } = p.view.grid;
    for (const t of [Iron, Copper, Tin]) {
      const joined = share(cellsOf(t), (c) =>
        neighbours.subarray(8 * c, 8 * c + 8).some((m) => m >= 0 && f.deposit[m] === t),
      );
      expect(joined, DEPOSIT_NAMES[t]).toBeGreaterThan(0.95);
    }
  });

  it('are told by the world queries, in tonnes', () => {
    const p = planet();
    for (const t of [Stone, Clay, Salt, Iron, Copper, Tin]) {
      const c = cellsOf(t).find((k) => p.data.fields.river[k] === 0) as number;
      const at = centre(p.view, c);
      const d = p.world.depositAt(...at);
      const [least, most] = DEPOSITS[t]?.tonnes as readonly [number, number];
      expect(d?.type).toBe(t);
      expect(d?.tonnes).toBeGreaterThanOrEqual(least);
      expect(d?.tonnes).toBeLessThanOrEqual(most + 1e-6);
      expect(p.world.sample(...at).deposit).toEqual(d);
      expect(p.world.fishAt(...at)).toBeNull();
    }
    const none = p.land.find((k) => p.data.fields.deposit[k] === 0) as number;
    expect(p.world.depositAt(...centre(p.view, none))).toBeNull();
  });
});

describe('depositTonnes', () => {
  it('runs from the poorest to the richest amount', () => {
    for (const [type, d] of DEPOSITS.entries()) {
      if (!d) continue;
      expect(depositTonnes(type, 1)).toBeCloseTo(d.tonnes[0], 6);
      expect(depositTonnes(type, 255)).toBeCloseTo(d.tonnes[1], 6);
      expect(depositTonnes(type, 100)).toBeGreaterThan(depositTonnes(type, 99));
      expect(depositTonnes(type, 0)).toBe(0);
    }
    expect(depositTonnes(DepositType.None, 9)).toBe(0);
  });
});

describe.each(SEEDS)('fish of %s', (seed) => {
  const planet = (): Planet => planets.get(seed) as Planet;

  it('are those the wildlife of a region can grow to, in every region', () => {
    const { data, view, world } = planet();
    const regions = createPlanetGrid(32);
    const habitat = buildHabitat(wildlifePlanetInputs(data.gridN, data.fields), regions, SPECIES);
    const expected = new Float64Array(regions.cellCount);
    SPECIES.forEach((s, id) => {
      if (s.guild !== Guild.Fish) return;
      const h = habitat.bySpecies[id];
      h?.regions.forEach((r, i) => {
        for (const capacity of h.capacity) {
          expected[r] = (expected[r] as number) + (s.bodyKg * (capacity[i] as number)) / 4;
        }
      });
    });
    const held = new Float64Array(regions.cellCount);
    parentCells(data.gridN, 32).forEach((r, c) => {
      const area = (view.grid.areas[c] as number) * KM2;
      held[r] = (held[r] as number) + world.fishStocks.kgPerKm2(c) * area;
    });
    // The habitat counts all cells of a region as equally large, and drops traces.
    for (let r = 0; r < held.length; r++) {
      const e = expected[r] as number;
      fastExpect(Math.abs((held[r] as number) - e)).toBeLessThanOrEqual(0.05 * e + 0.02);
    }
    expect(mean([...held])).toBeGreaterThan(5);
  });

  it('are counted by whole lakes and by region at sea and in rivers', () => {
    const { data, view, world } = planet();
    const f = data.fields;
    const inWater = new Map<number, { kg: number; area: number; cell: number }>();
    for (let c = 0; c < view.grid.cellCount; c++) {
      const w = world.fishStocks.waterOf(c);
      const wet =
        (f.lakeId[c] as number) >= 0 || (f.elevation[c] as number) < 0 || f.river[c] === 1;
      fastExpect(w >= 0).toBe(wet);
      if (!wet) {
        fastExpect(world.fishStocks.kgPerKm2(c)).toBe(0);
        continue;
      }
      const area = (view.grid.areas[c] as number) * KM2;
      const sum = inWater.get(w) ?? { kg: 0, area: 0, cell: c };
      sum.kg += world.fishStocks.kgPerKm2(c) * area;
      sum.area += area;
      inWater.set(w, sum);
    }
    const lakes = new Set([...f.lakeId].filter((l) => l >= 0)).size;
    let seen = 0;
    for (const { kg, area, cell } of inWater.values()) {
      const stock = world.fishStocks.stockOf(cell);
      expect(stock.stockKg).toBeCloseTo(kg, 6);
      expect(stock.areaKm2).toBeCloseTo(area, 9);
      if ((f.lakeId[cell] as number) < 0) continue;
      seen++;
      expect(world.fishAt(...centre(view, cell))).toEqual({
        water: 'lake',
        kgPerKm2: world.fishStocks.kgPerKm2(cell),
        ...stock,
      });
    }
    expect(seen).toBe(lakes);
    expect(lakes).toBeGreaterThan(3);
  });

  it('reach the drawn shore on the overlay, and no farther', () => {
    const { data, view, world } = planet();
    const field = fishOverlayField(view.grid, world.fishStocks);
    const wet = distanceTo(planet(), (c) => world.fishStocks.waterOf(c) >= 0);
    let onShore = 0;
    for (let c = 0; c < field.length; c++) {
      if (wet[c] === 0) fastExpect(field[c]).toBe(Math.fround(world.fishStocks.kgPerKm2(c)));
      else if ((wet[c] as number) > 250) fastExpect(field[c]).toBe(0);
      else if ((field[c] as number) > 0) onShore++;
    }
    expect(onShore).toBeGreaterThan(1000);
    expect(data.cellCount).toBe(field.length);
  });
});

describe('fish at a point', () => {
  it('uses the water next door where the drawn shore crosses the cells', () => {
    const { view } = planets.get('deity') as Planet;
    const { elevation, lakeId } = view.data.fields;
    const { neighbours } = view.grid;
    // A dry cell with a sea neighbour, on a terrain that is under water everywhere.
    const shore = Array.from(elevation.keys()).find(
      (c) =>
        (elevation[c] as number) >= 0 &&
        (lakeId[c] as number) < 0 &&
        neighbours.subarray(8 * c, 8 * c + 8).some((m) => m >= 0 && (elevation[m] as number) < 0),
    ) as number;
    const sunk = createWorld(view, { terrain: { elevationAt: () => -0.01 } as never });
    const fish = sunk.fishAt(...centre(view, shore));
    expect(fish?.water).toBe('ocean');
    expect(fish?.areaKm2).toBeGreaterThan(0);
    expect(sunk.depositAt(...centre(view, shore))).toBeNull();
  });
});
