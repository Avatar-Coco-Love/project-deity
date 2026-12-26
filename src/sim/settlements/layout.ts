/**
 * Where the fire, the store and the huts of a settlement stand (M5-05). Not saved: worked out from
 * the settlement and the ground, always the same, until people build themselves (M5-07). See
 * docs/ARCHITECTURE.md, "Settlements".
 */

import { type LocalPlane, localPlane } from '../../shared/localPlane';
import { hashToUnit } from '../../shared/rng';
import type { EntityId, SurfacePoint } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import { LAYOUT_PARAMS } from './params';

export interface Building {
  /** Unit direction of its middle. It looks at the fire. */
  readonly at: SurfacePoint;
  /** Nobody walks nearer to the middle than this (metres). */
  readonly radiusM: number;
}

export interface Hut extends Building {
  /** The houses that live there. */
  readonly houses: readonly EntityId[];
  /** Free ground in front of the door. */
  readonly door: SurfacePoint;
  /** Just inside: who stands here is not seen. */
  readonly inside: SurfacePoint;
}

export interface VillageLayout {
  readonly settlement: EntityId;
  readonly home: SurfacePoint;
  readonly fire: SurfacePoint;
  /** Of the stones round the fire. */
  readonly fireRadiusM: number;
  /** Null where the ground has no room for it. */
  readonly store: Building | null;
  readonly huts: readonly Hut[];
}

export type LayoutWorld = Pick<World, 'standingWaterAt' | 'elevationM'>;

export interface LayoutRequest {
  readonly world: LayoutWorld;
  readonly settlement: EntityId;
  readonly home: SurfacePoint;
  /** Of the members, ascending. */
  readonly houses: readonly EntityId[];
}

const P = LAYOUT_PARAMS;
const HUT_M = P.hutM * P.scale + P.passM;
const STORE_M = P.storeM * P.scale + P.passM;
const FIRE_M = P.fireM * P.scale + P.passM;

/** A detour round a foot of radius r keeps this far from its middle (`movement/rounds.ts`). */
export const detourM = (radiusM: number): number => 1.05 * radiusM + 0.1;

/** Other places to try, as (radians, metres) from the first, nearest first. */
const SHIFTS: readonly (readonly [number, number])[] = (() => {
  const all: [number, number][] = [];
  for (const angle of [
    0, 0.13, -0.13, 0.26, -0.26, 0.4, -0.4, 0.6, -0.6, 0.9, -0.9, 1.3, -1.3, 1.8, -1.8, 2.4, -2.4,
    3,
  ]) {
    for (const r of [0, -1.5, 2.5, 5, 8]) all.push([angle, r]);
  }
  const far = ([a, r]: readonly [number, number]): number => Math.hypot(18 * a, r);
  return all.sort((a, b) => far(a) - far(b));
})();

const RIM = Array.from({ length: 8 }, (_, i) => {
  const a = (Math.PI / 4) * i;
  return [Math.cos(a), Math.sin(a)] as const;
});

/** Highest less lowest ground under a round foot; Infinity with water in it. */
function dropUnder(
  world: LayoutWorld,
  plane: LocalPlane,
  east: number,
  north: number,
  r: number,
): number {
  let low = Infinity;
  let high = -Infinity;
  for (const [e, n] of [[0, 0] as const, ...RIM]) {
    const { x, y, z } = plane.at(east + e * r, north + n * r);
    if (world.standingWaterAt(x, y, z) !== 'none') return Infinity;
    const h = world.elevationM(x, y, z);
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  return high - low;
}

export function layoutVillage({ world, settlement, home, houses }: LayoutRequest): VillageLayout {
  const plane = localPlane(home);
  const freeze = (east: number, north: number): SurfacePoint =>
    Object.freeze(plane.at(east, north));
  /** What stands already: east, north, radius. */
  const taken: [number, number, number][] = [];
  const isClear = (e: number, n: number, r: number): boolean =>
    taken.every(([x, y, other]) => Math.hypot(e - x, n - y) >= r + other + P.gapM);

  // The fire near the middle, where it is level.
  let fire: [number, number] = [0, 0];
  let least = Infinity;
  for (const [r, count] of [
    [0, 1],
    [3, 6],
    [6, 8],
  ] as const) {
    for (let i = 0; i < count && least > 0.5; i++) {
      const a = (2 * Math.PI * i) / count;
      const [e, n] = [r * Math.cos(a), r * Math.sin(a)];
      const drop = dropUnder(world, plane, e, n, 2 * FIRE_M);
      if (drop >= least) continue;
      least = drop;
      fire = [e, n];
    }
  }
  const [fireE, fireN] = fire;
  // Room for those who sit round it.
  taken.push([fireE, fireN, 5]);

  const place = (
    angle: number,
    ring: number,
    r: number,
  ): readonly [number, number, number] | null => {
    for (const most of P.dropsM) {
      for (const [turn, out] of SHIFTS) {
        const a = angle + (turn * P.ringsM[0]) / ring;
        const e = (ring + out) * Math.cos(a);
        const n = (ring + out) * Math.sin(a);
        // All of it on the ground of the settlement, which is dry and out of reach of the god.
        if (Math.hypot(e, n) + r > 34 || !isClear(e, n, r)) continue;
        if (dropUnder(world, plane, e, n, r) > most) continue;
        taken.push([e, n, r]);
        return [e, n, r];
      }
    }
    return null;
  };

  const count = Math.min(P.maxHuts, houses.length);
  const inner = Math.min(P.onFirstRing, count + 1);
  const outer = count + 1 - inner;
  const luck = (i: number, use: number): number =>
    hashToUnit(settlement, Math.round(home.x * 1e6), Math.round(home.y * 1e6), i, use);
  const start = 2 * Math.PI * luck(-1, 0);
  /** Even places on the rings, a little out of line; the first is the store's. */
  const sites = Array.from({ length: count + 1 }, (_, i) => {
    const first = i < inner;
    const [turn, out] = P.jitter;
    const share = first ? i / inner : (i - inner + 0.5) / outer;
    const angle = start + 2 * Math.PI * share + turn * (2 * luck(i, 1) - 1);
    const ring = (first ? P.ringsM[0] : P.ringsM[1]) + out * (2 * luck(i, 2) - 1);
    return place(angle, ring, i === 0 ? STORE_M : HUT_M);
  });

  const [storeSite, ...hutSites] = sites;
  const standing = hutSites.filter((s) => s !== null && s !== undefined);
  const huts = standing.map(([e, n, r], i): Hut => {
    const d = Math.hypot(fireE - e, fireN - n);
    const toFire = (metres: number): SurfacePoint =>
      freeze(e + ((fireE - e) / d) * metres, n + ((fireN - n) / d) * metres);
    return Object.freeze({
      at: freeze(e, n),
      radiusM: r,
      houses: Object.freeze(houses.filter((_, k) => k % standing.length === i)),
      door: toFire(detourM(r) + 0.6),
      inside: toFire(P.insideM * P.scale),
    });
  });
  return Object.freeze({
    settlement,
    home,
    fire: freeze(fireE, fireN),
    fireRadiusM: FIRE_M,
    store: storeSite
      ? Object.freeze({ at: freeze(storeSite[0], storeSite[1]), radiusM: STORE_M })
      : null,
    huts: Object.freeze(huts),
  });
}
