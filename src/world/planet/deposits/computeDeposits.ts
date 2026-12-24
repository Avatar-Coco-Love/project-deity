/**
 * The `deposits` planet stage (M5-01): what each land cell holds, from the finished geology,
 * hydrology and climate, which it never changes. Pure; all randomness from the given RNG. See
 * docs/ARCHITECTURE.md, "Deposits and fish".
 */

import type { Rng } from '../../../shared/rng';
import { PLANET_RADIUS_M, elevationToMetres } from '../../../shared/scale';
import { Biome } from '../../biomes';
import { createCellSlope } from '../../cellSlope';
import { createSimplex3 } from '../../noise';
import type { PlanetGrid } from '../../planetGrid';
import { KM2_PER_SR, floodFromOcean } from '../hydrology';
import type { PlanetFields } from '../planetData';
import { Landform } from '../tectonics';
import { DistanceScratch, nearestSourceDistance } from '../tectonics/graph';
import { DEPOSITS, type DepositSite, type VeinRule } from './registry';

export type DepositInputs = Pick<
  PlanetFields,
  | 'elevation'
  | 'elevationBase'
  | 'uplift'
  | 'landform'
  | 'lakeId'
  | 'river'
  | 'discharge'
  | 'coast'
  | 'biome'
  | 'precipitationAnnual'
> & { readonly temperatureSeasons: readonly Float32Array[] };

export interface DepositFields {
  /** `DepositType` per cell. */
  readonly deposit: Uint8Array;
  /** 1..255 where there is a deposit (see `depositTonnes`), else 0. */
  readonly depositRichness: Uint8Array;
}

/** Wide deposits poorer than this are left out. */
const MIN_RICHNESS = 0.12;
/** Size of the patches of `DepositSite.patch`, m. */
const PATCH_M = 420;
/** How far (m) a plate boundary's belt of ore reaches, and the width of the belt's core. */
const BELT_M = 700;
/** Uplift (normalized) from which ground far from the boundaries is a worn range. */
const OLD_BELT_UPLIFT = 0.12;

const LANDFORMS = Object.values(Landform);

export function computeDeposits(grid: PlanetGrid, f: DepositInputs, rng: Rng): DepositFields {
  const n = grid.cellCount;
  const { neighbours, centers } = grid;
  const deposit = new Uint8Array(n);
  const depositRichness = new Uint8Array(n);
  const land = new Uint8Array(n);
  let landKm2 = 0;
  for (let c = 0; c < n; c++) {
    if ((f.elevation[c] as number) < 0 || (f.lakeId[c] as number) >= 0) continue;
    if (f.biome[c] === Biome.Snow) continue;
    land[c] = 1;
    landKm2 += (grid.areas[c] as number) * KM2_PER_SR;
  }
  const put = (c: number, type: number, richness: number): void => {
    deposit[c] = type;
    depositRichness[c] = 1 + Math.round(254 * Math.min(1, richness));
  };

  // Veins first; the wide deposits fill what is left.
  const belts = beltsOf(grid, f, land);
  DEPOSITS.forEach((d, type) => {
    if (d?.vein) layVeins(grid, belts, deposit, landKm2, d.vein, rng, (c, r) => put(c, type, r));
  });

  const wide = DEPOSITS.flatMap((d, type) => (d?.spread ? [{ type, spread: d.spread }] : []));
  const slopeOf = createCellSlope(grid, f.elevation);
  const patch = createSimplex3(rng.fork('patches').seed);
  const freq = PLANET_RADIUS_M / PATCH_M;
  // Basins of the land before the rivers, which drained most of their lakes.
  const { filled } = floodFromOcean(grid, f.elevationBase);
  const site: DepositSite = {
    slope: 0,
    incisionM: 0,
    heightM: 0,
    coast: 0,
    river: 0,
    lakeShore: false,
    basinM: 0,
    rainMm: 0,
    warmestC: 0,
    patch: 0,
  };
  for (let c = 0; c < n; c++) {
    if (land[c] === 0 || deposit[c] !== 0) continue;
    const base = f.elevationBase[c] as number;
    site.slope = slopeOf(c);
    site.heightM = elevationToMetres(f.elevation[c] as number);
    site.incisionM = elevationToMetres(base) - site.heightM;
    site.coast = f.coast[c] as number;
    site.basinM = elevationToMetres(Math.max(0, (filled[c] as number) - base));
    site.rainMm = f.precipitationAnnual[c] as number;
    site.warmestC = -Infinity;
    for (const t of f.temperatureSeasons) site.warmestC = Math.max(site.warmestC, t[c] as number);
    site.river = f.river[c] === 1 ? (f.discharge[c] as number) : 0;
    site.lakeShore = false;
    for (let k = 0; k < 8; k++) {
      const m = neighbours[8 * c + k] as number;
      if (m < 0) continue;
      if (f.river[m] === 1) site.river = Math.max(site.river, f.discharge[m] as number);
      if ((f.lakeId[m] as number) >= 0) site.lakeShore = true;
    }
    site.patch = patch(
      freq * (centers[3 * c] as number),
      freq * (centers[3 * c + 1] as number),
      freq * (centers[3 * c + 2] as number),
    );
    let best = MIN_RICHNESS;
    for (const { type, spread } of wide) {
      const r = spread(site);
      if (r > best) {
        best = r;
        put(c, type, r);
      }
    }
  }
  return { deposit, depositRichness };
}

/** Where ore can be: how strongly each cell belongs to a mountain belt, and to which kind. */
interface Belts {
  /** Landform of the plate boundary whose belt the cell is in; `None` in a worn range. */
  readonly landform: Uint8Array;
  /** Nearest boundary cell of that belt, -1 in a worn range. */
  readonly source: Int32Array;
  /** 0 = no ore. */
  readonly strength: Float32Array;
}

function beltsOf(grid: PlanetGrid, f: DepositInputs, land: Uint8Array): Belts {
  const n = grid.cellCount;
  const used = LANDFORMS.filter((l) => DEPOSITS.some((d) => d?.vein?.belts[l]));
  const dist = new Float32Array(n);
  const source = new Int32Array(n);
  nearestSourceDistance(
    grid,
    Uint8Array.from(f.landform, (l) => (used.includes(l as Landform) ? 1 : 0)),
    new DistanceScratch(grid),
    dist,
    source,
    { maxDistance: BELT_M / PLANET_RADIUS_M },
  );
  const landform = new Uint8Array(n);
  const strength = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (land[c] === 0) continue;
    const s = source[c] as number;
    if (s >= 0) {
      landform[c] = f.landform[s] as number;
      strength[c] = 1 - ((dist[c] as number) * PLANET_RADIUS_M) / BELT_M;
    } else {
      strength[c] = Math.max(0, (f.uplift[c] as number) - OLD_BELT_UPLIFT) * 5;
    }
  }
  return { landform, source, strength };
}

/**
 * Lays the veins of one ore: starting cells drawn by weight (of equal weight all are equally
 * likely), at least `spacingM` apart, and from each a vein along the range, rich in the middle.
 */
function layVeins(
  grid: PlanetGrid,
  belts: Belts,
  deposit: Uint8Array,
  landKm2: number,
  rule: VeinRule,
  rng: Rng,
  put: (cell: number, richness: number) => void,
): void {
  const { centers, neighbours } = grid;
  const weight = (c: number): number => {
    const s = belts.strength[c] as number;
    if (!(s > 0) || deposit[c] !== 0) return 0;
    const l = belts.landform[c] as Landform;
    return s * (l === Landform.None ? rule.oldBelt : (rule.belts[l] ?? 0));
  };
  const drawn: { cell: number; key: number }[] = [];
  for (let c = 0; c < grid.cellCount; c++) {
    const w = weight(c);
    if (w > 0) drawn.push({ cell: c, key: -Math.log(1 - rng.next()) / w });
  }
  drawn.sort((a, b) => a.key - b.key || a.cell - b.cell);

  const at = (c: number): Vec => [
    centers[3 * c] as number,
    centers[3 * c + 1] as number,
    centers[3 * c + 2] as number,
  ];
  const near = Math.cos(rule.spacingM / PLANET_RADIUS_M);
  const starts: Vec[] = [];
  const wanted = Math.max(1, Math.round(rule.perKm2 * landKm2));
  for (const { cell } of drawn) {
    if (starts.length >= wanted) break;
    const p = at(cell);
    if (deposit[cell] !== 0 || starts.some((s) => dot(s, p) > near)) continue;
    starts.push(p);
    const rich = rng.float(0.45, 1);
    const length = rng.int(rule.length[0], rule.length[1]);
    // Along the range: across the way to its plate boundary.
    const s = belts.source[cell] as number;
    const to: Vec =
      s >= 0 && s !== cell ? at(s) : [rng.float(-1, 1), rng.float(-1, 1), rng.float(-1, 1)];
    const along = cross(p, to);
    put(cell, rich);
    for (const side of [1, -1]) {
      let heading: Vec = [side * along[0], side * along[1], side * along[2]];
      let c = cell;
      const steps = side > 0 ? length >> 1 : (length - 1) >> 1;
      for (let i = 1; i <= steps; i++) {
        const from = at(c);
        const l = Math.hypot(...heading) || 1;
        let next = -1;
        let best = 0;
        let beside = -1;
        for (let k = 0; k < 8; k++) {
          const m = neighbours[8 * c + k] as number;
          if (m < 0 || weight(m) <= 0) continue;
          const d = minus(at(m), from);
          const ahead = dot(d, heading) / (l * Math.hypot(...d));
          const score = ahead + 0.35 * rng.next();
          if (ahead > 0.4 && score > best) {
            best = score;
            next = m;
          } else if (Math.abs(ahead) <= 0.4) beside = m;
        }
        const r = rich * (1 - (0.6 * i) / (steps + 1));
        if (beside >= 0 && rng.bool(0.6)) put(beside, 0.6 * r);
        if (next < 0) break;
        put(next, r);
        const d = minus(at(next), from);
        const dl = Math.hypot(...d);
        heading = [0, 1, 2].map(
          (k) => (0.6 * (heading[k] as number)) / l + (0.4 * (d[k] as number)) / dl,
        ) as unknown as Vec;
        c = next;
      }
    }
  }
}

type Vec = readonly [number, number, number];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
