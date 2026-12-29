/**
 * Read side of the wildlife (M3-07): plain-data snapshots and the queries that render, UI and
 * later systems use (`SimView.wildlife`). Densities feed M5 (hunting, fishing, placement); herds
 * carry what M3-08 needs to draw and interpolate them. See docs/ARCHITECTURE.md, "Wildlife".
 */

import { PLANET_RADIUS_M } from '../../shared/scale';
import type { Tick } from '../../shared/types';
import type { PlanetGrid } from '../../world/planetGrid';
import type { WildlifeModel } from './model';
import { SPECIES, type SpeciesInfo } from './species';

/** Groups at one tick, one entry per group in each array. */
export interface HerdSnapshot {
  readonly count: number;
  /** Unique group ids; a group keeps its id for life. */
  readonly ids: Int32Array;
  /** Species id (index into `SPECIES`). */
  readonly species: Uint8Array;
  /** Animals (fractional; round for display). */
  readonly sizes: Float32Array;
  /** Unit directions from the planet centre, xyz interleaved. */
  readonly positions: Float32Array;
  /** Unit tangents of the direction of travel, xyz interleaved. */
  readonly headings: Float32Array;
  /** What each does ({@link HerdState}) on its way from the snapshot before. */
  readonly states: Uint8Array;
}

export interface WildlifeSnapshot {
  readonly step: number;
  readonly tick: Tick;
  /** Animals per region: `[species * regionCount + region]`; same step as the herd sizes. */
  readonly populations: Float32Array;
  readonly herds: HerdSnapshot;
}

export interface WildlifeView {
  /** Region grid (n = 32: 6,144 regions of ~310 m). */
  readonly grid: PlanetGrid;
  readonly previous: WildlifeSnapshot;
  readonly current: WildlifeSnapshot;
}

/** Copies the groups of a model. */
export function herdSnapshotOf(model: WildlifeModel): HerdSnapshot {
  const herds = model.herds();
  const n = herds.length;
  const out = {
    count: n,
    ids: new Int32Array(n),
    species: new Uint8Array(n),
    sizes: new Float32Array(n),
    positions: new Float32Array(3 * n),
    headings: new Float32Array(3 * n),
    states: new Uint8Array(n),
  };
  herds.forEach((h, i) => {
    out.ids[i] = h.id;
    out.states[i] = h.state;
    out.species[i] = h.species;
    out.sizes[i] = h.size;
    out.positions.set([h.x, h.y, h.z], 3 * i);
    out.headings.set([h.hx, h.hy, h.hz], 3 * i);
  });
  return out;
}

export function populationsOf(model: WildlifeModel): Float32Array {
  const out = new Float32Array(model.species.length * model.grid.cellCount);
  model.writePopulations(out);
  return out;
}

/**
 * Display blend of `current` over `previous` at fractional tick `renderTick`: as for the weather
 * (`displayBlend`), the display runs one snapshot interval behind, so motion is continuous.
 */
export function wildlifeBlend(
  view: Pick<WildlifeView, 'previous' | 'current'>,
  renderTick: number,
): number {
  const a = view.previous.tick;
  const b = view.current.tick;
  if (b <= a) return 1;
  return Math.min(1, Math.max(0, (renderTick - b) / (b - a)));
}

/** A group as displayed at some moment. */
export interface HerdPose {
  readonly id: number;
  readonly species: number;
  /** Animals (fractional). */
  readonly size: number;
  /** Unit direction of the position. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Unit tangent of the direction of travel. */
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /** False for a group that did not exist in the previous snapshot (fade it in). */
  readonly known: boolean;
}

/**
 * Every current group at `renderTick`, moved between its last two positions (matched by id). New
 * groups stand at their current position.
 */
export function herdPoses(view: WildlifeView, renderTick: number): HerdPose[] {
  const w = wildlifeBlend(view, renderTick);
  const before = view.previous.herds;
  const now = view.current.herds;
  const indexOf = new Map<number, number>();
  for (let i = 0; i < before.count; i++) indexOf.set(before.ids[i] as number, i);
  const unit = (a: Float32Array, i: number, b: Float32Array, j: number): number[] => {
    const v = [0, 1, 2].map(
      (k) => (a[3 * i + k] as number) * (1 - w) + (b[3 * j + k] as number) * w,
    );
    const l = Math.hypot(...v);
    return l > 1e-6 ? v.map((c) => c / l) : [...b.subarray(3 * j, 3 * j + 3)];
  };
  const out: HerdPose[] = [];
  for (let j = 0; j < now.count; j++) {
    const i = indexOf.get(now.ids[j] as number);
    const from = i === undefined ? now : before;
    const [x, y, z] = unit(from.positions, i ?? j, now.positions, j) as [number, number, number];
    const [hx, hy, hz] = unit(from.headings, i ?? j, now.headings, j) as [number, number, number];
    out.push({
      id: now.ids[j] as number,
      species: now.species[j] as number,
      size: now.sizes[j] as number,
      x,
      y,
      z,
      hx,
      hy,
      hz,
      known: i !== undefined,
    });
  }
  return out;
}

const SPHERE_KM2 = (PLANET_RADIUS_M / 1000) ** 2;

/** Animals per km2 of a species in the region containing the unit direction. */
export function wildlifeDensityAt(
  view: WildlifeView,
  species: number,
  x: number,
  y: number,
  z: number,
): number {
  const { grid, current } = view;
  const r = grid.cellOf(x, y, z);
  const n = current.populations[species * grid.cellCount + r] ?? 0;
  return n / ((grid.areas[r] as number) * SPHERE_KM2);
}

export interface SpeciesDensity {
  readonly species: number;
  readonly perKm2: number;
}

/** Densities of every species present (at least `minPerKm2`) in the region, highest first. */
export function wildlifeAt(
  view: WildlifeView,
  x: number,
  y: number,
  z: number,
  minPerKm2 = 0.05,
  species: readonly SpeciesInfo[] = SPECIES,
): SpeciesDensity[] {
  return species
    .map((_, id) => ({ species: id, perKm2: wildlifeDensityAt(view, id, x, y, z) }))
    .filter((d) => d.perKm2 >= minPerKm2)
    .sort((a, b) => b.perKm2 - a.perKm2);
}

/** The displayed group nearest to a point within `maxM` metres that `accept` lets through, or null. */
export function nearestHerd(
  view: WildlifeView,
  x: number,
  y: number,
  z: number,
  renderTick: number,
  maxM: number,
  accept: (herd: HerdPose) => boolean = () => true,
): { readonly herd: HerdPose; readonly distanceM: number } | null {
  let best: { herd: HerdPose; distanceM: number } | null = null;
  for (const herd of herdPoses(view, renderTick)) {
    const d = Math.hypot(herd.x - x, herd.y - y, herd.z - z) * PLANET_RADIUS_M;
    if (d <= (best?.distanceM ?? maxM) && accept(herd)) best = { herd, distanceM: d };
  }
  return best;
}
