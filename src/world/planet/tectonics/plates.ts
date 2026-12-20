/**
 * Plates (M3-01): seeded plate seeds, a contiguous partition of the planet grid grown from them,
 * and a rigid rotation (Euler pole + rate) per plate. Pure, deterministic from the RNG stream.
 */

import type { Rng } from '../../../shared/rng';
import type { PlanetGrid } from '../../planetGrid';
import { type BucketQueue, type NeighbourAngles, growRegions } from './graph';
import type { TectonicsParams } from './params';

/** One rigid plate. */
export interface Plate {
  readonly id: number;
  /** Cell the plate grew from. */
  readonly seedCell: number;
  /** True if the plate carries a continent (crust score bias), else oceanic. */
  readonly continental: boolean;
  /** Unit Euler pole of the plate's rotation (counter-clockwise looking down on the pole). */
  readonly pole: readonly [number, number, number];
  /** Surface speed in cm/yr at 90 degrees from the pole (angular rate in cm/yr per radius). */
  readonly rate: number;
  /** Relative growth rate of the partition (bigger grows larger). */
  readonly growth: number;
  /** Relative density: at an ocean-ocean convergence the denser plate subducts. */
  readonly density: number;
}

function randomUnit(rng: Rng): [number, number, number] {
  // Uniform on the sphere: z uniform in [-1, 1], azimuth uniform.
  const z = rng.float(-1, 1);
  const a = rng.float(0, 2 * Math.PI);
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return [r * Math.cos(a), r * Math.sin(a), z];
}

/**
 * Draws the plates: a count in [minPlates, maxPlates], seeds at least `seedSeparation` apart
 * (relaxed by 10% after repeated failures, so tiny grids still work), distinct seed cells,
 * continental/oceanic roles, Euler poles and rates.
 */
export function createPlates(grid: PlanetGrid, rng: Rng, params: TectonicsParams): Plate[] {
  const count = Math.min(grid.cellCount, rng.int(params.minPlates, params.maxPlates));
  const seeds: [number, number, number][] = [];
  const cells: number[] = [];
  let sep = params.seedSeparation;
  let failures = 0;
  while (seeds.length < count) {
    const p = randomUnit(rng);
    const cell = grid.cellOf(p[0], p[1], p[2]);
    const cosSep = Math.cos(sep);
    const ok =
      !cells.includes(cell) && seeds.every((s) => s[0] * p[0] + s[1] * p[1] + s[2] * p[2] < cosSep);
    if (ok) {
      seeds.push(p);
      cells.push(cell);
      failures = 0;
    } else if (++failures > 50) {
      sep *= 0.9;
      failures = 0;
    }
  }
  // Roles: a shuffled share of the plates is continental (at least 2 of each where possible).
  const order = seeds.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  const nCont = Math.min(
    Math.max(2, Math.round(count * params.continentalPlateShare)),
    Math.max(0, count - 2),
  );
  const continental = new Array<boolean>(count).fill(false);
  for (let k = 0; k < nCont; k++) continental[order[k] as number] = true;
  const plates: Plate[] = [];
  for (let i = 0; i < count; i++) {
    const cont = continental[i] as boolean;
    const [lo, hi] = cont ? params.continentalSpeed : params.oceanicSpeed;
    plates.push({
      id: i,
      seedCell: cells[i] as number,
      continental: cont,
      pole: randomUnit(rng),
      rate: rng.float(lo, hi),
      growth: rng.float(params.growthMin, params.growthMax),
      density: rng.next() + (cont ? 0 : 1),
    });
  }
  return plates;
}

/**
 * Contiguous plate partition: shortest-path region growth from the seed cells, where crossing
 * into a cell costs `angle x cost[cell] / growth[plate]`. A cell joins the plate that reaches it
 * first, always through a cell of the same plate, so every plate is connected. Returns plate ids.
 */
export function partitionPlates(
  grid: PlanetGrid,
  na: NeighbourAngles,
  plates: readonly Plate[],
  cost: Float32Array,
  queue: BucketQueue,
): Uint8Array {
  const n = grid.cellCount;
  const sources = new Int32Array(n).fill(-1);
  for (const p of plates) sources[p.seedCell] = p.id;
  const dist = new Float64Array(n);
  const label = new Int32Array(n);
  const labelCost = Float64Array.from(plates, (p) => 1 / p.growth);
  growRegions(grid, na, sources, queue, dist, label, { cellCost: cost, labelCost });
  return Uint8Array.from(label);
}

/**
 * Surface velocity (cm/yr, tangent vector) of `plate` at unit direction (x, y, z):
 * `rate x (pole x p)`. Written to `out[0..2]`.
 */
export function plateVelocity(
  plate: Plate,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): void {
  const [px, py, pz] = plate.pole;
  const r = plate.rate;
  out[0] = r * (py * z - pz * y);
  out[1] = r * (pz * x - px * z);
  out[2] = r * (px * y - py * x);
}
