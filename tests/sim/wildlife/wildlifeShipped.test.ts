/** Wildlife as the app runs it: planet grid 128, region grid 32, a generated planet. */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_WILDLIFE_PARAMS,
  type Medium,
  SHORE_MARGIN_M,
  SPECIES,
  type SpeciesHabitat,
  type SpeciesInfo,
  type WildlifeHabitat,
  type WildlifeModel,
  type WildlifePlanetInputs,
  buildHabitat,
  createNavigation,
  createWildlifeModel,
  wildlifePlanetInputs,
  travelMps,
} from '../../../src/sim/wildlife';
import { type Face, faceUvToSphere } from '../../../src/shared/cubeSphere';
import { PLANET_RADIUS_M, elevationToMetres } from '../../../src/shared/scale';
import { generatePlanet } from '../../../src/world/planet';
import { PlanetGrid } from '../../../src/world/planetGrid';
import { STEPS_PER_YEAR, total } from './helpers';

const DEG = 180 / Math.PI;
const SECONDS_PER_STEP = 10;

interface Season {
  /** Animals and capacity per active region, by species. */
  readonly animals: number[][];
  readonly food: number[][];
}

let planet: WildlifePlanetInputs;
let grid: PlanetGrid;
let model: WildlifeModel;
let habitat: WildlifeHabitat;
let summer: Season;
let winter: Season;
let startTotals: number[];
let endTotals: number[];
/** Groups alive from late summer to late winter: farthest from the start and path length, m. */
let journeys: { species: number; farM: number; pathM: number }[];
let ashore: string[];
/** Size-weighted squared distances (chords) of the migratory groups to the middle of the animals
 * nearest to them, and of those animals to that middle, by species. */
const spread = SPECIES.map(() => ({ group: 0, animals: 0 }));
/** Size and size x latitude (degrees) summed over the northern groups, by species, in an eighth of
 * a year around late summer and late winter. */
const herdSums = { summer: SPECIES.map(() => [0, 0]), winter: SPECIES.map(() => [0, 0]) };

const totals = (): number[] => SPECIES.map((_, s) => total(model, s));
const latitude = (region: number): number =>
  Math.asin(model.grid.centers[3 * region + 1] as number) * DEG;

function season(): Season {
  const read = (f: (s: number, r: number) => number): number[][] =>
    habitat.bySpecies.map((h, s) => Array.from(h.regions, (r) => f(s, r)));
  return {
    animals: read((s, r) => model.population(s, r)),
    food: read((s, r) => model.capacity(s, r)),
  };
}

/** Adds the present state to {@link spread}. */
function measureSpread(): void {
  const { centers } = model.grid;
  habitat.bySpecies.forEach((h, s) => {
    if (!SPECIES[s]?.migratory) return;
    const own = model.herds().filter((g) => g.species === s);
    const sums = own.map(() => ({ x: 0, y: 0, z: 0, n: 0 }));
    for (const r of h.regions) {
      const [x, y, z] = centers.subarray(3 * r, 3 * r + 3) as unknown as [number, number, number];
      let nearest = -1;
      let top = -2;
      own.forEach((g, i) => {
        const dot = g.x * x + g.y * y + g.z * z;
        if (dot > top) [top, nearest] = [dot, i];
      });
      const sum = sums[nearest];
      if (!sum) continue;
      const n = model.population(s, r);
      sum.x += n * x;
      sum.y += n * y;
      sum.z += n * z;
      sum.n += n;
    }
    const out = spread[s] as (typeof spread)[number];
    own.forEach((g, i) => {
      const { x, y, z, n } = sums[i] as (typeof sums)[number];
      const l = Math.hypot(x, y, z);
      if (!(l > 0)) return;
      out.group += 2 * g.size * (1 - (g.x * x + g.y * y + g.z * z) / l);
      out.animals += 2 * g.size * (1 - l / n);
    });
  });
}

/** Advances `steps`, noting every group on the wrong side of the shore. */
function walkOn(steps: number): void {
  for (let k = 0; k < steps; k++) {
    model.advance();
    const fraction = (model.step / STEPS_PER_YEAR) % 1;
    const near = (middle: number): boolean => Math.abs(fraction - middle) < 1 / 16;
    if (model.step % 24 === 0) measureSpread();
    const sums = near(0.375) ? herdSums.summer : near(0.875) ? herdSums.winter : null;
    for (const h of model.herds()) {
      const { medium, key } = SPECIES[h.species] as SpeciesInfo;
      const sum = sums?.[h.species] as [number, number] | undefined;
      if (sum && h.y > 0) {
        sum[0] += h.size;
        sum[1] += h.size * Math.asin(h.y) * DEG;
      }
      if (medium !== 'land' && medium !== 'sea') continue;
      const m = elevationToMetres(grid.sampleField(planet.elevation, h.x, h.y, h.z));
      if (medium === 'land' ? m <= 0 : m >= 0) ashore.push(`${key} at ${m.toFixed(1)} m`);
    }
  }
}

beforeAll(() => {
  const data = generatePlanet('kestrel');
  planet = wildlifePlanetInputs(data.gridN, data.fields);
  grid = PlanetGrid.fromBuffers(data.grid);
  model = createWildlifeModel({ seed: 'kestrel', planet, startStep: 0 });
  habitat = buildHabitat(planet, model.grid, SPECIES);
  ashore = [];
  startTotals = totals();
  walkOn(0.375 * STEPS_PER_YEAR); // late summer
  summer = season();
  const tracks = new Map(
    model.herds().map((h) => [h.id, { from: { ...h }, last: { ...h }, farM: 0, pathM: 0 }]),
  );
  const metres = (a: { x: number; y: number; z: number }, b: typeof a): number =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * PLANET_RADIUS_M;
  for (let k = 0; k < 0.5 * STEPS_PER_YEAR; k++) {
    walkOn(1);
    for (const h of model.herds()) {
      const t = tracks.get(h.id);
      if (!t) continue;
      t.pathM += metres(h, t.last);
      t.farM = Math.max(t.farM, metres(h, t.from));
      t.last = { ...h };
    }
  }
  winter = season(); // late winter
  const alive = new Set(model.herds().map((h) => h.id));
  journeys = [...tracks]
    .filter(([id]) => alive.has(id))
    .map(([, { from, farM, pathM }]) => ({ species: from.species, farM, pathM }));
  walkOn(0.125 * STEPS_PER_YEAR);
  endTotals = totals();
}, 60_000);

/**
 * Late summer minus late winter mean latitude (degrees, northern hemisphere) of the animals and of
 * the food they can reach: compared within each connected area, weighted by the animals there.
 */
function shifts(species: number): { animals: number; food: number } {
  const h = habitat.bySpecies[species] as SpeciesHabitat;
  const seen = new Uint8Array(h.count);
  const mean = (area: number[], w: number[]): number => {
    const sum = area.reduce((a, i) => a + (w[i] as number), 0);
    return area.reduce((a, i) => a + (w[i] as number) * latitude(h.regions[i] as number), 0) / sum;
  };
  const at = (s: Season, field: 'animals' | 'food'): number[] => s[field][species] as number[];
  let weight = 0;
  let animals = 0;
  let food = 0;
  for (let first = 0; first < h.count; first++) {
    if (seen[first] === 1) continue;
    const area = [first];
    seen[first] = 1;
    for (const i of area) {
      for (const j of h.neighbours.subarray(8 * i, 8 * i + 8)) {
        if (j < 0 || seen[j] === 1) continue;
        seen[j] = 1;
        area.push(j);
      }
    }
    const north = area.filter((i) => latitude(h.regions[i] as number) > 0);
    const shift = (field: 'animals' | 'food'): number =>
      mean(north, at(summer, field)) - mean(north, at(winter, field));
    const a = shift('animals');
    const f = shift('food');
    if (!Number.isFinite(a) || !Number.isFinite(f)) continue; // empty in one of the seasons
    const n = north.reduce((sum, i) => sum + (at(summer, 'animals')[i] as number), 0);
    weight += n;
    animals += n * a;
    food += n * f;
  }
  return { animals: animals / weight, food: food / weight };
}

describe('wildlife at the shipped resolution', () => {
  it('runs the app settings', () => {
    expect(planet.gridN).toBe(128);
    expect(model.params).toBe(DEFAULT_WILDLIFE_PARAMS);
    expect(model.params.regionN).toBe(32);
  });

  it('migratory species follow their food with the seasons, residents stay', () => {
    const ratios: number[] = [];
    SPECIES.forEach((s, i) => {
      if (s.food === 'prey') return; // follow the prey
      const { animals, food } = shifts(i);
      if (s.migratory) {
        // The food moves by at least a degree (110 m), and the animals by a good part of that.
        expect(food, s.key).toBeGreaterThan(1);
        expect(animals / food, s.key).toBeGreaterThan(1 / 3);
        expect(animals, s.key).toBeLessThan(food + 3);
        ratios.push(animals / food);
      } else if (food > 1) {
        expect(Math.abs(animals / food), s.key).toBeLessThan(0.15);
      }
    });
    expect(ratios.length).toBeGreaterThanOrEqual(5);
    expect(ratios.reduce((a, b) => a + b, 0) / ratios.length).toBeGreaterThan(0.5);
  });

  it('the groups make the journey too, no faster than they can walk', () => {
    // Geese fly between climate belts: the flocks cover a good part of what their food moves.
    const goose = SPECIES.findIndex((s) => s.key === 'goose');
    const mean = ([size, sum]: readonly number[]): number => (sum as number) / (size as number);
    const flocks =
      mean(herdSums.summer[goose] as number[]) - mean(herdSums.winter[goose] as number[]);
    expect(flocks).toBeGreaterThan(shifts(goose).food / 3);
    const seconds = 0.5 * STEPS_PER_YEAR * SECONDS_PER_STEP;
    for (const { species, pathM } of journeys) {
      const s = SPECIES[species] as SpeciesInfo;
      expect(pathM / seconds, s.key).toBeLessThanOrEqual(travelMps(s) * 1.001);
    }
    // The herds of a species together, rest and sleep included, no faster than it travels.
    SPECIES.forEach((s, i) => {
      const own = journeys.filter((j) => j.species === i);
      const path = own.reduce((sum, j) => sum + j.pathM, 0) / Math.max(1, own.length);
      expect(path / seconds, s.key).toBeLessThanOrEqual(s.speedMps * 1.001);
    });
    const median = (migratory: boolean): number => {
      const far = journeys
        .filter(({ species }) => {
          const s = SPECIES[species] as SpeciesInfo;
          return s.guild === 0 && s.migratory === migratory;
        })
        .map((j) => j.farM)
        .sort((a, b) => a - b);
      return far[far.length >> 1] as number;
    };
    expect(median(true)).toBeGreaterThan(1.25 * median(false));
  });

  it('groups keep to the middle of their animals, not anywhere among them', () => {
    // 1 = as far off as a random animal; goals anywhere in the range give ~0.5 on average.
    const ratios = spread.flatMap(({ group, animals }) =>
      animals > 0 ? [Math.sqrt(group / animals)] : [],
    );
    expect(ratios.length).toBeGreaterThanOrEqual(5);
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    expect(mean).toBeLessThan(0.45);
    expect(mean).toBeGreaterThan(0.1); // they still wander
  });

  it('the few bison herds follow the seasons too', () => {
    // Bison alone (cheap), on the planet `deity`, where they go farthest: 16 worlds of herds for two
    // years each, since a handful of herds in a single year is mostly chance. Measured in 12
    // disjoint blocks of 16 seeds: the herds move 1.10-1.24 times as far as the animals, and
    // 0.68-0.90 times when they rested without making up for it (M5-68). On `kestrel` chance is as
    // large as the whole journey.
    const bison = SPECIES.filter((s) => s.key === 'bison');
    const deity = generatePlanet('deity');
    const far = wildlifePlanetInputs(deity.gridN, deity.fields);
    // [group or animals][summer or winter][hemisphere]: weight and weight x latitude.
    const sums = [0, 1].map(() => [0, 1].map(() => [0, 1].map(() => [0, 0] as [number, number])));
    const add = (what: number, season: number, y: number, n: number): void => {
      const sum = sums[what]?.[season]?.[y > 0 ? 0 : 1] as [number, number];
      sum[0] += n;
      sum[1] += n * Math.asin(y) * DEG;
    };
    for (let seed = 0; seed < 16; seed++) {
      const m = createWildlifeModel({ seed, planet: far, startStep: 0, species: bison });
      for (let k = 1; k <= 2 * STEPS_PER_YEAR; k++) {
        m.advance();
        const fraction = (k / STEPS_PER_YEAR) % 1;
        const winter = fraction > 0.625 ? 1 : 0;
        if (Math.abs(fraction - (winter ? 0.875 : 0.375)) >= 1 / 16) continue;
        for (const h of m.herds()) add(0, winter, h.y, h.size);
        if (k % 24 !== 0) continue;
        for (let r = 0; r < m.grid.cellCount; r++) {
          const n = m.population(0, r);
          if (n > 0) add(1, winter, m.grid.centers[3 * r + 1] as number, n);
        }
      }
    }
    // North in the northern summer, in both hemispheres.
    const swing = (what: number): number => {
      const lat = (season: number, half: number): number => {
        const [n, sum] = sums[what]?.[season]?.[half] as [number, number];
        return sum / n;
      };
      return (lat(0, 0) - lat(1, 0) + lat(0, 1) - lat(1, 1)) / 2;
    };
    expect(swing(1)).toBeGreaterThan(1);
    expect(swing(0)).toBeGreaterThan(swing(1));
    expect(swing(0)).toBeLessThan(2 * swing(1));
    // 32 model years: ~4 s alone, more on a loaded machine.
  }, 30_000);

  it('starts near the yearly balance', () => {
    SPECIES.forEach((s, i) => {
      const change = (endTotals[i] as number) / (startTotals[i] as number);
      expect(change, s.key).toBeGreaterThan(0.75);
      expect(change, s.key).toBeLessThan(1.33);
    });
  });

  it('keeps shoals in the sea and herds on land for a year', () => {
    expect(ashore).toEqual([]);
  });

  it('knows the shoreline across face edges and cube corners', () => {
    const nav = createNavigation(planet, 32, model.grid.centers);
    nav.setSeason(0.375);
    const wrong: string[] = [];
    const stands = { land: 0, sea: 0 };
    const n = planet.gridN;
    // The half cell along every edge of every face, corners included.
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k <= 4 * n; k++) {
        const along = -1 + k / (2 * n);
        for (const inset of [0.02, 0.25, 0.48]) {
          const off = 1 - (2 * inset) / n;
          for (const [u, v] of [
            [off, along],
            [-off, along],
            [along, off],
            [along, -off],
          ] as const) {
            const p = faceUvToSphere(face as Face, u, v);
            const m = elevationToMetres(grid.sampleField(planet.elevation, p.x, p.y, p.z));
            for (const medium of ['land', 'sea'] satisfies Medium[]) {
              if (!nav.canStand(medium, p.x, p.y, p.z)) continue;
              stands[medium]++;
              const inside = medium === 'land' ? m : -m;
              if (inside < SHORE_MARGIN_M - 1e-3) wrong.push(`${medium} at ${m.toFixed(1)} m`);
            }
          }
        }
      }
    }
    expect(stands.land).toBeGreaterThan(500);
    expect(stands.sea).toBeGreaterThan(500);
    expect(wrong).toEqual([]);
  });
});
