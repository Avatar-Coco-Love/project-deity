/**
 * What a village at the start of a world can be in need of (M5-40): a registry, so that every new
 * power can add what it eases (DESIGN.md, "Why they need you"). An entry looks for a place where its
 * need is true and where a power of the start, in reach and paid by the starting faith, eases it.
 * Pure and deterministic.
 */

import { localPlane } from '../../shared/localPlane';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { SurfacePoint, Tick } from '../../shared/types';
import type { TerrainEdit } from '../../world/terrainEdits';
import { isCleared, villageClearing } from '../../world/vegetation/clearing';
import type { World } from '../../world/worldQuery';
import { Plea } from '../daily';
import { SHAPE_LAND } from '../miracles/params';
import { createWalkGround } from '../movement/ground';
import { findPath, pathRequest } from '../movement/path';
import { metresBetween } from '../movement/walk';
import { type WaterWay, isCutOff, waterBrought, waterWay } from '../movement/waterWay';
import {
  type Cold,
  type CutOff,
  type Lost,
  type Sky,
  findSite,
  isSite,
  isWithin,
  newSky,
} from '../settlements';
import { SITE_PARAMS } from '../settlements/params';
import { OPENING } from './params';
import { createRoughGround } from './roughGround';

/** What the search for a place knows. */
export interface StartSearch {
  readonly world: World;
  /** Good places to open the game at, the best first (`findStartSites`). */
  readonly sites: () => readonly SurfacePoint[];
  readonly tick: Tick;
}

/** A village in need. */
export interface StartPlace {
  readonly home: SurfacePoint;
  readonly sky: Sky;
  readonly dryUntil: Tick;
  readonly cutOff: CutOff | null;
  /** Where somebody is lost (M5-58), since when, and until when they stay so if nobody helps. */
  readonly lost: Omit<Lost, 'person'> | null;
  /** Since when they have no firewood (M5-59), and until when if nobody helps. */
  readonly cold: Cold | null;
  /** Days of need of water that are left in the store. */
  readonly waterDays: number;
  /** The dab that would open their way: nothing may stand near it. Null: no land is in the way. */
  readonly dab: TerrainEdit | null;
}

export interface StartNeed {
  readonly plea: Plea;
  /** How often it comes first, against the others, where several are true. */
  readonly share: number;
  /** Null: it is not true at any place looked at. */
  readonly find: (search: StartSearch) => StartPlace | null;
}

const everywhere = (): boolean => true;

/** The sky has given nothing for days, and the store is nearly empty. */
function findDrySpell({ world, sites, tick }: StartSearch): StartPlace | null {
  const { drySince, wetness, waterDays, leastRainMm } = OPENING.drySpell;
  for (const near of sites().slice(0, OPENING.sites)) {
    // Where it hardly ever rains nobody misses it.
    if (world.precipitationMm(near.x, near.y, near.z) < leastRainMm) continue;
    const home = findSite({ world, isRevealed: everywhere, effigies: [near], homes: [] }, near);
    if (!home) continue;
    const sky = Object.freeze({ ...newSky(0), wetness, dry: tick - drySince });
    return {
      home,
      sky,
      dryUntil: tick + OPENING.dryTicks,
      cutOff: null,
      lost: null,
      cold: null,
      waterDays,
      dab: null,
    };
  }
  return null;
}

/** `world` as it would be after a dab. */
export const after = (
  world: World,
  dab: TerrainEdit,
): Pick<World, 'standingWaterAt' | 'elevationM'> => ({
  standingWaterAt: (x, y, z) => world.standingWaterAt(x, y, z),
  elevationM: (x, y, z) => world.elevationAfterEditM(x, y, z, dab),
});

/** Unit vector (east, north) up the slope at a point. */
function uphill(
  world: Pick<World, 'elevationM'>,
  p: SurfacePoint,
  stepM: number,
): [number, number] {
  const { at } = localPlane(p);
  const h = (east: number, north: number): number => {
    const q = at(east, north);
    return world.elevationM(q.x, q.y, q.z);
  };
  const [e, n] = [h(stepM, 0) - h(-stepM, 0), h(0, stepM) - h(0, -stepM)];
  const length = Math.hypot(e, n) || 1;
  return [e / length, n / length];
}

/** Dabs worth a try at a steep place: raised or lowered, so many metres up the slope from it. */
const DABS = [
  [-1, 30],
  [1, -30],
  [-1, 0],
  [1, 0],
  [-1, 55],
  [1, -55],
] as const;

/** Dabs around the steep place of a way that the land and the village allow. */
function* dabsFor(world: World, home: SurfacePoint, way: WaterWay): Generator<TerrainEdit> {
  const [e, n] = uphill(world, way.at, 16);
  const { at } = localPlane(way.at);
  for (const [sign, m] of DABS) {
    const center = at(e * m, n * m);
    const { x, y, z } = center;
    if (isWithin(home, center, SHAPE_LAND.radiusM + SITE_PARAMS.radiusM + 1)) continue;
    if (world.standingWaterAt(x, y, z) !== 'none') continue;
    const dab = {
      center: Object.freeze(center),
      radius: SHAPE_LAND.radiusM / PLANET_RADIUS_M,
      metres: sign * SHAPE_LAND.stepM,
    };
    const moved = Math.abs(world.elevationAfterEditM(x, y, z, dab) - world.elevationM(x, y, z));
    if (moved >= SHAPE_LAND.minEffectM) yield dab;
  }
}

/** What a search may still cost, about in milliseconds (`OPENING.cutOff.costs`). */
interface Effort {
  left: number;
}

/**
 * The dab that opens the way from `home` to its water, if it is cut off and one is enough. First on
 * rough ground, which costs a twentieth, then on the ground they walk on.
 */
export function wayToOpen(
  world: World,
  home: SurfacePoint,
  effort: Effort = { left: Infinity },
): { readonly way: WaterWay; readonly dab: TerrainEdit } | null {
  const { costs } = OPENING.cutOff;
  effort.left -= costs.look;
  const rough = createRoughGround(world, home);
  const seen = waterWay(rough(), world, true);
  if (!seen || !isCutOff(seen)) return null;
  for (const dab of dabsFor(world, home, seen)) {
    effort.left -= costs.dab;
    const then = waterWay(rough(dab), world, true);
    if (!then || isCutOff(then)) continue;
    if (!isSite({ world, isRevealed: everywhere, effigies: [], homes: [] }, home)) return null;
    effort.left -= costs.walk;
    // Most fail at this one, so it comes first.
    const changed = after(world, dab);
    let land: Pick<World, 'standingWaterAt' | 'elevationM'> = changed;
    const ground = createWalkGround(
      {
        standingWaterAt: (x, y, z) => world.standingWaterAt(x, y, z),
        elevationM: (x, y, z) => land.elevationM(x, y, z),
      },
      home,
    );
    const opened = waterWay(ground, changed, true);
    if (!opened || isCutOff(opened)) return null;
    // The same ground without the dab: only what lies under it is looked at again.
    land = world;
    ground.changed(dab.center, SHAPE_LAND.radiusM);
    const way = waterWay(ground, world);
    return way && isCutOff(way) ? { way, dab } : null;
  }
  return null;
}

/** Steep ground lies between them and the water: they go a long way round for every jar. */
function findCutOff({ world, sites, tick }: StartSearch): StartPlace | null {
  const {
    since,
    wetness,
    waterDays,
    effort: most,
    costs,
    perSite,
    spreadM,
    steps,
    slope,
    waterM,
    homeM,
  } = OPENING.cutOff;
  const { slope: flat, mostWaterM, aboveM, trees } = homeM;
  const effort = { left: most };
  for (const site of sites()) {
    // Nothing more is looked at then (below).
    if (effort.left <= 0) return null;
    let here: number = perSite;
    const { at } = localPlane(site);
    for (let i = -steps; i <= steps; i++) {
      for (let j = -steps; j <= steps; j++) {
        const q = at(i * spreadM, j * spreadM);
        const toWater = world.freshWaterDistanceM(q.x, q.y, q.z);
        if (toWater < waterM[0] || toWater > waterM[1]) continue;
        // Counted for every place, so that the outcome does not hang on what is skipped here.
        effort.left -= costs.slope;
        if (here <= 0) continue;
        const steep = world.slopeAt(q.x, q.y, q.z);
        if (steep < slope[0] || steep > slope[1]) continue;
        const height = world.elevationM(q.x, q.y, q.z);
        const [e, n] = uphill(world, q, 20);
        const around = localPlane(q);
        for (const m of homeM.from) {
          const home = Object.freeze(around.at(e * m, n * m));
          const { x, y, z } = home;
          const far = world.freshWaterDistanceM(x, y, z);
          if (far < m - 10 || far > mostWaterM || world.slopeAt(x, y, z) > flat) continue;
          const above = world.elevationM(x, y, z) - height;
          if (above < aboveM[0] || above > aboveM[1]) continue;
          if (world.vegetationAt(x, y, z).treeCover > trees) continue;
          if (here-- <= 0) continue;
          if (effort.left <= 0) return null;
          const found = wayToOpen(world, home, effort);
          if (!found) continue;
          const { way, dab } = found;
          return {
            home,
            sky: Object.freeze({ ...newSky(0), wetness }),
            dryUntil: tick + OPENING.dryTicks,
            cutOff: Object.freeze({
              since: tick - since,
              brought: waterBrought(way),
              at: way.at,
              to: way.to,
            }),
            lost: null,
            cold: null,
            waterDays,
            dab,
          };
        }
      }
    }
  }
  return null;
}

/** One of them went out and does not find the way home: beyond the huts, but not far from them. */
function findLost({ world, sites, tick }: StartSearch): StartPlace | null {
  const { since, wetness, waterDays, away, directions, slope, trees, detour } = OPENING.lost;
  for (const near of sites().slice(0, OPENING.sites)) {
    const home = findSite({ world, isRevealed: everywhere, effigies: [near], homes: [] }, near);
    if (!home) continue;
    const ground = createWalkGround(world, home);
    const { at } = localPlane(home);
    for (const metres of away) {
      for (let i = 0; i < directions; i++) {
        const angle = (2 * Math.PI * i) / directions;
        const p = Object.freeze(at(metres * Math.cos(angle), metres * Math.sin(angle)));
        const { x, y, z } = p;
        // Under trees nobody would see them.
        if (world.slopeAt(x, y, z) > slope || world.vegetationAt(x, y, z).treeCover > trees)
          continue;
        if (!ground.isOpen(p)) continue;
        const request = pathRequest('opening', ground, p, home);
        const way = request && findPath(request);
        if (!way || way.by || lengthOf(way.path) > metres * detour) continue;
        return {
          home,
          sky: Object.freeze({ ...newSky(0), wetness }),
          dryUntil: tick + OPENING.dryTicks,
          cutOff: null,
          lost: Object.freeze({
            at: p,
            since: tick - since,
            until: tick + OPENING.lost.staysTicks,
          }),
          cold: null,
          waterDays,
          dab: null,
        };
      }
    }
  }
  return null;
}

/** The last wood is burnt and the hearth is cold, though trees stand not far from the huts. */
function findCold({ world, sites, tick }: StartSearch): StartPlace | null {
  const { since, staysTicks, wetness, waterDays, treesM, leastTrees } = OPENING.cold;
  for (const near of sites().slice(0, OPENING.sites)) {
    const home = findSite({ world, isRevealed: everywhere, effigies: [near], homes: [] }, near);
    if (!home) continue;
    const village = villageClearing(home);
    const trees = world
      .treesNear(home, treesM)
      .filter(
        ({ at, size, tint, rotation }) =>
          !isCleared(village, at.x, at.y, at.z, size, tint, rotation),
      );
    if (trees.length < leastTrees) continue;
    return {
      home,
      sky: Object.freeze({ ...newSky(0), wetness }),
      dryUntil: tick + OPENING.dryTicks,
      cutOff: null,
      lost: null,
      cold: Object.freeze({ since: tick - since, until: tick + staysTicks }),
      waterDays,
      dab: null,
    };
  }
  return null;
}

const lengthOf = (path: readonly SurfacePoint[]): number =>
  path.slice(1).reduce((sum, p, i) => sum + metresBetween(path[i] as SurfacePoint, p), 0);

/** What people pray for at the start. Append new ones; which one it is follows from the seed. */
export const START_NEEDS: readonly StartNeed[] = [
  { plea: Plea.Water, share: 1, find: findDrySpell },
  // First where it is true at all, which is not often.
  { plea: Plea.Way, share: 8, find: findCutOff },
  { plea: Plea.Lost, share: 1, find: findLost },
  { plea: Plea.Wood, share: 1, find: findCold },
];
