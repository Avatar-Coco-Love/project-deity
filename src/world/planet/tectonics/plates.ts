/**
 * Plates (M3-01): seeded plate seeds, a contiguous partition of the planet grid grown from them,
 * and a rigid rotation (Euler pole + rate) per plate. Pure, deterministic from the RNG stream.
 */

import type { Rng } from '../../../shared/rng';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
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
 * Contiguous plate partition (M3-01a): every cell joins the plate whose seed is nearest to the
 * cell's **warped** direction, in chord distance divided by the plate's growth rate (a
 * multiplicatively weighted Voronoi diagram, so plates have different sizes), where the direction
 * is displaced by `warp` (3 channels per cell, scaled by `amplitude`; null = no warp). The warp
 * bends the outlines into irregular curves at several scales instead of the straight segments of
 * shortest-path growth on the 8-neighbour grid. Then contiguity is enforced: each seed cell keeps
 * its plate, every plate keeps only the 8-connected piece containing its seed, and the cut-off
 * fragments are absorbed by breadth-first growth from the kept cells (each absorbed cell takes the
 * plate of the neighbour that reached it, so plates stay connected). Returns plate ids.
 */
export function partitionPlates(
  grid: PlanetGrid,
  plates: readonly Plate[],
  warp: Float32Array | null,
  amplitude: number,
): Uint8Array {
  const { cellCount: n, centers, neighbours } = grid;
  const count = plates.length;
  const sx = new Float64Array(count);
  const sy = new Float64Array(count);
  const sz = new Float64Array(count);
  /** 1 / growth^2. */
  const inv = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const p = plates[i] as Plate;
    sx[i] = centers[3 * p.seedCell] as number;
    sy[i] = centers[3 * p.seedCell + 1] as number;
    sz[i] = centers[3 * p.seedCell + 2] as number;
    inv[i] = 1 / (p.growth * p.growth);
  }
  const label = new Int32Array(n);
  for (let c = 0; c < n; c++) {
    let x = centers[3 * c] as number;
    let y = centers[3 * c + 1] as number;
    let z = centers[3 * c + 2] as number;
    if (warp) {
      x += amplitude * (warp[3 * c] as number);
      y += amplitude * (warp[3 * c + 1] as number);
      z += amplitude * (warp[3 * c + 2] as number);
      const l = Math.sqrt(x * x + y * y + z * z);
      x /= l;
      y /= l;
      z /= l;
    }
    let best = 0;
    let bestScore = Infinity;
    for (let i = 0; i < count; i++) {
      const dot = x * (sx[i] as number) + y * (sy[i] as number) + z * (sz[i] as number);
      // (chord / growth)^2: same order as chord / growth, without a square root.
      const score = (2 - 2 * dot) * (inv[i] as number);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    label[c] = best;
  }
  for (const p of plates) label[p.seedCell] = p.id;
  // Keep the seed's 8-connected piece of every plate.
  const kept = new Uint8Array(n);
  const queue = new Int32Array(n);
  let tail = 0;
  for (const p of plates) {
    let head = tail;
    queue[tail++] = p.seedCell;
    kept[p.seedCell] = 1;
    while (head < tail) {
      const c = queue[head++] as number;
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d === NO_NEIGHBOUR || kept[d] === 1 || label[d] !== p.id) continue;
        kept[d] = 1;
        queue[tail++] = d;
      }
    }
  }
  // Absorb the fragments: breadth-first from all kept cells, in a fixed order.
  for (let head = 0; head < tail; head++) {
    const c = queue[head] as number;
    const l = label[c] as number;
    for (let k = 0; k < 8; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d === NO_NEIGHBOUR || kept[d] === 1) continue;
      kept[d] = 1;
      label[d] = l;
      queue[tail++] = d;
    }
  }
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
