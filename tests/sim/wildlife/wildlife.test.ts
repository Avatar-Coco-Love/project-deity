import { describe, expect, it } from 'vitest';
import {
  Guild,
  LAKE_OPEN_C,
  MAX_HERDS,
  MAX_MOBILITY,
  SEA_OPEN_C,
  SPECIES,
  WILDLIFE_PLANET_FIELDS,
  buildHabitat,
  createInProcessWildlife,
  createMigrationWork,
  createPopulations,
  createWildlifeModel,
  populationStepYears,
  exchangesFor,
  growLogistic,
  herdPoses,
  herdSnapshotOf,
  migrate,
  nearestHerd,
  populationsOf,
  speciesId,
  travelMps,
  wildlifeAt,
  wildlifeDensityAt,
  wildlifeOverlayChoices,
  wildlifeOverlayField,
  type SpeciesHabitat,
  type SpeciesInfo,
  type WildlifeModel,
} from '../../../src/sim/wildlife';
import { createSim } from '../../../src/sim';
import { Biome } from '../../../src/world/biomes';
import { NEIGHBOUR_DI, NEIGHBOUR_DJ, createPlanetGrid } from '../../../src/world/planetGrid';
import {
  STEPS_PER_YEAR,
  TEST_PARAMS,
  modelOf,
  planetInputs,
  run,
  syntheticInputs,
  total,
} from './helpers';

const synthetic = syntheticInputs();
const deity = planetInputs('deity');
const planetGrid = createPlanetGrid(32);

const state = (m: WildlifeModel) => ({ populations: populationsOf(m), herds: herdSnapshotOf(m) });
type Triple = [number, number, number];
const id = (key: string): number => {
  const i = speciesId(key);
  expect(i).toBeGreaterThanOrEqual(0);
  return i;
};

describe('species registry', () => {
  it('has unique keys, every guild, and is checked when the habitat is built', () => {
    expect(new Set(SPECIES.map((s) => s.key)).size).toBe(SPECIES.length);
    for (const g of Object.values(Guild)) expect(SPECIES.some((s) => s.guild === g)).toBe(true);
    const grid = createPlanetGrid(16);
    const wolf = SPECIES[id('wolf')] as SpeciesInfo;
    expect(() => buildHabitat(synthetic, grid, [wolf])).toThrow(/prey 'deer'/);
    const deer = SPECIES[id('deer')] as SpeciesInfo;
    for (const roamM of [0, 9000, 2000]) {
      // 2 km in a season is more than a deer walks at 0.8 m/s.
      expect(() => buildHabitat(synthetic, grid, [{ ...deer, roamM }])).toThrow(/roamM/);
    }
  });

  it('takes a new species as one more entry', () => {
    const deer = SPECIES[id('deer')] as SpeciesInfo;
    const zebra = { ...deer, key: 'zebra', biomes: { [Biome.Savanna]: 1 } };
    const m = createWildlifeModel({
      seed: 1,
      planet: synthetic,
      startStep: 0,
      params: TEST_PARAMS,
      species: [...SPECIES, zebra],
    });
    expect(total(m, SPECIES.length)).toBeGreaterThan(10);
    expect(m.herds().some((h) => h.species === SPECIES.length)).toBe(true);
  });
});

describe('population rules', () => {
  it('growth stays between the hunger limit and the capacity for any step length', () => {
    for (const years of [0.01, 1, 100]) {
      const g = Math.exp(1.5 * years);
      const survival = Math.exp(-2 * years);
      for (const n of [0, 1e-3, 5, 50, 5000]) {
        for (const k of [0, 1, 50]) {
          const v = growLogistic(n, k, g, survival);
          expect(v).toBeGreaterThanOrEqual(n * survival);
          expect(v).toBeLessThanOrEqual(Math.max(n, k) * (1 + 1e-12));
        }
      }
    }
  });

  it('migration keeps the total and settles in proportion to the attraction', () => {
    // A row of three regions: 0 - 1 - 2 (slot 0 east, slot 4 west).
    const nbr = new Int32Array(24).fill(-1);
    nbr[0] = 1;
    nbr[8] = 2;
    nbr[8 + 4] = 0;
    nbr[16 + 4] = 1;
    const row = { count: 3, neighbours: nbr } as unknown as SpeciesHabitat;
    for (const rounds of [1, 20]) {
      const n = Float64Array.of(70, 0, 0);
      for (let k = 0; k < 2000 / rounds; k++) {
        migrate(row, n, Float64Array.of(1, 2, 4), 0.15, rounds, createMigrationWork(3));
        expect(Math.min(...n)).toBeGreaterThanOrEqual(0);
        expect(n.reduce((a, b) => a + b, 0)).toBeCloseTo(70, 9);
      }
      expect([...n].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([10, 20, 40]);
    }
  });

  it('animals roam the same distance on any region grid and step length', () => {
    for (const [regionM, dt] of [
      [288, 1 / 128],
      [577, 1 / 128],
      [288, 1 / 32],
    ] as const) {
      const { rounds, mobility } = exchangesFor(4000, dt, regionM);
      expect(mobility).toBeLessThanOrEqual(MAX_MOBILITY);
      // On an open square lattice: start in one region, spread for a quarter year.
      const side = 81;
      const nbr = new Int32Array(8 * side * side).fill(-1);
      for (let c = 0; c < side * side; c++) {
        for (let k = 0; k < 8; k++) {
          const i = (c % side) + (NEIGHBOUR_DI[k] as number);
          const j = Math.floor(c / side) + (NEIGHBOUR_DJ[k] as number);
          if (i >= 0 && i < side && j >= 0 && j < side) nbr[8 * c + k] = j * side + i;
        }
      }
      const open = { count: side * side, neighbours: nbr } as unknown as SpeciesHabitat;
      const n = new Float64Array(side * side);
      n[(side * side - 1) / 2] = 1;
      const level = new Float64Array(n.length).fill(1);
      migrate(open, n, level, mobility, Math.round(rounds / dt / 4), createMigrationWork(n.length));
      let square = 0;
      n.forEach((v, c) => {
        const x = (c % side) - (side - 1) / 2;
        const y = Math.floor(c / side) - (side - 1) / 2;
        square += v * (x * x + y * y) * regionM * regionM;
      });
      expect(Math.sqrt(square) / 4000).toBeCloseTo(1, 1);
    }
  });

  it('hunting takes prey', () => {
    const grid = createPlanetGrid(8);
    const dt = populationStepYears(TEST_PARAMS);
    const deer = SPECIES[id('deer')] as SpeciesInfo;
    const wolf = { ...(SPECIES[id('wolf')] as SpeciesInfo), prey: ['deer'] };
    const habitat = buildHabitat(deity, grid, [deer, wolf]);
    const deerAfter = (predationPerYear: number): number => {
      const p = createPopulations(habitat, { ...TEST_PARAMS, predationPerYear }, dt, 0, () => 1);
      for (let k = 1; k <= 1 / dt; k++) p.step(k * dt);
      return (p.counts[0] as Float64Array).reduce((a, b) => a + b, 0);
    };
    // About a third of the deer a year at most, partly made up for by growth.
    const share = deerAfter(0.35) / deerAfter(0);
    expect(share).toBeLessThan(0.95);
    expect(share).toBeGreaterThan(0.6);
  });

  it('dry land feeds fewer of the species that need water', () => {
    const grid = createPlanetGrid(8);
    const none = new Float32Array(synthetic.elevation.length);
    const precipitation = [none, none, none, none] as const;
    const dry = { ...synthetic, precipitation, lakeId: new Int32Array(none.length).fill(-1) };
    const tapir = SPECIES[id('tapir')] as SpeciesInfo; // eats canopy: rain only waters it
    const planet = { ...dry, treeCover: none.slice().fill(0.5) };
    const capacity = (waterNeed: number): number =>
      (
        buildHabitat(planet, grid, [{ ...tapir, waterNeed }]).bySpecies[0] as SpeciesHabitat
      ).capacity[1].reduce((a, b) => a + b, 0);
    expect(capacity(0)).toBeGreaterThan(1);
    expect(capacity(0.6) / capacity(0)).toBeCloseTo(0.4, 5);
    expect(capacity(1)).toBe(0);
  });

  it('only migratory species are drawn to the habitat of the season', () => {
    const bison = SPECIES[id('bison')] as SpeciesInfo;
    const draw = (migratory: boolean) =>
      (
        buildHabitat(synthetic, createPlanetGrid(16), [{ ...bison, migratory }])
          .bySpecies[0] as SpeciesHabitat
      ).attraction;
    expect(draw(true)[1]).not.toEqual(draw(true)[3]);
    expect(draw(false)[1]).toEqual(draw(false)[3]);
  });

  it('species of one guild share the food where they overlap', () => {
    const grid = createPlanetGrid(8);
    const deer = SPECIES[id('deer')] as SpeciesInfo;
    const capacity = (...species: SpeciesInfo[]): number =>
      (buildHabitat(synthetic, grid, species).bySpecies[0] as SpeciesHabitat).capacity[1].reduce(
        (a, b) => a + b,
        0,
      );
    const grazer = { ...deer, biomes: { [Biome.Grassland]: 1 } };
    const alone = capacity(grazer);
    expect(alone).toBeGreaterThan(1);
    expect(capacity(grazer, { ...grazer, key: 'twin' }) / alone).toBeCloseTo(0.5, 5);
    // Another food, or another guild, does not compete.
    expect(capacity(grazer, { ...grazer, key: 'browser', food: 'canopy' })).toBe(alone);
    expect(capacity(grazer, { ...grazer, key: 'bird', guild: Guild.Bird })).toBe(alone);
  });
});

describe('determinism', () => {
  it('same seed and tick give the same state however the ticks are batched', () => {
    const until = 150;
    const start = STEPS_PER_YEAR / 4;
    const direct = modelOf(deity);
    run(direct, until);
    const end = (start + until) * TEST_PARAMS.stepTicks;
    for (const batch of [100, 777, 15_000]) {
      const m = modelOf(deity);
      const system = createInProcessWildlife(m);
      for (let t = start * TEST_PARAMS.stepTicks; t < end; t += batch) {
        system.advanceTo(t);
        if (batch === 777) system.getView(); // reading must not matter
      }
      system.advanceTo(end);
      expect(m.step).toBe(start + until);
      expect(state(m)).toEqual(state(direct));
    }
    const other = modelOf(deity, 'other');
    run(other, until);
    expect(state(other)).not.toEqual(state(direct));
  });

  it('the sim exposes the wildlife in its view, the same at any time speed', () => {
    const at = (speed: 1 | 100) => {
      const wildlife = createInProcessWildlife(modelOf(synthetic, 'deity', 0));
      const sim = createSim({ startTick: 0, timeSpeed: speed, wildlife });
      const first = sim.getView();
      expect(first.wildlife?.current.step).toBe(0);
      expect(sim.getView()).toBe(first);
      for (let t = 0; t < 1250; t++) sim.tick();
      return sim.getView().wildlife;
    };
    const view = at(1);
    expect(view?.current.step).toBe(12);
    expect(at(100)?.current).toEqual(view?.current);
    expect(createSim().getView().wildlife).toBeNull();
  });
});

describe('herds', () => {
  const inWrongPlace = (m: WildlifeModel, planet = deity): string[] => {
    const f = (m.tick / 76_800) % 1;
    const s = f * 4;
    const out: string[] = [];
    for (const h of m.herds()) {
      const { medium, key } = SPECIES[h.species] as SpeciesInfo;
      if (medium === 'air') continue;
      const c = planetGrid.cellOf(h.x, h.y, h.z);
      const lake = (planet.lakeId[c] as number) >= 0;
      const e = planetGrid.sampleField(planet.elevation, h.x, h.y, h.z);
      const biome = planet.biome[c];
      const k = Math.floor(s) % 4;
      const t = (i: number): number => (planet.temperature[i % 4] as Float32Array)[c] as number;
      const tempC = t(k) * (1 - (s % 1)) + t(k + 1) * (s % 1);
      const ok =
        medium === 'land'
          ? !lake && e > 0 && biome !== Biome.Snow
          : medium === 'lake'
            ? lake && tempC > LAKE_OPEN_C - 1.5
            : !lake && e < 0 && biome !== Biome.SeaIce && tempC > SEA_OPEN_C - 1.5;
      if (!ok) out.push(`${key} ${h.id} at step ${m.step}`);
    }
    return out;
  };

  it('land animals avoid water and ice, fish avoid land and ice, all year', () => {
    for (const planet of [deity, synthetic]) {
      const m = modelOf(planet);
      const moved = new Map<number, number>();
      for (const h of m.herds()) moved.set(h.id, h.x);
      for (let k = 0; k < STEPS_PER_YEAR; k++) {
        m.advance();
        if (k % 5 === 0) expect(inWrongPlace(m, planet)).toEqual([]);
      }
      const kept = m.herds().filter((h) => moved.has(h.id));
      expect(kept.length).toBeGreaterThan(5);
      expect(kept.filter((h) => h.x !== moved.get(h.id)).length / kept.length).toBeGreaterThan(0.9);
    }
  });

  it('add up to the region numbers and stay bounded in number and size', () => {
    const m = modelOf(deity);
    for (let round = 0; round < 20; round++) {
      run(m, 19);
      const herds = m.herds();
      expect(herds.length).toBeLessThanOrEqual(MAX_HERDS);
      SPECIES.forEach((s, sp) => {
        const own = herds.filter((h) => h.species === sp);
        const sum = own.reduce((a, h) => a + h.size, 0);
        const all = total(m, sp);
        expect(sum + m.scattered(sp)).toBeCloseTo(all, 6);
        expect(own.length).toBeLessThanOrEqual(s.maxGroups);
        for (const h of own) expect(h.size).toBeGreaterThanOrEqual(0.5 * s.group[0]);
      });
    }
  });

  it('move no faster than their species, and interpolate between snapshots', () => {
    const m = modelOf(deity);
    const system = createInProcessWildlife(m);
    system.getView();
    m.advance();
    const view = system.getView();
    if (!view) throw new Error('no view');
    const { previous, current } = view;
    expect(current.tick - previous.tick).toBe(TEST_PARAMS.stepTicks);
    const at = (tick: number) => herdPoses(view, tick);
    const a = at(current.tick);
    const mid = at(current.tick + 50);
    const b = at(current.tick + 100);
    expect(b.length).toBe(current.herds.count);
    b.forEach((p, i) => {
      const from = a[i] as (typeof a)[number];
      const half = mid[i] as (typeof a)[number];
      expect(from.id).toBe(p.id);
      const metres = (q: typeof p): number =>
        Math.hypot(q.x - from.x, q.y - from.y, q.z - from.z) * 6371;
      const speed = travelMps(SPECIES[p.species] as SpeciesInfo);
      expect(metres(p)).toBeLessThanOrEqual(speed * 10 * 1.02 + 0.01);
      expect(metres(half)).toBeCloseTo(metres(p) / 2, 1);
      expect(Math.abs(p.x * p.hx + p.y * p.hy + p.z * p.hz)).toBeLessThan(1e-3);
    });
  });
});

describe('migration', () => {
  it.each([16, 32])('follows the seasonal forage on a region grid of n = %i', (regionN) => {
    const params = { ...TEST_PARAMS, regionN };
    const m = createWildlifeModel({ seed: 'deity', planet: synthetic, startStep: 0, params });
    run(m, STEPS_PER_YEAR); // settle for a year
    const migrants = ['bison', 'reindeer', 'goose'];
    const latitudes = () =>
      migrants.map((key) => {
        const s = id(key);
        let sum = 0;
        let best = 0;
        let food = 0;
        const n = total(m, s);
        for (let r = 0; r < m.grid.cellCount; r++) {
          const lat = Math.asin(m.grid.centers[3 * r + 1] as number);
          sum += (m.population(s, r) / n) * lat;
          food += m.capacity(s, r);
          best += m.capacity(s, r) * lat;
        }
        const herds = m.herds().filter((h) => h.species === s);
        const size = herds.reduce((a, h) => a + h.size, 0);
        const herdLat = herds.reduce((a, h) => a + (h.size / size) * Math.asin(h.y), 0);
        return { animals: sum, forage: best / food, herds: herdLat };
      });
    run(m, 0.375 * STEPS_PER_YEAR); // late summer (year fraction 0.375)
    const summer = latitudes();
    run(m, 0.5 * STEPS_PER_YEAR); // late winter
    const winter = latitudes();
    migrants.forEach((key, i) => {
      const s = summer[i] as (typeof summer)[number];
      const w = winter[i] as (typeof winter)[number];
      expect(s.forage, key).toBeGreaterThan(w.forage);
      // At least 2 degrees (220 m) of travel, and no farther than the food moved.
      expect(s.animals - w.animals, key).toBeGreaterThan(0.035);
      expect(s.herds - w.herds, key).toBeGreaterThan(0.035);
      expect(s.animals - w.animals, key).toBeLessThan(1.5 * (s.forage - w.forage));
    });
  });
});

describe('long-run stability', () => {
  it.each(['deity', 'atlas', 7])(
    'populations stay bounded, without extinction, for 15 years: planet %s',
    (seed) => {
      const grid = createPlanetGrid(8);
      const dt = populationStepYears(TEST_PARAMS);
      const planet = seed === 'deity' ? deity : planetInputs(seed);
      const p = createPopulations(buildHabitat(planet, grid, SPECIES), TEST_PARAMS, dt, 0, () => 1);
      const sums = () => p.counts.map((n) => n.reduce((a, b) => a + b, 0));
      const start = sums();
      const years: number[][] = [];
      for (let k = 1; k <= 15 / dt; k++) {
        p.step((k * dt) % 1);
        if (k % (1 / dt) === 0) years.push(sums());
      }
      expect(years.length).toBe(15);
      SPECIES.forEach((s, i) => {
        const n0 = start[i] as number;
        if (n0 < s.group[0]) return; // no real habitat on this small grid
        for (const t of years) {
          expect(t[i], `${seed} ${s.key}`).toBeGreaterThan(0.1 * n0);
          expect(t[i], `${seed} ${s.key}`).toBeLessThan(5 * n0);
        }
        // Settled into a yearly cycle, not drifting.
        const drift = (years[14]?.[i] as number) / (years[9]?.[i] as number) - 1;
        expect(Math.abs(drift), `${seed} ${s.key}`).toBeLessThan(0.05);
      });
    },
  );

  it('recovers after a crash, and over-hunted regions refill from their neighbours', () => {
    const m = createWildlifeModel({ seed: 'deity', planet: deity, startStep: STEPS_PER_YEAR / 4 });
    run(m, STEPS_PER_YEAR / 8);
    const deer = id('deer');
    const before = total(m, deer);
    for (let r = 0; r < m.grid.cellCount; r++) m.adjust(deer, r, -0.95 * m.population(deer, r));
    expect(total(m, deer)).toBeCloseTo(0.05 * before, 6);
    run(m, STEPS_PER_YEAR);
    expect(total(m, deer)).toBeGreaterThan(2 * 0.05 * before);
    // The best-populated region with a herd in it.
    let best = -1;
    for (const h of m.herds()) {
      const r = m.grid.cellOf(h.x, h.y, h.z);
      if (h.species === deer && !(m.population(deer, r) <= m.population(deer, best))) best = r;
    }
    const sum = () => m.herds().reduce((a, h) => a + (h.species === deer ? h.size : 0), 0);
    const herdsBefore = sum();
    const taken = -m.adjust(deer, best, -1e9);
    expect(taken).toBeGreaterThan(0);
    expect(m.population(deer, best)).toBe(0);
    expect(herdsBefore - sum()).toBeCloseTo(taken, 9);
    run(m, 6 * TEST_PARAMS.populationEvery);
    expect(m.population(deer, best)).toBeGreaterThan(0.1 * taken);
    // No deer in the sea, whatever is asked for.
    const sea = deity.elevation.findIndex((e) => e < -0.5);
    const c = planetGrid.centers.subarray(3 * sea, 3 * sea + 3) as unknown as number[];
    const region = m.grid.cellOf(c[0] as number, c[1] as number, c[2] as number);
    expect(m.adjust(deer, region, 10)).toBe(0);
    // Close to 5 s with four suites at once on one machine.
  }, 30_000);
});

describe('queries, overlays and cost', () => {
  const m = modelOf(deity);
  const view = createInProcessWildlife(m).getView();
  if (!view) throw new Error('no view');

  it('densities are animals per km2 of the region; fish live in water only', () => {
    const wet = new Set<number>();
    for (let c = 0; c < planetGrid.cellCount; c++) {
      const [x, y, z] = planetGrid.centers.subarray(3 * c, 3 * c + 3) as unknown as Triple;
      if ((deity.elevation[c] as number) < 0) wet.add(view.grid.cellOf(x, y, z));
    }
    expect(wet.size).toBeLessThan(view.grid.cellCount);
    let deer = 0;
    const km2 = 6.371 ** 2;
    for (let r = 0; r < view.grid.cellCount; r++) {
      const [x, y, z] = view.grid.centers.subarray(3 * r, 3 * r + 3) as unknown as Triple;
      const d = wildlifeDensityAt(view, id('deer'), x, y, z);
      deer += d * (view.grid.areas[r] as number) * km2;
      const list = wildlifeAt(view, x, y, z);
      for (let i = 1; i < list.length; i++) {
        expect(list[i]?.perKm2).toBeLessThanOrEqual(list[i - 1]?.perKm2 as number);
      }
      if (!wet.has(r)) expect(wildlifeDensityAt(view, id('herring'), x, y, z)).toBe(0);
    }
    expect(deer).toBeCloseTo(total(m, id('deer')), 1);
    const h = view.current.herds;
    const p = [...h.positions.subarray(0, 3)] as unknown as Triple;
    expect(nearestHerd(view, ...p, m.tick, 1000)?.distanceM).toBeLessThan(1);
    expect(nearestHerd(view, ...p, m.tick, -1)).toBeNull();
  });
  it('offers one overlay per guild with finite fields', () => {
    const choices = wildlifeOverlayChoices();
    expect(choices.map((c) => c.label)).toEqual([
      'Wildlife: grazers',
      'Wildlife: predators',
      'Wildlife: birds',
      'Wildlife: fish',
    ]);
    for (const c of choices) {
      const field = wildlifeOverlayField(c.id, view, planetGrid);
      expect(field?.length).toBe(planetGrid.cellCount);
      const top = field?.reduce((a, b) => Math.max(a, b)) as number;
      expect(top).toBeGreaterThan(c.spec().min);
      expect(field?.every((v) => v >= 0)).toBe(true);
      expect(c.spec().units).toBe('per km²');
    }
    expect(wildlifeOverlayField('terrain', view, planetGrid)).toBeNull();
    expect(wildlifeOverlayField(choices[0]?.id ?? '', null, planetGrid)).toBeNull();
  });

  it('reads planet fields without changing them, and steps cheaply (smoke test)', () => {
    expect(WILDLIFE_PLANET_FIELDS.length).toBe(16);
    const before = deity.elevation.slice();
    const full = createWildlifeModel({
      seed: 1,
      planet: deity,
      startStep: 0, // default params: the app's region grid
    });
    const t0 = performance.now();
    run(full, 60);
    const ms = (performance.now() - t0) / 60;
    // ~1.3 ms per step locally; 10 steps/s at 100x. Generous for slow runners.
    expect(ms).toBeLessThan(15);
    expect(deity.elevation).toEqual(before);
  });
});
