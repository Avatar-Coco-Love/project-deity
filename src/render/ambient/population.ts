/**
 * Who lives where in the ambient life (M3-16): a pure function of the seed, the cell, the season
 * and (for flights across the sky) the flight's number. Nothing is stored between calls and
 * nothing goes back to the sim. See docs/ARCHITECTURE.md, "Ambient life".
 */

import { type Face, faceUvToSphere, sphereToFaceUvInto } from '../../shared/cubeSphere';
import type { Vec3 } from '../../shared/math';
import { hash32, hashString } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import {
  type SeasonWeights,
  type SurfaceSample,
  createSurfaceSample,
} from '../../world/chunkSurface';
import type { HeightFn } from '../../world/faceMesh';
import { CoastType } from '../../world/planet/coasts';
import type { VegetationSample, World, WorldSeason } from '../../world/worldQuery';
import { hexToLinearRgb } from '../../world/biomes';
import { riverShare } from '../../world/waterFlow';
import { autumnAmount } from '../seasons';
import {
  AMBIENT_WRAP_S,
  type AmbientKind,
  type AmbientSite,
  type AmbientSpot,
  siteWeight,
  spotWeight,
} from './kinds';

const M = PLANET_RADIUS_M;

/** Cells per cube-face side: ~20 m for what lives on the ground, ~210 m for flights. */
export const GROUND_CELLS = 512;
export const SKY_CELLS = 48;

/** The planet queries the ambient life reads. */
export type AmbientWorld = Pick<
  World,
  'biomeAt' | 'waterAt' | 'coastAt' | 'coastExposureAt' | 'temperatureC' | 'vegetationAt'
>;

/** `PlanetLod.surfaceAt`. */
export type SurfaceAt = (
  x: number,
  y: number,
  z: number,
  season: SeasonWeights,
  riverRise: number,
  out: SurfaceSample,
) => boolean;

/**
 * Floats per individual, in the order of the instance attributes: home (m from the anchor) and
 * size; seeds (3 shared by its group, 1 its own); kind, opacity, height, water over it; ground
 * gradient or the way across the sky, bulge of that way; colour; place in its group.
 */
export const STRIDE = 21;
export const AT_POS = 0;
const AT_SEED = 4;
export const AT_STATE = 8;
export const AT_VECTOR = 12;
const AT_COLOR = 16;
const AT_MEMBER = 19;

/** Most individuals one cell can hold (asserted against the registry by a test). */
export const MAX_PER_CELL = 48;

/** The individuals of one cell. */
export interface Brood {
  count: number;
  readonly data: Float32Array;
  /** Identity within the cell: kind and number. */
  readonly ids: Int32Array;
}

export function createBrood(): Brood {
  return {
    count: 0,
    data: new Float32Array(STRIDE * MAX_PER_CELL),
    ids: new Int32Array(MAX_PER_CELL),
  };
}

const UV = new Float64Array(2);

/** Number of the cell of a direction on a lattice of `n` cells per face side. */
export function cellAt(n: number, x: number, y: number, z: number): number {
  const face = sphereToFaceUvInto(x, y, z, UV);
  const i = Math.min(n - 1, Math.floor(((UV[0] as number) + 1) * 0.5 * n));
  const j = Math.min(n - 1, Math.floor(((UV[1] as number) + 1) * 0.5 * n));
  return (face * n + j) * n + i;
}

/** The direction at (`fu`, `fv`) in [0, 1] of a cell. */
export function placeInCell(n: number, cell: number, fu: number, fv: number): Vec3 {
  const i = cell % n;
  const j = Math.floor(cell / n) % n;
  const face = Math.floor(cell / (n * n)) as Face;
  return faceUvToSphere(face, (2 * (i + fu)) / n - 1, (2 * (j + fv)) / n - 1);
}

/** The seasonal state places are read at (`seasonBlendWeights`, `seasonTrendWeights`). */
export interface AmbientSeason {
  readonly blend: ArrayLike<number>;
  readonly trend: ArrayLike<number>;
}

function createSite(): AmbientSite {
  return {
    biome: 0,
    grass: 0,
    tree: 0,
    temperatureC: 0,
    autumn: 0,
    openWater: 0,
    freshWater: 0,
    seaside: 0,
    marsh: 0,
    exposure: 0,
  };
}

const VEGETATION: VegetationSample = {
  cover: 0,
  treeCover: 0,
  shrubCover: 0,
  grassCover: 0,
  dominant: 0,
  woodTPerHa: 0,
  forage: 0,
};

/** Reads a place out of the world. */
function readSite(
  world: AmbientWorld,
  d: Vec3,
  season: AmbientSeason,
  out: AmbientSite,
): AmbientSite {
  const { x, y, z } = d;
  const water = world.waterAt(x, y, z);
  const coast = world.coastAt(x, y, z);
  const plants = world.vegetationAt(x, y, z, undefined, VEGETATION);
  let t = 0;
  let trend = 0;
  for (let k = 0; k < 4; k++) {
    const c = world.temperatureC(x, y, z, k as WorldSeason);
    t += c * (season.blend[k] as number);
    trend += c * (season.trend[k] as number);
  }
  out.biome = world.biomeAt(x, y, z);
  out.grass = plants.grassCover;
  out.tree = plants.treeCover;
  out.temperatureC = t;
  out.autumn = autumnAmount(t, trend);
  out.openWater = water === 'ocean' || water === 'lake' || coast !== CoastType.None ? 1 : 0;
  out.freshWater = water === 'lake' || water === 'river' ? 1 : 0;
  out.seaside = coast !== CoastType.None ? 1 : water === 'ocean' ? 0.6 : 0;
  out.marsh = coast === CoastType.Marsh ? 1 : 0;
  out.exposure = world.coastExposureAt(x, y, z);
  return out;
}

/** What a brood is made from. */
export interface BroodContext {
  readonly seed: number;
  readonly kinds: readonly AmbientKind[];
  /** Per kind: 0 = not out at the moment, so not worth a place. */
  readonly awake: ArrayLike<number>;
  readonly world: AmbientWorld;
  readonly surfaceAt: SurfaceAt;
  /** Height of the visible surface over the radius (world units), anywhere. */
  readonly surfaceHeight: HeightFn;
  readonly radius: number;
  readonly season: AmbientSeason;
  /** As the terrain shader's `uSeasonW` and `uRiverRise`. */
  readonly seasonW: SeasonWeights;
  readonly riverRise: number;
  /** Positions are written in metres from here (in planet radii). */
  readonly anchor: Vec3;
}

const hashes = new Map<string, number>();
const kindHash = (kind: AmbientKind): number => {
  let h = hashes.get(kind.key);
  if (h === undefined) hashes.set(kind.key, (h = hashString(kind.key)));
  return h;
};
const colors = new Map<number, readonly number[]>();
const linear = (hex: number): readonly number[] => {
  let c = colors.get(hex);
  if (!c) colors.set(hex, (c = hexToLinearRgb(hex)));
  return c;
};

/** Draws of one group or member: `luck(i)` in [0, 1). */
let base = 0;
const luck = (i: number): number => hash32(base, i) / 0x1_0000_0000;

const SITE = createSite();
const SPOT: AmbientSpot = { waterDepthM: 0, river: 0, slope: 0 };
const SAMPLE = createSurfaceSample();

/** Samples the drawn surface at `d` into `SAMPLE` and `SPOT`; false = none drawn. */
function sampleSpot(c: BroodContext, d: Vec3): boolean {
  if (!c.surfaceAt(d.x, d.y, d.z, c.seasonW, c.riverRise, SAMPLE)) return false;
  // A local depth of 0: no lake or river in this chunk, not a shore.
  SPOT.waterDepthM =
    SAMPLE.localDepthM === 0 ? SAMPLE.seaDepthM : Math.max(SAMPLE.seaDepthM, SAMPLE.localDepthM);
  SPOT.river = Math.max(SAMPLE.ribbon, SAMPLE.localDepthM > 0 ? riverShare(SAMPLE.flow) : 0);
  const up = Math.max(0.05, SAMPLE.nx * d.x + SAMPLE.ny * d.y + SAMPLE.nz * d.z);
  SPOT.slope = Math.sqrt(Math.max(0, 1 - up * up)) / up;
  return true;
}

/** Whether a shoal can go round `d` at `reach` metres without leaving its water. */
function waterAround(c: BroodContext, kind: AmbientKind, d: Vec3, reach: number): boolean {
  const l = Math.hypot(d.x, d.z) || 1;
  const e = { x: d.z / l, y: 0, z: -d.x / l };
  const n = { x: d.y * e.z, y: d.z * e.x - d.x * e.z, z: -d.y * e.x };
  for (let k = 0; k < 6; k++) {
    const a = (reach / M) * Math.cos((k * Math.PI) / 3);
    const b = (reach / M) * Math.sin((k * Math.PI) / 3);
    const p = { x: d.x + a * e.x + b * n.x, y: d.y + b * n.y, z: d.z + a * e.z + b * n.z };
    const pl = Math.hypot(p.x, p.y, p.z);
    p.x /= pl;
    p.y /= pl;
    p.z /= pl;
    if (!sampleSpot(c, p) || SPOT.waterDepthM < kind.heightM[1] + 0.1 || SPOT.river > 0.5) {
      return false;
    }
  }
  return true;
}

/**
 * How much higher (m) an insect with its home at `d`, `r` (planet radii), has to fly to clear the
 * ground and water anywhere on its beat (a square of `reach` metres to each side), when it follows
 * the gradient (gx, gy, gz) there.
 */
function liftOver(
  c: BroodContext,
  d: Vec3,
  r: number,
  reach: number,
  gx: number,
  gy: number,
  gz: number,
): number {
  const l = Math.hypot(d.x, d.z) || 1;
  const ex = d.z / l;
  const ez = -d.x / l;
  let lift = 0;
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const a = (0.5 * i * reach) / M;
      const b = (0.5 * j * reach) / M;
      PROBE.x = d.x + a * ex + b * d.y * ez;
      PROBE.y = d.y + b * (d.z * ex - d.x * ez);
      PROBE.z = d.z + a * ez - b * d.y * ex;
      const rise = (PROBE.x - d.x) * gx + (PROBE.y - d.y) * gy + (PROBE.z - d.z) * gz;
      const pl = Math.hypot(PROBE.x, PROBE.y, PROBE.z);
      PROBE.x /= pl;
      PROBE.y /= pl;
      PROBE.z /= pl;
      if (!sampleSpot(c, PROBE)) continue;
      lift = Math.max(lift, (surfaceRadius(c) - r - rise) * M);
    }
  }
  return lift;
}
const PROBE = { x: 0, y: 0, z: 0 };

/** Radius (planet radii) of the ground or water last sampled. */
const surfaceRadius = (c: BroodContext): number =>
  SAMPLE.r / c.radius + Math.max(0, SAMPLE.localDepthM, SAMPLE.seaDepthM) / M;

function push(out: Brood, id: number): number {
  if (out.count === MAX_PER_CELL) return -1;
  out.ids[out.count] = id;
  return STRIDE * out.count++;
}

/** Fills in what every individual has; `own` = its own draws start here. */
function describe(
  out: Brood,
  at: number,
  kind: AmbientKind,
  row: number,
  shared: readonly [number, number, number],
  own: number,
): void {
  const o = out.data;
  o[at + AT_POS + 3] = kind.sizeM * (0.82 + 0.36 * luck(own));
  o[at + AT_SEED] = shared[0];
  o[at + AT_SEED + 1] = shared[1];
  o[at + AT_SEED + 2] = shared[2];
  o[at + AT_SEED + 3] = luck(own + 1);
  o[at + AT_STATE] = row;
  o[at + AT_STATE + 1] = 1;
  const rgb = linear(kind.colors[Math.floor(luck(own + 2) * kind.colors.length)] as number);
  o[at + AT_COLOR] = rgb[0] as number;
  o[at + AT_COLOR + 1] = rgb[1] as number;
  o[at + AT_COLOR + 2] = rgb[2] as number;
}

const mix = (r: readonly [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;

/**
 * The insects, fish and leaves of a ground cell. Returns false (and an empty brood) where the
 * terrain is not drawn yet.
 */
export function groundBrood(c: BroodContext, cell: number, out: Brood): boolean {
  out.count = 0;
  readSite(c.world, placeInCell(GROUND_CELLS, cell, 0.5, 0.5), c.season, SITE);
  for (let row = 0; row < c.kinds.length; row++) {
    const kind = c.kinds[row] as AmbientKind;
    if (kind.motion === 'fly' || c.awake[row] === 0) continue;
    const density = siteWeight(kind, SITE);
    if (density === 0) continue;
    for (let g = 0; g < Math.ceil(kind.perCell); g++) {
      base = hash32(c.seed, kindHash(kind), cell, g);
      if (luck(0) >= density * Math.min(1, kind.perCell - g)) continue;
      const swims = kind.motion === 'swim';
      let home: Vec3 | null = null;
      for (let k = 0; k < (kind.tries ?? 1) && !home; k++) {
        // Draws 100 and up: clear of those of the members.
        const at = placeInCell(GROUND_CELLS, cell, luck(100 + 3 * k), luck(101 + 3 * k));
        if (!sampleSpot(c, at)) {
          out.count = 0;
          return false;
        }
        if (luck(102 + 3 * k) >= spotWeight(kind, SPOT)) continue;
        if (!swims || waterAround(c, kind, at, 1.4 * kind.rangeM)) home = at;
      }
      if (!home) continue;
      const d = home;
      sampleSpot(c, d);
      const water = Math.max(0, SAMPLE.localDepthM, SAMPLE.seaDepthM);
      let r = surfaceRadius(c);
      // Ground gradient: metres up per metre along each axis; none over water.
      const up = Math.max(0.3, SAMPLE.nx * d.x + SAMPLE.ny * d.y + SAMPLE.nz * d.z);
      const k = water > 0 || kind.motion === 'dart' ? 0 : 1;
      const gx = k * (d.x - SAMPLE.nx / up);
      const gy = k * (d.y - SAMPLE.ny / up);
      const gz = k * (d.z - SAMPLE.nz / up);
      if (kind.motion === 'dart' || kind.motion === 'flutter' || kind.motion === 'glow') {
        r += liftOver(c, d, r, kind.rangeM, gx, gy, gz) / M;
      }
      const shared = [luck(4), luck(5), luck(6)] as const;
      const members = Math.floor(mix([kind.members[0], kind.members[1] + 1], luck(7)));
      for (let m = 0; m < members; m++) {
        const at = push(out, row * 1024 + g * 32 + m);
        if (at < 0) return true;
        const own = 8 + 8 * m;
        describe(out, at, kind, row, shared, own);
        const o = out.data;
        const height = mix(kind.heightM, luck(own + 3));
        const h = r + (swims ? -height : height) / M;
        // A leaf's home is where it lands: its height is what it falls through.
        const falls = kind.motion === 'fall';
        o[at + AT_POS] = (d.x * (falls ? r : h) - c.anchor.x) * M;
        o[at + AT_POS + 1] = (d.y * (falls ? r : h) - c.anchor.y) * M;
        o[at + AT_POS + 2] = (d.z * (falls ? r : h) - c.anchor.z) * M;
        o[at + AT_STATE + 2] = height;
        o[at + AT_STATE + 3] = swims ? height : 0;
        o[at + AT_VECTOR] = gx;
        o[at + AT_VECTOR + 1] = gy;
        o[at + AT_VECTOR + 2] = gz;
        o[at + AT_VECTOR + 3] = 0;
        // Seconds behind the first (as a share of the clock's round), and metres to the side.
        o[at + AT_MEMBER] = (0.5 * m + 0.9 * luck(own + 4)) / AMBIENT_WRAP_S;
        o[at + AT_MEMBER + 1] = members > 1 ? 1.6 * (luck(own + 5) - 0.5) : 0;
      }
    }
  }
  return true;
}

/** Which flight of `kind` a sky cell is on when the ambient clock reads `clockS`. */
export function flightNumber(
  seed: number,
  kind: AmbientKind,
  cell: number,
  clockS: number,
): number {
  return Math.floor((kind.cycles * clockS) / AMBIENT_WRAP_S + flightPhase(seed, kind, cell));
}
function flightPhase(seed: number, kind: AmbientKind, cell: number): number {
  base = hash32(seed, kindHash(kind), cell);
  return luck(0);
}

const PROBES = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] as const;

/** The birds of flight `flight` of kind `row` over a sky cell: one loose group on one way. */
export function skyBrood(
  c: BroodContext,
  row: number,
  cell: number,
  flight: number,
  out: Brood,
): void {
  out.count = 0;
  const kind = c.kinds[row] as AmbientKind;
  const phase = flightPhase(c.seed, kind, cell);
  base = hash32(c.seed, kindHash(kind), cell, flight, 1);
  const d = placeInCell(SKY_CELLS, cell, luck(1), luck(2));
  readSite(c.world, d, c.season, SITE);
  if (luck(0) >= siteWeight(kind, SITE) * kind.perCell) return;
  // The way: straight ahead along a tangent, over the ground by its height at both ends...
  const l = Math.hypot(d.x, d.z) || 1;
  const e = { x: d.z / l, y: 0, z: -d.x / l };
  const n = { x: d.y * e.z, y: d.z * e.x - d.x * e.z, z: -d.y * e.x };
  const angle = 2 * Math.PI * luck(3);
  const [ca, sa] = [Math.cos(angle), Math.sin(angle)];
  const w = { x: ca * e.x + sa * n.x, y: sa * n.y, z: ca * e.z + sa * n.z };
  const height = mix(kind.heightM, luck(4));
  const need: number[] = [];
  const dirs: Vec3[] = [];
  for (const s of PROBES) {
    const a = ((s - 0.5) * kind.rangeM) / M;
    const p = { x: d.x + a * w.x, y: d.y + a * w.y, z: d.z + a * w.z };
    const pl = Math.hypot(p.x, p.y, p.z);
    p.x /= pl;
    p.y /= pl;
    p.z /= pl;
    dirs.push(p);
    need.push(1 + c.surfaceHeight(p.x, p.y, p.z) / c.radius + height / M);
  }
  const last = PROBES.length - 1;
  const [a, b] = [dirs[0] as Vec3, dirs[last] as Vec3];
  const [ra, rb] = [need[0] as number, need[last] as number];
  // ... and arched as far as hills in between ask for.
  let bulge = 0;
  for (let k = 1; k < last; k++) {
    const s = PROBES[k] as number;
    const x = a.x * ra * (1 - s) + b.x * rb * s;
    const y = a.y * ra * (1 - s) + b.y * rb * s;
    const z = a.z * ra * (1 - s) + b.z * rb * s;
    const short = (need[k] as number) - Math.hypot(x, y, z);
    bulge = Math.max(bulge, (short * M) / (4 * s * (1 - s)));
  }
  const shared = [phase, luck(5), luck(6)] as const;
  const members = Math.floor(mix([kind.members[0], kind.members[1] + 1], luck(7)));
  for (let m = 0; m < members; m++) {
    const at = push(out, row * 1024 + m);
    if (at < 0) return;
    const own = 8 + 8 * m;
    describe(out, at, kind, row, shared, own);
    const o = out.data;
    const lift = 3 * luck(own + 3);
    o[at + AT_POS] = (a.x * (ra + lift / M) - c.anchor.x) * M;
    o[at + AT_POS + 1] = (a.y * (ra + lift / M) - c.anchor.y) * M;
    o[at + AT_POS + 2] = (a.z * (ra + lift / M) - c.anchor.z) * M;
    o[at + AT_STATE + 2] = height + lift;
    o[at + AT_STATE + 3] = 0;
    o[at + AT_VECTOR] = (b.x * rb - a.x * ra) * M;
    o[at + AT_VECTOR + 1] = (b.y * rb - a.y * ra) * M;
    o[at + AT_VECTOR + 2] = (b.z * rb - a.z * ra) * M;
    o[at + AT_VECTOR + 3] = bulge;
    // Metres behind the first and to the side: a loose wedge.
    const side = m % 2 === 0 ? 1 : -1;
    const rank = Math.ceil(m / 2);
    o[at + AT_MEMBER] = 4.5 * rank + 3 * luck(own + 4);
    o[at + AT_MEMBER + 1] = side * (4 * rank + 2.5 * luck(own + 5));
  }
}
