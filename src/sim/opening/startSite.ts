/**
 * Opening of the game (M4-02): a good place for the first effigy, on every planet. Pure and
 * deterministic: a function of the planet alone. See docs/ARCHITECTURE.md, "Effigies".
 */

import { localEastNorth } from '../../shared/cubeSphere';
import { smoothstep } from '../../shared/math';
import type { SurfacePoint } from '../../shared/types';
import { Biome } from '../../world/biomes';
import {
  createWorld,
  fertilityMoisture,
  fertilityTemperature,
  type World,
  type WorldSeason,
} from '../../world/worldQuery';
import { sunDirection } from '../clock';
import { EFFIGY_MAX_SLOPE, effigyRevealRadius, groundRefusal } from '../effigies';
import { DEFAULT_START_TICK } from '../sim';

/** Radius (radians, ~570 m) revealed around the start site before any effigy stands. */
export const START_GLIMPSE_RAD = 0.09;
/** Steepest start site (rise over run), if the planet has one. */
export const START_MAX_SLOPE = 0.12;

/** Points compared, spread evenly over the planet (~420 m apart). */
const CANDIDATES = 3000;
/** Rings looked at around a candidate (radians) and points per ring. */
const RINGS = [0.045, START_GLIMPSE_RAD] as const;
const PER_RING = 8;
/** Share of the planet's land from which on a start site is no longer marked down for its reach. */
const ENOUGH_LAND = 0.5;
const SEASONS: readonly WorldSeason[] = [0, 1, 2, 3];

/** Point `i` of an even (golden angle) spread. */
function spread(i: number): SurfacePoint {
  const y = 1 - (2 * i + 1) / CANDIDATES;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return { x: r * Math.sin(a), y, z: r * Math.cos(a) };
}

/**
 * For each point, the share of all of them that a chain of effigies started there can get to: each
 * next one stands inside the reveal of one before. Seas wider than that cannot be crossed.
 */
export function effigyReach(points: readonly SurfacePoint[]): number[] {
  const near = Math.cos(effigyRevealRadius(1));
  const share = new Array<number>(points.length).fill(0);
  const left = new Set(points.keys());
  for (const first of left) {
    left.delete(first);
    const chain = [first];
    // Grows while it is walked.
    for (const i of chain) {
      const a = points[i] as SurfacePoint;
      for (const j of left) {
        const b = points[j] as SurfacePoint;
        if (a.x * b.x + a.y * b.y + a.z * b.z < near) continue;
        left.delete(j);
        chain.push(j);
      }
    }
    for (const i of chain) share[i] = chain.length / points.length;
  }
  return share;
}

/**
 * Places where the game can open, the best first: gentle, habitable land with land around it, a river near if possible, and
 * on the morning side of the planet at the default start tick (so the first look is not at night),
 * and not on an island that effigies cannot leave (M4-06).
 * Every one can carry an effigy; there are none only on a planet without such ground. `world` should
 * have the detailed terrain; candidates are compared on the planet fields alone (~20-45 ms) and only
 * the best are checked on it.
 */
export function findStartSites(world: World, count: number): readonly SurfacePoint[] {
  const coarse = createWorld(world.view);
  const sun = sunDirection(DEFAULT_START_TICK);
  const EN = [0, 0, 0, 0, 0, 0];
  const ranked: { p: SurfacePoint; score: number }[] = [];
  const dry: SurfacePoint[] = [];
  for (let i = 0; i < CANDIDATES; i++) {
    const p = spread(i);
    if (coarse.waterAt(p.x, p.y, p.z) !== 'none') continue;
    if (coarse.slopeAt(p.x, p.y, p.z) <= EFFIGY_MAX_SLOPE) dry.push(p);
  }
  const reach = effigyReach(dry);
  for (const [i, p] of dry.entries()) {
    const { x, y, z } = p;
    const biome = coarse.biomeAt(x, y, z);
    if (biome === Biome.Snow || biome === Biome.SeaIce) continue;
    const warmest = Math.max(...SEASONS.map((s) => coarse.temperatureC(x, y, z, s)));
    const living =
      fertilityTemperature(warmest) *
      fertilityMoisture(coarse.precipitationMm(x, y, z), Infinity) *
      (biome === Biome.Mountain ? 0.3 : 1);
    if (living < 0.05) continue;
    localEastNorth(x, y, z, EN);
    const [ex, ey, ez, nx, ny, nz] = EN as [number, number, number, number, number, number];
    let land = 0;
    let river = 0;
    for (const r of RINGS) {
      for (let k = 0; k < PER_RING; k++) {
        const a = ((2 * Math.PI) / PER_RING) * k;
        const e = Math.sin(a) * r;
        const n = Math.cos(a) * r;
        const qx = x + ex * e + nx * n;
        const qy = y + ey * e + ny * n;
        const qz = z + ez * e + nz * n;
        const l = Math.hypot(qx, qy, qz);
        const water = coarse.waterAt(qx / l, qy / l, qz / l);
        if (water === 'river') river = 1;
        if (water === 'none' || water === 'river') land++;
      }
    }
    const share = land / (RINGS.length * PER_RING);
    const flat = 1 - smoothstep(0.05, 0.3, coarse.slopeAt(x, y, z));
    // Morning: the sun well up and still climbing (it moves west, so it stands in the east).
    const up = smoothstep(0.2, 0.6, x * sun.x + y * sun.y + z * sun.z);
    const climbing = ex * sun.x + ey * sun.y + ez * sun.z > 0 ? 1 : 0.5;
    const roam = Math.min(1, (reach[i] as number) / ENOUGH_LAND);
    const score =
      roam *
      living *
      share *
      share *
      (0.1 + 0.9 * flat) *
      (0.1 + 0.9 * up * climbing) *
      (1 + 0.2 * river);
    ranked.push({ p, score });
  }
  // Ties keep the order of the spread (the sort is stable).
  ranked.sort((a, b) => b.score - a.score);
  const sites: SurfacePoint[] = [];
  for (const { p } of ranked) {
    if (sites.length >= count) break;
    if (groundRefusal(world, p) === null && world.slopeAt(p.x, p.y, p.z) <= START_MAX_SLOPE) {
      sites.push(p);
    }
  }
  if (sites.length > 0) return sites;
  const any = ranked.find(({ p }) => groundRefusal(world, p) === null);
  if (any) return [any.p];
  for (let i = 0; i < CANDIDATES; i++)
    if (groundRefusal(world, spread(i)) === null) return [spread(i)];
  return [];
}

/** The best of {@link findStartSites}. */
export const findStartSite = (world: World): SurfacePoint | null =>
  findStartSites(world, 1)[0] ?? null;
