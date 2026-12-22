/**
 * Region populations (M3-07): animals per species and region as numbers, one coarse step at a
 * time. Growth, hunger, predation and seasonal migration, each a pure update that stays >= 0 and
 * bounded for any step length. See docs/ARCHITECTURE.md, "Wildlife".
 */

import { seasonBlendWeights } from '../../shared/solar';
import type { SeasonArrays, SpeciesHabitat, WildlifeHabitat } from './habitat';
import type { WildlifeParams } from './params';
import type { SpeciesInfo } from './species';

/** Below this many animals a region counts as empty (neighbours can recolonise it). */
export const EMPTY_BELOW = 1e-4;

/**
 * Exact logistic growth over a step (`growth` = e^(r dt)) toward capacity `k`, never losing more
 * than hunger allows (`survival` = the least share that survives the step). The result is always
 * between `n * survival` and `max(n, k)`, whatever the step length.
 */
export function growLogistic(n: number, k: number, growth: number, survival: number): number {
  const grown = k > 0 ? (n * growth) / (1 + (n * (growth - 1)) / k) : 0;
  return Math.max(grown, n * survival);
}

const DIAGONAL = 0.5;

/** Largest share exchanged at once in {@link migrate}: total outflow (4 + 4 x 0.5 slots) < 1. */
export const MAX_MOBILITY = 0.15;

/**
 * Exchanges per population step, and the share of each, for animals that roam `roamM` metres (rms)
 * in a quarter year. `k` exchanges of share `m` between regions of side `L` spread them by
 * `4 k m L^2`, so `k m = roamM^2 dtYears / L^2` whatever the grid and the step length.
 */
export function exchangesFor(
  roamM: number,
  dtYears: number,
  regionM: number,
): { rounds: number; mobility: number } {
  const total = (roamM / regionM) ** 2 * dtYears;
  const rounds = Math.max(1, Math.ceil(total / MAX_MOBILITY));
  return { rounds, mobility: total / rounds };
}

/** Scratch arrays of {@link migrate} for habitats of up to `count` regions. */
export interface MigrationWork {
  /** Animals per attraction, equal everywhere once settled. */
  readonly crowding: Float64Array;
  readonly change: Float64Array;
  /** Neighbour pairs by first region (`rows[i]` to `rows[i + 1]`): second region, exchange. */
  readonly rows: Int32Array;
  readonly other: Int32Array;
  readonly rate: Float64Array;
}

export function createMigrationWork(count: number): MigrationWork {
  return {
    crowding: new Float64Array(count),
    change: new Float64Array(count),
    rows: new Int32Array(count + 1),
    other: new Int32Array(4 * count + 4),
    rate: new Float64Array(4 * count + 4),
  };
}

/**
 * Migration: `rounds` times, neighbouring regions exchange animals so that numbers settle in
 * proportion to `attraction` (flux `m (n_i w_j - n_j w_i) / (w_i + w_j)`). Conserves the total
 * exactly up to rounding and never makes a region negative while `mobility <= MAX_MOBILITY`.
 */
export function migrate(
  h: SpeciesHabitat,
  n: Float64Array,
  attraction: Float64Array,
  mobility: number,
  rounds: number,
  work: MigrationWork,
): void {
  const { count, neighbours } = h;
  const { crowding, change, rows, other, rate } = work;
  // The flux is `rate (n_i / w_i - n_j / w_j)` with `rate = m w_i w_j / (w_i + w_j)`.
  let pairs = 0;
  for (let i = 0; i < count; i++) {
    const wi = attraction[i] as number;
    crowding[i] = (n[i] as number) / wi;
    rows[i] = pairs;
    for (let k = 0; k < 8; k++) {
      const j = neighbours[8 * i + k] as number;
      if (j <= i) continue; // each pair once
      const wj = attraction[j] as number;
      other[pairs] = j;
      rate[pairs++] = (((k & 1) === 0 ? mobility : mobility * DIAGONAL) * wi * wj) / (wi + wj);
    }
  }
  rows[count] = pairs;
  for (let round = 0; round < rounds; round++) {
    change.fill(0, 0, count);
    for (let i = 0; i < count; i++) {
      const ci = crowding[i] as number;
      let out = 0;
      for (let p = rows[i] as number, end = rows[i + 1] as number; p < end; p++) {
        const j = other[p] as number;
        const flux = (rate[p] as number) * (ci - (crowding[j] as number));
        out += flux;
        change[j] = (change[j] as number) + flux;
      }
      change[i] = (change[i] as number) - out;
    }
    for (let i = 0; i < count; i++) {
      const v = (crowding[i] as number) + (change[i] as number) / (attraction[i] as number);
      crowding[i] = v > 0 ? v : 0;
    }
  }
  for (let i = 0; i < count; i++) n[i] = (crowding[i] as number) * (attraction[i] as number);
}

/** The populations of every species, and the step that advances them. */
export interface Populations {
  /** Animals per active region, by species id (see `SpeciesHabitat.regions`). */
  readonly counts: readonly Float64Array[];
  /** Season-blended capacity in animals of the last step, by species id. */
  readonly capacity: readonly Float64Array[];
  /** One population step at `yearFraction`. */
  step(yearFraction: number): void;
}

const W = [0, 0, 0, 0];

function blend(fields: SeasonArrays, out: Float64Array): void {
  const [a, b, c, d] = fields;
  const [wa, wb, wc, wd] = W as [number, number, number, number];
  for (let i = 0; i < out.length; i++) {
    out[i] =
      wa * (a[i] as number) + wb * (b[i] as number) + wc * (c[i] as number) + wd * (d[i] as number);
  }
}

/**
 * Populations near their yearly balance (`SpeciesInfo.startShare`), spread like the capacity at
 * `yearFraction`, times `vary(species, region)` (around 1). `dtYears` = the step length.
 */
export function createPopulations(
  habitat: WildlifeHabitat,
  params: WildlifeParams,
  dtYears: number,
  yearFraction: number,
  vary: (species: number, region: number) => number,
): Populations {
  const { species, bySpecies } = habitat;
  const counts = bySpecies.map((h) => new Float64Array(h.count));
  const capacity = bySpecies.map((h) => new Float64Array(h.count));
  const attraction = bySpecies.map((h) => new Float64Array(h.count));
  const work = createMigrationWork(bySpecies.reduce((m, h) => Math.max(m, h.count), 0));
  const survival = Math.exp(-params.starvationPerYear * dtYears);
  const moves = species.map((s) => exchangesFor(s.roamM, dtYears, habitat.regionM));
  const growth = species.map((s) => Math.exp(s.growthPerYear * dtYears));
  // Plant and plankton eaters first, then the hunters that depend on them.
  const eaters = species.flatMap((s, id) => (s.food === 'prey' ? [] : [id]));
  const hunters = species.flatMap((s, id) => {
    if (s.food !== 'prey') return [];
    const h = bySpecies[id] as SpeciesHabitat;
    const prey = (s.prey ?? []).map((key) => {
      const q = species.findIndex((o) => o.key === key);
      const at = (bySpecies[q] as SpeciesHabitat).indexOf;
      return {
        counts: counts[q] as Float64Array,
        kg: (species[q] as SpeciesInfo).bodyKg,
        at: Int32Array.from(h.regions, (r) => at[r] as number),
      };
    });
    return [{ id, preyKg: s.preyKg as number, prey, food: new Float64Array(h.count) }];
  });
  type Hunter = (typeof hunters)[number];

  /** Prey biomass, capacity and attraction of a hunter from the prey alive now. */
  const surveyPrey = (hunter: Hunter): void => {
    const { id, food, prey, preyKg } = hunter;
    const k = capacity[id] as Float64Array;
    const w = attraction[id] as Float64Array;
    blend((bySpecies[id] as SpeciesHabitat).capacity, k);
    let sum = 0;
    for (let i = 0; i < k.length; i++) {
      let kg = 0;
      for (const p of prey) {
        const j = p.at[i] as number;
        if (j >= 0) kg += p.kg * (p.counts[j] as number);
      }
      food[i] = kg;
      k[i] = ((k[i] as number) * kg) / preyKg;
      sum += k[i] as number;
    }
    const floor = k.length > 0 ? (0.02 * sum) / k.length + 1e-9 : 0;
    for (let i = 0; i < k.length; i++) w[i] = (k[i] as number) + floor;
  };

  seasonBlendWeights(yearFraction, W);
  const start = (id: number, share: number): void => {
    const n = counts[id] as Float64Array;
    const k = capacity[id] as Float64Array;
    const { regions } = bySpecies[id] as SpeciesHabitat;
    for (let i = 0; i < n.length; i++)
      n[i] = share * (k[i] as number) * vary(id, regions[i] as number);
  };
  for (const id of eaters) {
    blend((bySpecies[id] as SpeciesHabitat).capacity, capacity[id] as Float64Array);
    // The share is of the yearly mean; more than the season feeds would only starve.
    let now = 0;
    let mean = 0;
    for (const v of capacity[id] as Float64Array) now += v;
    for (const season of (bySpecies[id] as SpeciesHabitat).capacity) {
      for (const v of season) mean += 0.25 * v;
    }
    const share = (species[id] as SpeciesInfo).startShare;
    start(id, now > 0 ? Math.min(1, (share * mean) / now) : 0);
  }
  for (const hunter of hunters) {
    surveyPrey(hunter);
    start(hunter.id, (species[hunter.id] as SpeciesInfo).startShare);
  }

  const grow = (id: number): void => {
    const n = counts[id] as Float64Array;
    const k = capacity[id] as Float64Array;
    const g = growth[id] as number;
    for (let i = 0; i < n.length; i++) {
      const v = growLogistic(n[i] as number, k[i] as number, g, survival);
      n[i] = v < EMPTY_BELOW ? 0 : v;
    }
  };

  const roam = (id: number): void => {
    const { rounds, mobility } = moves[id] as (typeof moves)[number];
    const n = counts[id] as Float64Array;
    const w = attraction[id] as Float64Array;
    migrate(bySpecies[id] as SpeciesHabitat, n, w, mobility, rounds, work);
  };

  return {
    counts,
    capacity,
    step(fraction) {
      seasonBlendWeights(fraction, W);
      for (const id of eaters) {
        const h = bySpecies[id] as SpeciesHabitat;
        blend(h.capacity, capacity[id] as Float64Array);
        blend(h.attraction, attraction[id] as Float64Array);
        grow(id);
        roam(id);
      }
      for (const hunter of hunters) {
        const { id, food, prey, preyKg } = hunter;
        surveyPrey(hunter);
        // Kills per year: `predationPerYear` of the prey when the hunters are at capacity, less
        // where prey is rare, never more than half of it in one step.
        const n = counts[id] as Float64Array;
        const rate = params.predationPerYear * preyKg * dtYears;
        for (let i = 0; i < n.length; i++) {
          const lost = ((n[i] as number) * rate) / ((food[i] as number) + params.preyRefugeKg);
          if (!(lost > 0)) continue;
          const keep = 1 - Math.min(0.5, lost);
          for (const p of prey) {
            const j = p.at[i] as number;
            if (j >= 0) p.counts[j] = (p.counts[j] as number) * keep;
          }
        }
        grow(id);
        roam(id);
      }
    },
  };
}
