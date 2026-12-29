/**
 * Effigies (M4-02): where the god's effigies stand, and where one may be raised. Pure and
 * deterministic, stepped by commands from `Sim.tick()`. See docs/ARCHITECTURE.md, "Effigies".
 */

import { Author, EventKind } from '../../shared/chronicle';
import type { CommandRejectionReason } from '../../shared/events';
import { unitOrNull } from '../../shared/math';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import type { RecordEvent } from '../chronicle';
import { type FaithStore, effigyCost } from '../faith';
import type { FogGrid } from '../fog';
import { type IdSource, MAX_ID } from '../ids';
import { SITE_PARAMS } from '../settlements/params';
import { isWithin } from '../settlements/site';

/** Steepest ground (rise over run, `World.slopeAt`) an effigy stands on: ~22 degrees. */
export const EFFIGY_MAX_SLOPE = 0.4;
/** Two effigies stand at least this far apart (metres, great circle). */
export const EFFIGY_MIN_SPACING_M = 80;
/** Fog-lifting radius of a level 1 effigy (radians; ~1 km). */
const EFFIGY_REVEAL_RAD = 0.16;
/** Of the straw effigy, level 0 (M5-40; ~570 m): the one village beside it, and little more. */
const STRAW_REVEAL_RAD = 0.09;

/** Highest level a saved effigy may claim (all are level 1 so far). */
const EFFIGY_MAX_LEVEL = 100;

/** Level of the straw effigy that the first believer has made (M5-40). */
export const STRAW_LEVEL = 0;

/** Great-circle radius (radians) an effigy of `level` reveals; from 1 on the area grows with it. */
export function effigyRevealRadius(level: number): number {
  return level === STRAW_LEVEL ? STRAW_REVEAL_RAD : EFFIGY_REVEAL_RAD * Math.sqrt(level);
}

/** One effigy, plain data. */
export interface Effigy {
  readonly id: EntityId;
  /** Unit direction. */
  readonly position: SurfacePoint;
  /** 0: of straw, made by people (M5-40); the god's own begin at 1. */
  readonly level: number;
  /** Tick it was raised at. */
  readonly tick: Tick;
}

/** The world queries the rules need. */
export type EffigyWorld = Pick<World, 'standingWaterAt' | 'slopeAt'>;

export interface EffigySystem {
  /** All effigies in the order they were raised (a new array whenever it changes). */
  readonly effigies: readonly Effigy[];
  /** The generated planet; until then every placement is refused with `notReady`. */
  setWorld(world: EffigyWorld | null): void;
  /** Why no effigy can be raised at `position` now, or null if one can. Changes nothing. */
  refusal(position: SurfacePoint): CommandRejectionReason | null;
  /**
   * Raises an effigy, pays for it and reports it, or returns why not (and changes nothing). The caller lifts
   * the fog.
   */
  place(position: SurfacePoint, tick: Tick): Effigy | CommandRejectionReason;
  /** One that people have made themselves (M5-40): of straw, for nothing, and not news. */
  found(position: SurfacePoint, tick: Tick): Effigy;
  /**
   * For a saved world whose planet was generated anew by other code (M4-05): takes away the
   * effigies that now stand in water and gives their price back, so whoever loses them all can pay
   * for a first one again. Returns those lost. A slope alone never takes one: the statue's foot
   * goes deep. Does nothing before `setWorld`.
   */
  recheck(): readonly Effigy[];
}

/** Checked, frozen copy of a list from outside (a save). Throws on anything malformed. */
export function effigyList(effigies: readonly Effigy[]): readonly Effigy[] {
  const ids = new Set<number>();
  return Object.freeze(
    effigies.map(({ id, position: { x, y, z }, level, tick }) => {
      const ok =
        Number.isInteger(id) &&
        id > 0 &&
        id <= MAX_ID &&
        !ids.has(id) &&
        Math.abs(Math.hypot(x, y, z) - 1) < 1e-6 &&
        Number.isInteger(level) &&
        level >= STRAW_LEVEL &&
        level <= EFFIGY_MAX_LEVEL &&
        Number.isSafeInteger(tick) &&
        tick >= 0;
      if (!ok) throw new RangeError('malformed effigy');
      ids.add(id);
      return Object.freeze({ id, position: Object.freeze({ x, y, z }), level, tick });
    }),
  );
}

/** Why the ground at a unit direction cannot carry an effigy, or null. */
export function groundRefusal(
  world: EffigyWorld,
  { x, y, z }: SurfacePoint,
): 'ocean' | 'lake' | 'river' | 'steep' | null {
  const water = world.standingWaterAt(x, y, z);
  if (water !== 'none') return water;
  return world.slopeAt(x, y, z) <= EFFIGY_MAX_SLOPE ? null : 'steep';
}

export interface EffigySystemOptions {
  readonly fog: FogGrid | null;
  readonly faith: FaithStore;
  /** Those of a saved world. Default none. */
  readonly effigies?: readonly Effigy[] | undefined;
  /** The middles of the settlements (M5-03). */
  readonly homes: () => readonly SurfacePoint[];
  /** Whether the god may raise one at all (M5-39). */
  readonly canRaise: () => boolean;
  readonly ids: IdSource;
  readonly record: RecordEvent;
}

export function createEffigySystem(options: EffigySystemOptions): EffigySystem {
  const { fog, faith, homes, canRaise, ids, record } = options;
  let world: EffigyWorld | null = null;
  let effigies = effigyList(options.effigies ?? []);

  const check = (p: SurfacePoint | null): CommandRejectionReason | null => {
    if (!p) return 'invalid';
    if (!world) return 'notReady';
    if (!canRaise()) return 'rank';
    // Before anything that would tell what lies under the fog. The first effigy may go anywhere.
    if (effigies.length > 0 && fog && !fog.isRevealed(p.x, p.y, p.z)) return 'fog';
    const ground = groundRefusal(world, p);
    if (ground) return ground;
    const near =
      effigies.some((e) => isWithin(e.position, p, EFFIGY_MIN_SPACING_M)) ||
      homes().some((h) => isWithin(h, p, SITE_PARAMS.effigyClearM));
    if (near) return 'occupied';
    // Last: no use saving up for a place that would be refused anyway.
    return faith.canAfford(effigyCost(effigies.length)) ? null : 'faith';
  };

  return {
    get effigies() {
      return effigies;
    },
    setWorld(next) {
      world = next;
    },
    refusal: (position) => check(unitOrNull(position)),
    place(position, tick) {
      const p = unitOrNull(position);
      const reason = check(p);
      if (reason || !p) return reason ?? 'invalid';
      faith.spend(effigyCost(effigies.length));
      const effigy: Effigy = Object.freeze({
        id: ids.take('effigy'),
        position: Object.freeze(p),
        level: 1,
        tick,
      });
      effigies = Object.freeze([...effigies, effigy]);
      record({
        tick,
        kind: EventKind.EffigyRaised,
        by: Author.God,
        at: effigy.position,
        who: [effigy.id],
        numbers: [],
      });
      return effigy;
    },
    found(position, tick) {
      const effigy: Effigy = Object.freeze({
        ...{ id: ids.take('effigy'), position: Object.freeze({ ...position }) },
        ...{ level: STRAW_LEVEL, tick },
      });
      effigies = Object.freeze([...effigies, effigy]);
      return effigy;
    },
    recheck() {
      const w = world;
      if (!w) return [];
      const dry = ({ position: p }: Effigy): boolean => w.standingWaterAt(p.x, p.y, p.z) === 'none';
      const lost = effigies.filter((e) => !dry(e));
      if (lost.length === 0) return lost;
      const before = effigies.length;
      effigies = Object.freeze(effigies.filter(dry));
      // Exactly what raising as many again will cost.
      for (let n = effigies.length; n < before; n++) faith.refund(effigyCost(n));
      return lost;
    },
  };
}
