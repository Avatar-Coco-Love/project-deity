/**
 * The wildlife model (M3-07): region populations plus the groups derived from them, advanced in
 * fixed steps. The state after step `k` depends only on (seed, planet, params, start step, k) and
 * on the {@link WildlifeModel.adjust} calls made, never on batching, time speed or frame rate.
 * See docs/ARCHITECTURE.md, "Wildlife".
 */

import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import { createRng, hashToUnit } from '../../shared/rng';
import type { Tick } from '../../shared/types';
import { PlanetGrid, createPlanetGrid } from '../../world/planetGrid';
import { yearFraction } from '../clock';
import { type WildlifePlanetInputs, buildHabitat } from './habitat';
import { type Herd, type HerdKeeper, createHerdKeeper } from './herds';
import { createNavigation } from './navigation';
import { DEFAULT_WILDLIFE_PARAMS, type WildlifeParams, populationStepYears } from './params';
import { createPopulations } from './populations';
import { SPECIES, type SpeciesInfo } from './species';

/** Starting populations as a share of the season's capacity: close to the yearly balance. */
const START_SHARE = 0.65;

export interface WildlifeModelOptions {
  readonly seed: number | string;
  readonly planet: WildlifePlanetInputs;
  /** First step: populations start at the capacity of that time of year. */
  readonly startStep: number;
  readonly params?: WildlifeParams;
  readonly species?: readonly SpeciesInfo[];
}

export interface WildlifeModel {
  readonly params: WildlifeParams;
  readonly species: readonly SpeciesInfo[];
  /** Region grid. */
  readonly grid: PlanetGrid;
  readonly step: number;
  /** `step * stepTicks`. */
  readonly tick: Tick;
  /** Number of population steps and {@link adjust} calls so far (snapshot change detection). */
  readonly populationVersion: number;
  /** Advances one movement step (and the populations when one is due). */
  advance(): void;
  /** Groups of every species, by species then id. */
  herds(): Herd[];
  /** Animals of a species in a region. */
  population(species: number, region: number): number;
  /** Animals of a species outside every group's range (herd sizes + this = the total). */
  scattered(species: number): number;
  /** Season-blended capacity (animals) of a species in a region at the last population step. */
  capacity(species: number, region: number): number;
  /** Writes animals per `species * regionCount + region` into `out`. */
  writePopulations(out: Float32Array): void;
  /**
   * The seam for play that changes wildlife (hunting and fishing in M5, miracles): adds `delta`
   * animals (negative = take) to a species in a region, only where the species can live, and
   * returns the change made (never below 0 animals). The group whose range holds the region
   * changes by the same amount at once; the others follow at the next population step. Callers
   * must apply changes at a fixed step for the state to stay deterministic.
   */
  adjust(species: number, region: number, delta: number): number;
}

export function createWildlifeModel(options: WildlifeModelOptions): WildlifeModel {
  const params = options.params ?? DEFAULT_WILDLIFE_PARAMS;
  const species = options.species ?? SPECIES;
  const { planet } = options;
  const every = params.populationEvery;
  const seconds = params.stepTicks / SIM_TICKS_PER_SECOND;
  const grid = createPlanetGrid(params.regionN);
  const seed = createRng(options.seed).fork('wildlife').seed;
  const habitat = buildHabitat(planet, grid, species);
  const nav = createNavigation(planet, params.regionN, grid.centers);
  let step = options.startStep;
  let version = 0;
  let ids = 0;
  const fraction = (): number => yearFraction(step * params.stepTicks);

  nav.setSeason(fraction());
  const populations = createPopulations(
    habitat,
    params,
    populationStepYears(params),
    fraction(),
    (s, region) => START_SHARE * (0.75 + 0.5 * hashToUnit(seed, s, region)),
  );
  const keepers = species.map((info, id): HerdKeeper => {
    const keeper = createHerdKeeper({
      species: info,
      speciesId: id,
      habitat: habitat.bySpecies[id] as (typeof habitat.bySpecies)[number],
      counts: populations.counts[id] as Float64Array,
      grid,
      nav,
      seed,
      populationEvery: every,
      nextId: () => ++ids,
    });
    // Split up the first, continent-sized groups.
    for (let round = 0; round < 12 && keeper.regroup(step) > 0; round++);
    return keeper;
  });

  const at = (s: number, region: number): number => habitat.bySpecies[s]?.indexOf[region] ?? -1;

  return {
    params,
    species,
    grid,
    get step() {
      return step;
    },
    get tick() {
      return step * params.stepTicks;
    },
    get populationVersion() {
      return version;
    },
    advance() {
      step++;
      for (const k of keepers) k.move(step, seconds);
      if (step % every !== 0) return;
      nav.setSeason(fraction());
      populations.step(fraction());
      for (const k of keepers) k.regroup(step);
      version++;
    },
    herds: () => keepers.flatMap((k) => k.herds),
    population: (s, region) => populations.counts[s]?.[at(s, region)] ?? 0,
    scattered(s) {
      let sum = 0;
      populations.counts[s]?.forEach((n, i) => {
        if (keepers[s]?.owner[i] === -1) sum += n;
      });
      return sum;
    },
    capacity: (s, region) => populations.capacity[s]?.[at(s, region)] ?? 0,
    writePopulations(out) {
      out.fill(0);
      habitat.bySpecies.forEach((h, s) => {
        const n = populations.counts[s] as Float64Array;
        for (let i = 0; i < h.count; i++) {
          out[s * grid.cellCount + (h.regions[i] as number)] = n[i] as number;
        }
      });
    },
    adjust(s, region, delta) {
      const i = at(s, region);
      const n = populations.counts[s];
      const keeper = keepers[s];
      if (i < 0 || !n || !keeper || !Number.isFinite(delta)) return 0;
      const before = n[i] as number;
      const after = Math.max(0, before + delta);
      n[i] = after;
      const herd = keeper.herds[keeper.owner[i] as number];
      if (herd) herd.size = Math.max(0, herd.size + after - before);
      version++;
      return after - before;
    },
  };
}
