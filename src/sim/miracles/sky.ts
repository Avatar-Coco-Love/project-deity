/**
 * What the god sends from the sky, and what storms send by themselves (M5-37): showers and
 * lightning. It owns the showers that fall and the places that lightning has blackened. Pure and
 * deterministic, stepped from `Sim.tick()`. See docs/ARCHITECTURE.md, "Rain and lightning".
 */

import { Author, EventKind } from '../../shared/chronicle';
import type { SkyMiracleKind } from '../../shared/commands';
import type { CommandRejectionReason } from '../../shared/events';
import { localPlane } from '../../shared/localPlane';
import { unitOrNull } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import type { RecordEvent } from '../chronicle';
import { TICKS_PER_HOUR } from '../clock';
import type { Effigy } from '../effigies';
import type { FaithStore } from '../faith';
import type { FogGrid } from '../fog';
import type { VillageLayout } from '../settlements/layout';
import type { ShowerHour, Sky } from '../settlements/sky';
import { isWithin } from '../settlements/site';
import { REPORT_DELAY_TICKS } from '../weather/report';
import { LIGHTNING, RAIN } from './params';

/** A shower of the god. Plain data, saved. The weather does not know of it. */
export interface Shower {
  /** Unit direction. */
  readonly center: SurfacePoint;
  /** Great circle, radians. */
  readonly radius: number;
  readonly from: Tick;
  /** It has ended at this tick. */
  readonly until: Tick;
}

/** Where lightning struck: the ground is black, and so is the hut of `house`. Plain data, saved. */
export interface Scorch {
  readonly at: SurfacePoint;
  readonly tick: Tick;
  readonly house: EntityId | null;
}

/** A settlement as lightning finds it. */
export interface Village {
  readonly id: EntityId;
  readonly home: SurfacePoint | null;
  readonly sky: Pick<Sky, 'storm'>;
}

export type SkyWorld = Pick<World, 'standingWaterAt'>;

export interface SkyMiracles {
  /** Those that fall now: a new array whenever it changes. */
  readonly showers: readonly Shower[];
  /** The black places, the oldest first: a new array whenever it changes. */
  readonly scorches: readonly Scorch[];
  setWorld(world: SkyWorld | null): void;
  /** Why it would be refused at `target` now, or null. Changes nothing. */
  refusal(kind: SkyMiracleKind, target: SurfacePoint): CommandRejectionReason | null;
  /** Sends it and pays for it: the shower, where the bolt struck, or why not. */
  cast(kind: SkyMiracleKind, target: SurfacePoint, tick: Tick): SkyCast | CommandRejectionReason;
  /** What the showers add to the report of an hour that takes effect at `tick`. */
  rainAt(place: SurfacePoint, tick: Tick): ShowerHour;
  /** At every tick the clock reaches, after the report of an hour. Returns the bolts of storms. */
  advance(tick: Tick): readonly Scorch[];
}

export type SkyCast = { readonly shower: Shower } | { readonly bolt: Scorch };

export interface SkyMiraclesOptions {
  /** The world's seed as a number. */
  readonly seed: number;
  readonly fog: FogGrid | null;
  readonly faith: FaithStore;
  readonly effigies: () => readonly Effigy[];
  readonly villages: () => readonly Village[];
  readonly layouts: () => readonly VillageLayout[];
  readonly record: RecordEvent;
  /** Of a saved world. Default none. */
  readonly showers?: readonly Shower[] | undefined;
  readonly scorches?: readonly Scorch[] | undefined;
}

/** The first tick after `tick` at which the report of an hour takes effect. */
export function nextReport(tick: Tick): Tick {
  const since = (tick - REPORT_DELAY_TICKS) % TICKS_PER_HOUR;
  return tick + TICKS_PER_HOUR - (since < 0 ? since + TICKS_PER_HOUR : since);
}

/** Other uses of the hash of a settlement and an hour. */
const [WHETHER, WHEN, WHERE, WHICH, HOW_FAR] = [1, 2, 3, 4, 5] as const;

export function createSkyMiracles(options: SkyMiraclesOptions): SkyMiracles {
  const { seed, fog, faith, effigies, villages, layouts, record } = options;
  let world: SkyWorld | null = null;
  let showers: readonly Shower[] = Object.freeze([...(options.showers ?? [])]);
  let scorches: readonly Scorch[] = Object.freeze([...(options.scorches ?? [])]);

  const refusal = (kind: SkyMiracleKind, target: SurfacePoint): CommandRejectionReason | null => {
    const p = unitOrNull(target);
    if (!p) return 'invalid';
    if (!world) return 'notReady';
    if (effigies().length === 0) return 'noEffigy';
    if (fog && !fog.isRevealed(p.x, p.y, p.z)) return 'fog';
    if (kind === 'rain') {
      if (showers.some((s) => isWithin(s.center, p, RAIN.radiusM))) return 'limit';
      if (showers.length >= RAIN.most) return 'full';
    }
    return faith.canAfford(kind === 'rain' ? RAIN.cost : LIGHTNING.cost) ? null : 'faith';
  };

  /** A bolt comes down at `target`, or at the hut beside it. Nobody is hurt (M5-12). */
  const strike = (target: SurfacePoint, by: Author, tick: Tick): Scorch => {
    let at = target;
    let house: EntityId | null = null;
    let least = Infinity;
    for (const { huts } of layouts()) {
      for (const h of huts) {
        if (!isWithin(h.at, target, h.radiusM + LIGHTNING.seeksM)) continue;
        const d = Math.hypot(h.at.x - target.x, h.at.y - target.y, h.at.z - target.z);
        if (d >= least) continue;
        least = d;
        at = h.at;
        house = h.houses[0] ?? null;
      }
    }
    const { x, y, z } = at;
    const bolt = Object.freeze({ at: Object.freeze({ x, y, z }), tick, house });
    // Water shows no trace of it.
    if (!world || world.standingWaterAt(x, y, z) === 'none') {
      const others = scorches.filter((s) => !isWithin(s.at, at, 1));
      scorches = Object.freeze([...others, bolt].slice(-LIGHTNING.most));
    }
    const near = villages().find((v) => v.home && isWithin(v.home, at, LIGHTNING.villageM));
    record({
      ...{ tick, kind: EventKind.Lightning, by, at },
      ...{ who: [near?.id ?? null, house], numbers: [1] },
    });
    return bolt;
  };

  /** Where a storm strikes near a settlement at `tick`, or null: it does not. */
  const strikeOfStorm = ({ id, home, sky }: Village, tick: Tick): SurfacePoint | null => {
    if (!home || sky.storm === null) return null;
    const hour = Math.floor(tick / TICKS_PER_HOUR);
    const chance = (use: number): number => hashToUnit(seed, id, hour, use);
    const { perHour, huts: share, awayM } = LIGHTNING.storm;
    if (tick % TICKS_PER_HOUR !== Math.floor(chance(WHEN) * TICKS_PER_HOUR)) return null;
    if (chance(WHETHER) >= perHour) return null;
    const huts = layouts().find((l) => l.settlement === id)?.huts ?? [];
    const hut = huts[Math.floor((chance(WHICH) * huts.length) / share)];
    if (hut) return hut.at;
    const angle = 2 * Math.PI * chance(WHERE);
    const far = awayM[0] + (awayM[1] - awayM[0]) * chance(HOW_FAR);
    return localPlane(home).at(far * Math.cos(angle), far * Math.sin(angle));
  };

  return {
    get showers() {
      return showers;
    },
    get scorches() {
      return scorches;
    },
    setWorld(next) {
      world = next;
    },
    refusal,
    cast(kind, target, tick) {
      const reason = refusal(kind, target);
      if (reason) return reason;
      const p = unitOrNull(target) as SurfacePoint;
      if (kind === 'lightning') {
        faith.spend(LIGHTNING.cost);
        return { bolt: strike(p, Author.God, tick) };
      }
      faith.spend(RAIN.cost);
      const shower = Object.freeze({
        ...{ center: Object.freeze({ x: p.x, y: p.y, z: p.z }) },
        ...{ radius: RAIN.radiusM / PLANET_RADIUS_M, from: tick },
        until: nextReport(tick) + (RAIN.reports - 1) * TICKS_PER_HOUR,
      });
      showers = Object.freeze([...showers, shower]);
      return { shower };
    },
    rainAt(place, tick) {
      const over = showers.filter(
        (s) => s.from < tick && isWithin(s.center, place, s.radius * PLANET_RADIUS_M),
      );
      if (over.length === 0) return null;
      return { percent: over.length * RAIN.percent, goesOn: over.some((s) => tick < s.until) };
    },
    advance(tick) {
      if (showers.some((s) => s.until <= tick)) {
        showers = Object.freeze(showers.filter((s) => s.until > tick));
      }
      const [oldest] = scorches;
      if (oldest && tick - oldest.tick >= LIGHTNING.blackTicks) {
        scorches = Object.freeze(scorches.filter((s) => tick - s.tick < LIGHTNING.blackTicks));
      }
      const bolts: Scorch[] = [];
      for (const v of villages()) {
        const at = strikeOfStorm(v, tick);
        if (at) bolts.push(strike(at, Author.Nature, tick));
      }
      return bolts;
    },
  };
}

function fail(what: string): never {
  throw new RangeError(what);
}
const isTick = (x: unknown): x is Tick => typeof x === 'number' && Number.isInteger(x) && x >= 0;
/** A unit direction of a save, frozen. */
function readPlace(x: unknown, what: string): SurfacePoint {
  const p = unitOrNull(x as SurfacePoint);
  const { x: px, y: py, z: pz } = (x ?? {}) as SurfacePoint;
  if (!p || Math.abs(Math.hypot(px, py, pz) - 1) > 1e-6) return fail(what);
  return Object.freeze({ x: px, y: py, z: pz });
}

/** Checked, frozen copy of the showers of a save at tick `now`. */
export function readShowers(raw: unknown, now: Tick): readonly Shower[] {
  if (!Array.isArray(raw) || raw.length > RAIN.most) return fail('showers');
  const longest = RAIN.reports * TICKS_PER_HOUR;
  return Object.freeze(
    raw.map((s: Record<string, unknown> | null) => {
      const { center, radius, from, until } = s ?? {};
      if (!isTick(from) || !isTick(until) || from > now || until <= now) return fail('shower time');
      if (until - from > longest) return fail('shower time');
      if (typeof radius !== 'number' || !(radius > 0 && radius < 1)) return fail('shower size');
      return Object.freeze({ center: readPlace(center, 'shower place'), radius, from, until });
    }),
  );
}

/** The same for the black places. */
export function readScorches(raw: unknown, now: Tick): readonly Scorch[] {
  if (!Array.isArray(raw) || raw.length > LIGHTNING.most) return fail('scorches');
  let last = 0;
  return Object.freeze(
    raw.map((s: Record<string, unknown> | null) => {
      const { at, tick, house } = s ?? {};
      if (!isTick(tick) || tick > now || tick < last) return fail('scorch time');
      last = tick;
      if (house !== null && !(isTick(house) && house > 0)) return fail('scorch house');
      return Object.freeze({
        ...{ at: readPlace(at, 'scorch place'), tick, house: house as EntityId | null },
      });
    }),
  );
}
