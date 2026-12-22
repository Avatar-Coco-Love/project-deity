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

/** Advances `steps`, noting every group on the wrong side of the shore. */
function walkOn(steps: number): void {
  for (let k = 0; k < steps; k++) {
    model.advance();
    const fraction = (model.step / STEPS_PER_YEAR) % 1;
    const near = (middle: number): boolean => Math.abs(fraction - middle) < 1 / 16;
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
      const { speedMps, key } = SPECIES[species] as SpeciesInfo;
      expect(pathM / seconds, key).toBeLessThanOrEqual(speedMps * 1.001);
    }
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
