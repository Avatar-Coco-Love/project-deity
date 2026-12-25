/**
 * Where a group can live (M5-03). Pure and deterministic: a function of the world, the fog, the
 * effigies and the other homes. See docs/ARCHITECTURE.md, "Settlements".
 */

import { localEastNorth } from '../../shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { SurfacePoint } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import { SITE_PARAMS } from './params';

/** The world queries the rules need. */
export type SettlementWorld = Pick<
  World,
  'standingWaterAt' | 'slopeAt' | 'elevationM' | 'fertilityAt' | 'freshWaterDistanceM'
>;

export interface SiteSearch {
  readonly world: SettlementWorld;
  readonly isRevealed: (x: number, y: number, z: number) => boolean;
  readonly effigies: readonly SurfacePoint[];
  /** The homes of the other settlements. */
  readonly homes: readonly SurfacePoint[];
}

/** Whether two unit directions are nearer than `metres` along the ground. */
export function isWithin(a: SurfacePoint, b: SurfacePoint, metres: number): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 2 * Math.sin(metres / PLANET_RADIUS_M / 2);
}

/** Calls of `at(east, north)` give the point so many metres from `p`. */
function around(p: SurfacePoint): (east: number, north: number) => SurfacePoint {
  const f = [0, 0, 0, 0, 0, 0];
  localEastNorth(p.x, p.y, p.z, f);
  const [ex, ey, ez, nx, ny, nz] = f as [number, number, number, number, number, number];
  return (east, north) => {
    // Gnomonic: straight lines stay straight, and distances agree to 1% within 1 km.
    const e = east / PLANET_RADIUS_M;
    const n = north / PLANET_RADIUS_M;
    const x = p.x + ex * e + nx * n;
    const y = p.y + ey * e + ny * n;
    const z = p.z + ez * e + nz * n;
    const l = Math.hypot(x, y, z);
    return { x: x / l, y: y / l, z: z / l };
  };
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** A grid over a disc, in an order that soon has points everywhere: water is found early. */
function discOffsets(radiusM: number): readonly (readonly [number, number])[] {
  const step = SITE_PARAMS.waterStepM;
  const k = Math.ceil(radiusM / step);
  const grid: [number, number][] = [];
  for (let i = -k; i <= k; i++) {
    for (let j = -k; j <= k; j++) {
      if (Math.hypot(i, j) * step <= radiusM) grid.push([i * step, j * step]);
    }
  }
  let stride = Math.round(grid.length * 0.618);
  while (gcd(stride, grid.length) !== 1) stride++;
  return grid.map((_, i) => grid[(i * stride) % grid.length] as [number, number]);
}

const GROUND = discOffsets(SITE_PARAMS.radiusM);
const GROUND_AND_MARGIN = discOffsets(SITE_PARAMS.radiusM + SITE_PARAMS.dryMarginM);

function isDry(
  world: Pick<World, 'standingWaterAt'>,
  home: SurfacePoint,
  offsets: readonly (readonly [number, number])[],
): boolean {
  const at = around(home);
  return offsets.every(([e, n]) => {
    const { x, y, z } = at(e, n);
    return world.standingWaterAt(x, y, z) === 'none';
  });
}

/** Whether the ground of a settlement at `home` is free of water, without the margin. */
export function isHomeDry(world: Pick<World, 'standingWaterAt'>, home: SurfacePoint): boolean {
  return isDry(world, home, GROUND);
}

const EDGE = Array.from({ length: 8 }, (_, i) => {
  const a = (Math.PI / 4) * i;
  return [Math.sin(a) * SITE_PARAMS.radiusM, Math.cos(a) * SITE_PARAMS.radiusM] as const;
});

/** All rules but the water in the ground around: cheap ones first. */
function isFit({ world, isRevealed, effigies, homes }: SiteSearch, p: SurfacePoint): boolean {
  const { effigyClearM, spacingM, maxSlope, maxStepM } = SITE_PARAMS;
  if (!isRevealed(p.x, p.y, p.z)) return false;
  if (effigies.some((e) => isWithin(e, p, effigyClearM))) return false;
  if (homes.some((h) => isWithin(h, p, spacingM))) return false;
  if (world.standingWaterAt(p.x, p.y, p.z) !== 'none') return false;
  if (!(world.slopeAt(p.x, p.y, p.z) <= maxSlope)) return false;
  const at = around(p);
  const middle = world.elevationM(p.x, p.y, p.z);
  return EDGE.every(([e, n]) => {
    const q = at(e, n);
    return (
      isRevealed(q.x, q.y, q.z) && Math.abs(world.elevationM(q.x, q.y, q.z) - middle) <= maxStepM
    );
  });
}

/** Whether a group could live at the unit direction `p`. */
export function isSite(search: SiteSearch, p: SurfacePoint): boolean {
  return isFit(search, p) && isDry(search.world, p, GROUND_AND_MARGIN);
}

/**
 * The best place to live around `near`, or null: fertile ground with fresh water close by, not far
 * from `near`. The ground is looked at only where it could still beat the best found.
 */
export function findSite(search: SiteSearch, near: SurfacePoint): SurfacePoint | null {
  const { bands, ringM, arcM, freshWaterScaleM, nearScaleM, worthwhile } = SITE_PARAMS;
  const { world } = search;
  const at = around(near);
  for (const [from, to] of bands) {
    const places: { p: SurfacePoint; most: number }[] = [];
    for (let r = from; r <= to; r += ringM) {
      const count = Math.round((2 * Math.PI * r) / arcM);
      for (let i = 0; i < count; i++) {
        const a = (2 * Math.PI * i) / count;
        const p = at(Math.sin(a) * r, Math.cos(a) * r);
        const water = Math.exp(-world.freshWaterDistanceM(p.x, p.y, p.z) / freshWaterScaleM);
        // On the most fertile ground.
        places.push({ p, most: (0.3 + 0.7 * water) * Math.exp(-r / nearScaleM) });
      }
    }
    // The sort is stable: ties keep the order of the rings.
    places.sort((a, b) => b.most - a.most);
    let best: SurfacePoint | null = null;
    /** What another place must have to be worth it. */
    let enough = 0;
    for (const { p, most } of places) {
      if (most <= enough) break;
      if (!isFit(search, p)) continue;
      const score = most * (0.1 + 0.9 * world.fertilityAt(p.x, p.y, p.z));
      if (score <= enough || !isDry(world, p, GROUND_AND_MARGIN)) continue;
      best = p;
      enough = score * worthwhile;
    }
    if (best) return Object.freeze(best);
  }
  return null;
}
