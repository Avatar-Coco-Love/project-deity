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

/**
 * Migration: neighbouring regions exchange animals so that numbers settle in proportion to
 * `attraction` (flux `m (n_i w_j - n_j w_i) / (w_i + w_j)`). Conserves the total exactly up to
 * rounding and never makes a region negative while `mobility <= MAX_MOBILITY`.
 */
export function migrate(
  h: SpeciesHabitat,
  n: Float64Array,
  attraction: Float64Array,
  mobility: number,
  scratch: Float64Array,
): void {
  const { count, neighbours } = h;
  for (let i = 0; i < count; i++) scratch[i] = 0;
  for (let i = 0; i < count; i++) {
    const ni = n[i] as number;
    const wi = attraction[i] as number;
    for (let k = 0; k < 8; k++) {
      const j = neighbours[8 * i + k] as number;
      if (j <= i) continue; // each pair once
      const nj = n[j] as number;
      if (ni === 0 && nj === 0) continue;
      const wj = attraction[j] as number;
      const f = ((k & 1) === 0 ? mobility : mobility * DIAGONAL) / (wi + wj);
      const flux = f * (ni * wj - nj * wi);
      scratch[i] = (scratch[i] as number) - flux;
      scratch[j] = (scratch[j] as number) + flux;
    }
  }
  for (let i = 0; i < count; i++) {
    const v = (n[i] as number) + (scratch[i] as number);
    n[i] = v > 0 ? v : 0;
  }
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
 * Populations at carrying capacity for `yearFraction`, times `vary(species, region)` (around 1);
 * predators start at what that prey supports. `dtYears` = the step length.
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
  const scratch = new Float64Array(bySpecies.reduce((m, h) => Math.max(m, h.count), 0));
  const survival = Math.exp(-params.starvationPerYear * dtYears);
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
  const start = (id: number): void => {
    const n = counts[id] as Float64Array;
    const k = capacity[id] as Float64Array;
    const { regions } = bySpecies[id] as SpeciesHabitat;
    for (let i = 0; i < n.length; i++) n[i] = (k[i] as number) * vary(id, regions[i] as number);
  };
  for (const id of eaters) {
    blend((bySpecies[id] as SpeciesHabitat).capacity, capacity[id] as Float64Array);
    start(id);
  }
  for (const hunter of hunters) {
    surveyPrey(hunter);
    start(hunter.id);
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
        migrate(
          h,
          counts[id] as Float64Array,
          attraction[id] as Float64Array,
          (species[id] as SpeciesInfo).mobility,
          scratch,
        );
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
        migrate(
          bySpecies[id] as SpeciesHabitat,
          n,
          attraction[id] as Float64Array,
          (species[id] as SpeciesInfo).mobility,
          scratch,
        );
      }
    },
  };
}
