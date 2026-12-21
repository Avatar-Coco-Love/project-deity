/**
 * Tectonics (M3-01): plates, their motion and boundaries, crust type and the tectonic base
 * elevation (crust + boundary landforms), on the planet grid. Pure and deterministic from the
 * seed (seeded RNG forks only). See docs/ARCHITECTURE.md, "Tectonics".
 *
 * Pipeline:
 * 1. Plates: seeds, a contiguous partition around them (domain-warped weighted Voronoi with the
 *    cut-off fragments absorbed, M3-01a), and an Euler pole + rate per plate.
 * 2. Boundaries: closing and shear speed across every cross-plate cell pair, per cell
 *    convergent / divergent / transform with the relative speed.
 * 3. Crust: continental where a score (plate bias + noise, lowered near fast divergent
 *    boundaries, which open oceans between continents) is in the top `continentalCrust` share.
 * 4. Elevation: ocean floor deepening with distance from the ridges (age), continental shelves
 *    and slopes, continental interiors, plus boundary landforms by the crust on both sides: fold
 *    mountains (continent-continent collision), coastal ranges and trenches (ocean-continent
 *    subduction), island arcs and trenches (ocean-ocean), mid-ocean ridges and rift valleys
 *    (divergent), transform valleys; each a profile of the distance from the plate's own
 *    boundary, varied along the boundary by noise; then smoothed.
 */

import { createRng } from '../../../shared/rng';
import { type Noise3, createFbm, createSimplex3 } from '../../noise';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
import { BoundaryType, classifyBoundaries } from './boundaries';
import { DistanceScratch, latticeField, nearestSourceDistance } from './graph';
import { DEFAULT_TECTONICS_PARAMS, type TectonicsParams } from './params';
import {
  type Plate,
  boundaryOffsets,
  createPlates,
  partitionPlates,
  plateVelocity,
} from './plates';

/** Boundary landform of a boundary cell (what its side of the boundary builds). */
export const Landform = {
  None: 0,
  /** Continent-continent convergence: fold mountains / plateau on both sides. */
  Collision: 1,
  /** Overriding continental side of an ocean-continent subduction: coastal range. */
  CoastalRange: 2,
  /** Subducting oceanic side of a convergence: trench. */
  Trench: 3,
  /** Overriding side of an ocean-ocean subduction: volcanic island arc. */
  IslandArc: 4,
  /** Divergent oceanic: mid-ocean ridge. */
  Ridge: 5,
  /** Divergent continental: rift valley with raised shoulders. */
  Rift: 6,
  /** Transform: a narrow fault valley. */
  Transform: 7,
} as const;
export type Landform = (typeof Landform)[keyof typeof Landform];

/** Display names, indexed by {@link Landform}. */
export const LANDFORM_NAMES: readonly string[] = [
  'none',
  'fold mountains',
  'coastal range',
  'trench',
  'island arc',
  'mid-ocean ridge',
  'rift valley',
  'transform fault',
];

/** Crust type per cell (`crust` field). */
export const Crust = { Oceanic: 0, Continental: 1 } as const;
/** Display names, indexed by {@link Crust}. */
export const CRUST_NAMES: readonly string[] = ['oceanic', 'continental'];

export interface TectonicsResult {
  readonly plates: readonly Plate[];
  /** Plate index per cell. */
  readonly plateId: Uint8Array;
  /** {@link Crust} per cell. */
  readonly crust: Uint8Array;
  /** {@link BoundaryType} per cell. */
  readonly boundary: Uint8Array;
  /** Relative plate speed at boundary cells (cm/yr), 0 elsewhere. */
  readonly boundarySpeed: Float32Array;
  /** {@link Landform} of boundary cells (0 elsewhere). */
  readonly landform: Uint8Array;
  /** Tectonic base elevation (normalized, sea level 0), before the noise detail. */
  readonly elevation: Float32Array;
  /** Mountain-building uplift included in `elevation` (normalized, >= 0). */
  readonly uplift: Float32Array;
}

const gauss = (x: number): number => Math.exp(-x * x);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};
/** Features are not evaluated farther than this from their boundary (radians). */
const FEATURE_REACH = 0.25;
/** Planet-grid cells per coarse noise lattice step (see `latticeField`). */
const LATTICE_CELLS = 4;

/**
 * The `k`-th smallest value of `a` (0-based; Hoare quickselect, reorders `a`). Same value as
 * `a.sort()[k]`, in O(n).
 */
function selectKth(a: Float64Array, k: number): number {
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1] as number;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while ((a[i] as number) < pivot) i++;
      while ((a[j] as number) > pivot) j--;
      if (i <= j) {
        const t = a[i] as number;
        a[i] = a[j] as number;
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k] as number;
  }
  return a[k] as number;
}

/** Runs the tectonics model on `grid` for `seed`. `report(fraction)` is called as work proceeds. */
export function computeTectonics(
  grid: PlanetGrid,
  seed: number | string,
  params: TectonicsParams = DEFAULT_TECTONICS_PARAMS,
  report: (fraction: number) => void = () => {},
  crustNoiseField: Float32Array | null = null,
): TectonicsResult {
  const { cellCount, centers, neighbours } = grid;
  const rng = createRng(seed).fork('tectonics');
  const noiseFor = (label: string, octaves: number, frequency: number) =>
    createFbm(createSimplex3(rng.fork(label).seed), { octaves, frequency });
  const crustNoise = crustNoiseField ? null : noiseFor('crust', 4, params.crustNoiseFrequency);
  const alongNoise = noiseFor('along', 3, 4);
  const arcNoise = noiseFor('arcs', 2, 22);
  // Low-frequency noise is evaluated on a coarse face lattice (~4 cells per step at n = 128) and
  // interpolated per cell: the plate warp (3 channels), continental basins and old fold belts.
  const lattice = Math.max(4, Math.ceil(grid.n / LATTICE_CELLS));
  const warpNoise = [0, 1, 2].map((k) =>
    noiseFor(`plateWarp${k}`, params.plateWarpOctaves, params.plateWarpFrequency),
  ) as [Noise3, Noise3, Noise3];
  const warp = new Float32Array(cellCount * 3);
  latticeField(
    grid,
    lattice,
    3,
    (x, y, z, out) => {
      out[0] = warpNoise[0](x, y, z);
      out[1] = warpNoise[1](x, y, z);
      out[2] = warpNoise[2](x, y, z);
    },
    warp,
  );
  const basinNoise = noiseFor('basins', 2, params.basinFrequency);
  const orogenNoise = noiseFor('orogens', 2, params.orogenFrequency);
  const continental = new Float32Array(cellCount * 2);
  latticeField(
    grid,
    lattice,
    2,
    (x, y, z, out) => {
      out[0] = basinNoise(x, y, z);
      out[1] = orogenNoise(x, y, z);
    },
    continental,
  );
  const scratch = new DistanceScratch(grid);

  // 1. Plates.
  const plates = createPlates(grid, rng.fork('plates'), params);
  const plateId = partitionPlates(grid, plates, warp, params.plateWarp);
  report(0.2);

  // 2. Boundaries.
  const b = classifyBoundaries(
    grid,
    plates,
    plateId,
    params.obliquity,
    params.boundarySmoothPasses,
  );
  const { boundary, speed, closing, opposite } = b;
  const isSource = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) isSource[c] = boundary[c] !== BoundaryType.None ? 1 : 0;
  const dB = new Float32Array(cellCount);
  const srcB = new Int32Array(cellCount);
  nearestSourceDistance(grid, isSource, scratch, dB, srcB, {
    region: plateId,
    maxDistance: FEATURE_REACH,
  });
  for (let c = 0; c < cellCount; c++) isSource[c] = boundary[c] === BoundaryType.Divergent ? 1 : 0;
  const dDiv = new Float32Array(cellCount);
  const srcDiv = new Int32Array(cellCount);
  nearestSourceDistance(grid, isSource, scratch, dDiv, srcDiv, {
    region: plateId,
    maxDistance: params.oceanAge,
  });
  // Distances from boundary cell centres plus the sub-cell offset of the true boundary (M3-12),
  // so feature profiles follow the boundary curve between cell centres, not the grid lines.
  const offB = boundaryOffsets(grid, plates, plateId, warp, params.plateWarp);
  for (let c = 0; c < cellCount; c++) {
    const s = srcB[c] as number;
    if (s >= 0) dB[c] = (dB[c] as number) + (offB[s] as number);
    const sd = srcDiv[c] as number;
    if (sd >= 0) dDiv[c] = (dDiv[c] as number) + (offB[sd] as number);
  }
  report(0.45);

  // 3. Crust: plate bias + noise, opened into ocean near fast divergent boundaries.
  const score = new Float64Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    const p = plates[plateId[c] as number] as Plate;
    const noise = crustNoiseField
      ? (crustNoiseField[c] as number)
      : (crustNoise as Noise3)(
          centers[3 * c] as number,
          centers[3 * c + 1] as number,
          centers[3 * c + 2] as number,
        );
    let s = (p.continental ? params.crustBias : -params.crustBias) + params.crustNoise * noise;
    const sd = srcDiv[c] as number;
    if (sd >= 0) {
      const f = (speed[sd] as number) / 5;
      const width = params.riftOpeningWidth * f;
      if (width > 0) s -= params.riftOpening * f * (1 - smoothstep(0, width, dDiv[c] as number));
    }
    score[c] = s;
  }
  const thIndex = Math.min(
    cellCount - 1,
    Math.max(0, Math.floor((1 - params.continentalCrust) * cellCount)),
  );
  const threshold = selectKth(Float64Array.from(score), thIndex);
  const crust = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) crust[c] = (score[c] as number) >= threshold ? 1 : 0;
  fillSmallBasins(grid, crust, Math.round(params.minOceanBasin * cellCount));
  // Distance to the crust edge (cells next to the other crust type are sources, both sides).
  for (let c = 0; c < cellCount; c++) {
    let edge = 0;
    for (let k = 0; k < 8 && edge === 0; k++) {
      const d = neighbours[c * 8 + k] as number;
      if (d !== NO_NEIGHBOUR && crust[d] !== crust[c]) edge = 1;
    }
    isSource[c] = edge;
  }
  const dEdge = new Float32Array(cellCount);
  const srcEdge = new Int32Array(cellCount);
  nearestSourceDistance(grid, isSource, scratch, dEdge, srcEdge, {
    region: crust,
    maxDistance: Math.max(params.slopeWidth, params.interiorWidth),
  });
  report(0.65);

  // 4. Landform of each boundary cell, from the crust on both sides and the motion.
  const landform = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    const type = boundary[c] as number;
    if (type === BoundaryType.None) continue;
    const o = opposite[c] as number;
    const mine = crust[c] === Crust.Continental;
    const theirs = o >= 0 && crust[o] === Crust.Continental;
    let lf: Landform;
    if (type === BoundaryType.Convergent) {
      if (mine && theirs) lf = Landform.Collision;
      else if (mine) lf = Landform.CoastalRange;
      else if (theirs) lf = Landform.Trench;
      else {
        const pm = plates[plateId[c] as number] as Plate;
        const po = plates[plateId[o] as number] as Plate;
        lf = pm.density > po.density ? Landform.Trench : Landform.IslandArc;
      }
    } else if (type === BoundaryType.Divergent) {
      lf = mine ? Landform.Rift : Landform.Ridge;
    } else {
      lf = Landform.Transform;
    }
    landform[c] = lf;
  }
  const along = new Float32Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    if (boundary[c] === BoundaryType.None) continue;
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    along[c] = Math.min(1.3, Math.max(0.25, 0.75 + 0.6 * alongNoise(x, y, z)));
  }

  // 5. Elevation.
  let elevation = new Float32Array(cellCount);
  const uplift = new Float32Array(cellCount);
  const ageSpan = params.oceanAge;
  for (let c = 0; c < cellCount; c++) {
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    const de = dEdge[c] as number;
    let e: number;
    let old = 0;
    if (crust[c] === Crust.Continental) {
      const inland = de === Infinity ? 1 : smoothstep(0, params.interiorWidth, de);
      e = params.coastHeight + params.interiorRise * inland;
      const basin = smoothstep(0, 0.5 * params.interiorWidth, de);
      if (basin > 0) {
        e += params.basinNoise * (continental[2 * c] as number) * basin;
        // Worn ancient fold belts (old sutures): thin ridge lines of a low-frequency noise.
        const r = 1 - Math.abs(continental[2 * c + 1] as number);
        const r2 = r * r;
        old = params.orogenHeight * r2 * r2 * r2 * basin;
      }
    } else {
      const age = Math.min(1, (dDiv[c] as number) / ageSpan); // Infinity (no ridge) -> 1
      const floor = params.ridgeDepth + (params.abyssDepth - params.ridgeDepth) * Math.sqrt(age);
      const s = smoothstep(params.shelfWidth, params.slopeWidth, de);
      e = params.shelfDepth + (floor - params.shelfDepth) * s;
    }
    let up = 0;
    const src = srcB[c] as number;
    const d = dB[c] as number;
    if (src >= 0 && d < FEATURE_REACH) {
      const sp = Math.min(1.6, Math.max(0.25, Math.abs(closing[src] as number) / 5));
      const al = along[src] as number;
      switch (landform[src]) {
        case Landform.Collision:
          up = (0.5 + 0.35 * sp) * al * gauss(d / (0.03 + 0.03 * sp));
          break;
        case Landform.CoastalRange: {
          const d0 = 0.022;
          const w = d < d0 ? 0.014 : 0.024 + 0.01 * sp;
          up = (0.42 + 0.3 * sp) * al * gauss((d - d0) / w);
          break;
        }
        case Landform.Trench:
          e += -(0.22 + 0.14 * sp) * gauss(d / 0.014) + 0.04 * gauss((d - 0.05) / 0.02);
          break;
        case Landform.IslandArc: {
          const islands = smoothstep(-0.35, 0.45, arcNoise(x, y, z));
          up = (0.7 + 0.25 * sp) * (0.3 + 0.7 * islands) * al * gauss((d - 0.024) / 0.013);
          break;
        }
        case Landform.Ridge:
          e += (0.06 + 0.03 * sp) * gauss(d / 0.012);
          break;
        case Landform.Rift:
          e +=
            -(0.17 + 0.08 * sp) * gauss(d / 0.013) +
            (0.09 + 0.04 * sp) * al * gauss((d - 0.035) / 0.018);
          break;
        case Landform.Transform:
          e += -0.035 * gauss(d / 0.009);
          break;
        default:
          break;
      }
    }
    up += old;
    elevation[c] = e + up;
    uplift[c] = up;
  }
  addHotspots(grid, rng.fork('hotspots'), plates, plateId, crust, params, elevation, uplift);
  report(0.85);
  elevation = smoothField(neighbours, elevation, params.smoothPasses);
  // Soft ceiling: high ground saturates toward `peakCeiling` instead of piling up (a plateau
  // flattened by the [-1, 1] clamp), leaving room for the ridged noise detail on top.
  const knee = params.peakKnee;
  const span = params.peakCeiling - knee;
  for (let c = 0; c < cellCount; c++) {
    let e = elevation[c] as number;
    if (e > knee) e = knee + span * (1 - Math.exp(-(e - knee) / span));
    elevation[c] = e < -1 ? -1 : e;
  }

  return {
    plates,
    plateId,
    crust,
    boundary,
    boundarySpeed: speed,
    landform,
    elevation,
    uplift,
  };
}

/** `passes` of a 3 x 3 binomial kernel through the neighbour table (renormalized at corners). */
function smoothField(
  neighbours: Int32Array,
  field: Float32Array<ArrayBuffer>,
  passes: number,
): Float32Array<ArrayBuffer> {
  let src = field;
  let dst = new Float32Array(field.length);
  for (let p = 0; p < passes; p++) {
    for (let c = 0; c < src.length; c++) {
      let sum = 4 * (src[c] as number);
      let w = 4;
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d === NO_NEIGHBOUR) continue;
        const wk = (k & 1) === 0 ? 2 : 1;
        sum += wk * (src[d] as number);
        w += wk;
      }
      dst[c] = sum / w;
    }
    [src, dst] = [dst, src];
  }
  return src;
}

/**
 * Turns connected regions of oceanic crust smaller than `minCells` into continental crust: the
 * crust noise leaves pockets inside continents that would become deep inland seas.
 */
function fillSmallBasins(grid: PlanetGrid, crust: Uint8Array, minCells: number): void {
  const { cellCount, neighbours } = grid;
  const seen = new Uint8Array(cellCount);
  const stack = new Int32Array(cellCount);
  const members = new Int32Array(cellCount);
  for (let start = 0; start < cellCount; start++) {
    if (seen[start] === 1 || crust[start] !== Crust.Oceanic) continue;
    let top = 0;
    let count = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top > 0) {
      const c = stack[--top] as number;
      members[count++] = c;
      for (let k = 0; k < 8; k++) {
        const d = neighbours[c * 8 + k] as number;
        if (d === NO_NEIGHBOUR || seen[d] === 1 || crust[d] !== Crust.Oceanic) continue;
        seen[d] = 1;
        stack[top++] = d;
      }
    }
    if (count < minCells) for (let i = 0; i < count; i++) crust[members[i] as number] = 1;
  }
}

/**
 * Hotspot island chains (Hawaii-like): a few fixed mantle plumes; the plate above carries each
 * volcano away along its motion, so a chain of seamounts trails downstream of the plume, the
 * youngest (tallest) over it. Each volcano is a gaussian bump added to the elevation and uplift
 * (so the noise detail roughens it); weaker on continental crust.
 */
function addHotspots(
  grid: PlanetGrid,
  rng: ReturnType<typeof createRng>,
  plates: readonly Plate[],
  plateId: Uint8Array,
  crust: Uint8Array,
  params: TectonicsParams,
  elevation: Float32Array,
  uplift: Float32Array,
): void {
  const { centers, neighbours } = grid;
  const count = rng.int(params.hotspots[0], params.hotspots[1]);
  const stamp = new Int32Array(grid.cellCount).fill(-1);
  const stack: number[] = [];
  const v = new Float64Array(3);
  let bumpId = 0;
  for (let h = 0; h < count; h++) {
    const z0 = rng.float(-0.85, 0.85);
    const a0 = rng.float(0, 2 * Math.PI);
    const r0 = Math.sqrt(1 - z0 * z0);
    let px = r0 * Math.cos(a0);
    let py = z0;
    let pz = r0 * Math.sin(a0);
    const plate = plates[plateId[grid.cellOf(px, py, pz)] as number] as Plate;
    const chain = rng.int(4, 7);
    const height = rng.float(0.7, 0.95);
    for (let k = 0; k < chain; k++) {
      const hk = height * (1 - k / (chain + 1)) * (k === 0 ? 1 : rng.float(0.75, 1.05));
      const radius = params.hotspotRadius * (k === 0 ? 1.2 : rng.float(0.7, 1.1));
      const cosReach = Math.cos(3 * radius);
      const start = grid.cellOf(px, py, pz);
      stack.length = 0;
      stack.push(start);
      stamp[start] = bumpId;
      while (stack.length > 0) {
        const c = stack.pop() as number;
        const cx = centers[3 * c] as number;
        const cy = centers[3 * c + 1] as number;
        const cz = centers[3 * c + 2] as number;
        const dot = cx * px + cy * py + cz * pz;
        const ang = Math.acos(Math.min(1, dot));
        const bump = hk * gauss(ang / radius) * (crust[c] === Crust.Continental ? 0.35 : 1);
        elevation[c] = (elevation[c] as number) + bump;
        uplift[c] = (uplift[c] as number) + bump;
        for (let m = 0; m < 8; m++) {
          const d = neighbours[c * 8 + m] as number;
          if (d === NO_NEIGHBOUR || stamp[d] === bumpId) continue;
          stamp[d] = bumpId;
          const dd =
            (centers[3 * d] as number) * px +
            (centers[3 * d + 1] as number) * py +
            (centers[3 * d + 2] as number) * pz;
          if (dd >= cosReach) stack.push(d);
        }
      }
      bumpId++;
      // Step downstream along the plate motion (the older volcanoes were carried that way).
      plateVelocity(plate, px, py, pz, v);
      const vl = Math.hypot(v[0] as number, v[1] as number, v[2] as number) || 1;
      const step = params.hotspotSpacing * rng.float(0.8, 1.2);
      px += ((v[0] as number) / vl) * step;
      py += ((v[1] as number) / vl) * step;
      pz += ((v[2] as number) / vl) * step;
      const l = Math.hypot(px, py, pz);
      px /= l;
      py /= l;
      pz /= l;
    }
  }
}
