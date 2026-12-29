/**
 * The god's hand, first form (M5-58): it lifts somebody within its reach and sets them down where one
 * can stand and find home from, else back where they were. Lifted and set down elsewhere is one event;
 * put back is none. Where the hand is in between only the player sees. Nobody comes to harm. Pure and
 * deterministic. See docs/systems/god-powers.md, "The hand".
 */

import { Author, EventKind } from '../../shared/chronicle';
import type { CommandRejectionReason } from '../../shared/events';
import { localPlane } from '../../shared/localPlane';
import { normalize } from '../../shared/math';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import type { RecordEvent } from '../chronicle';
import type { Effigy } from '../effigies';
import type { FogGrid } from '../fog';
import {
  type MovementSystem,
  PATH,
  STEEP,
  type WalkGround,
  WALK_GROUND,
  hasPath,
  windowOf,
  isIndoors,
  isOpenCell,
  metresBetween,
  pathRequest,
  walkPose,
  createWalkPose,
} from '../movement';
import { PLACES } from '../daily/params';
import { type SettlementSystem, type SettlementView, isWithin } from '../settlements';
import { HAND } from './params';

export interface Hand {
  /** Why somebody cannot be lifted now; null: they can. */
  liftRefusal(person: EntityId): CommandRejectionReason | null;
  /** Why whom the hand holds cannot be set down there; null: they can. */
  setDownRefusal(at: SurfacePoint): CommandRejectionReason | null;
  /**
   * Looks at a little more of the ground between there and their home; whether it knows enough for
   * {@link setDownRefusal} to answer at once. What people do does not depend on it.
   */
  prepare(at: SurfacePoint): boolean;
  /** Lifts them, or says why not. */
  lift(person: EntityId, tick: Tick): CommandRejectionReason | null;
  /** Sets them down, or puts them back and says why. `at` null: back, as the player wants it. */
  setDown(at: SurfacePoint | null, tick: Tick): CommandRejectionReason | null;
  /** At every tick the clock reaches, after everyone has moved: who was missing may have come home. */
  advance(tick: Tick): void;
}

export interface HandOptions {
  readonly fog: Pick<FogGrid, 'isRevealed'> | null;
  readonly world: () => Pick<World, 'standingWaterAt'> | null;
  readonly now: () => Tick;
  readonly effigies: () => readonly Effigy[];
  readonly settlements: Pick<SettlementSystem, 'settlements' | 'moveLost' | 'endLost'>;
  readonly movement: Pick<
    MovementSystem,
    'whereabouts' | 'whereIs' | 'groundOf' | 'held' | 'lift' | 'setDown'
  >;
  readonly record: RecordEvent;
  /** Whether it holds something else (M5-59). Default: never. */
  readonly isBusy?: () => boolean;
}

/** Whether the hand brings whoever is lost home by setting them down there. */
export const isHomeAt = (village: Pick<SettlementView, 'home'>, at: SurfacePoint): boolean =>
  village.home !== null && isWithin(village.home, at, HAND.homeM);

export function createHand(options: HandOptions): Hand {
  const { fog, settlements, movement } = options;
  const pose = createWalkPose();

  const villageOf = (person: EntityId): SettlementView | undefined =>
    settlements.settlements.find((s) => s.members.includes(person));

  /** Whether the god can do anything there at all, as with every power. */
  const reachRefusal = ({ x, y, z }: SurfacePoint): CommandRejectionReason | null =>
    options.effigies().length === 0 ? 'noEffigy' : fog && !fog.isRevealed(x, y, z) ? 'fog' : null;

  const liftRefusal = (person: EntityId): CommandRejectionReason | null => {
    if (!options.world()) return 'notReady';
    if (movement.held !== null || options.isBusy?.()) return 'occupied';
    const w = movement.whereIs(person);
    // In their hut nobody can take hold of them.
    if (!w || isIndoors(w, options.now())) return 'gone';
    return reachRefusal(walkPose(w.walk, options.now(), pose));
  };

  /** The place at `at` or right beside it where nothing and nobody stands; null: there is none. */
  const spotNear = (ground: WalkGround, at: SurfacePoint, held: EntityId): SurfacePoint | null => {
    const others = movement.whereabouts.filter((w) => w.id !== held);
    const isFree = (p: SurfacePoint): boolean =>
      ground.isOpen(p) &&
      !others.some(
        ({ walk }) => metresBetween(walkPose(walk, options.now(), pose), p) < PLACES.apartM,
      );
    if (isFree(at)) return at;
    const plane = localPlane(at);
    for (const m of HAND.besideM) {
      for (let i = 0; i < HAND.directions; i++) {
        const angle = (2 * Math.PI * i) / HAND.directions;
        const p = plane.at(m * Math.cos(angle), m * Math.sin(angle));
        if (isFree(p)) return p;
      }
    }
    return null;
  };

  /** By cell of the ground, whether a way leads home from it: asked many times while they are carried. */
  const ways = new Map<string, boolean>();
  const cellAt = [0, 0];
  /** `isAsked`: only the player wants to know, and what was said before since the lift will do. */
  const leadsHome = (
    ground: WalkGround,
    from: SurfacePoint,
    home: SurfacePoint,
    isAsked: boolean,
  ): boolean => {
    ground.plane.locate(from, cellAt);
    const key = cellAt.map((m) => Math.floor(m / WALK_GROUND.cellM)).join();
    let is = isAsked ? ways.get(key) : undefined;
    if (is === undefined) {
      const request = pathRequest('hand', ground, from, home);
      is = request !== null && hasPath(request);
      ways.set(key, is);
    }
    return is;
  };

  /** Where they would stand, or why they cannot. */
  const landing = (
    target: SurfacePoint,
    isAsked = false,
  ): SurfacePoint | CommandRejectionReason => {
    const { held } = movement;
    const world = options.world();
    if (!world) return 'notReady';
    const length = Math.hypot(target.x, target.y, target.z);
    if (held === null || !(length > 0 && length < Infinity)) return 'invalid';
    const at = normalize(target);
    const refused = reachRefusal(at);
    if (refused) return refused;
    const water = world.standingWaterAt(at.x, at.y, at.z);
    if (water !== 'none') return water;
    const village = villageOf(held);
    const ground = village && movement.groundOf(village.id);
    if (!village?.home || !ground) return 'notReady';
    // Farther away nobody finds home.
    if (metresBetween(at, village.home) > PATH.maxM - HAND.foundM) return 'far';
    const spot = spotNear(ground, at, held);
    // Closed is an effigy or the edge of water.
    if (!spot) return ground.at(at) === STEEP ? 'steep' : 'occupied';
    // No islet and no pit: they must be able to go home on their own feet. The land in the village
    // may have changed so much that nobody can go there from anywhere; that is no reason then.
    if (!isOpenCell(ground.at(village.home))) return spot;
    return leadsHome(ground, spot, village.home, isAsked) ? spot : 'cutOff';
  };

  return {
    liftRefusal,
    setDownRefusal(at) {
      const spot = landing(at, true);
      return typeof spot === 'string' ? spot : null;
    },
    prepare(at) {
      const village = movement.held === null ? undefined : villageOf(movement.held);
      const ground = village && movement.groundOf(village.id);
      if (!village?.home || !ground) return true;
      const part = windowOf(ground, normalize(at), village.home);
      return !part || ground.prepareWindow(...part, HAND.cellsAtOnce);
    },
    lift(person, tick) {
      const refused = liftRefusal(person);
      if (refused !== null) return refused;
      ways.clear();
      movement.lift(person, tick);
      return null;
    },
    setDown(at, tick) {
      const { held } = movement;
      const w = held === null ? undefined : movement.whereIs(held);
      if (held === null || !w) return 'gone';
      const from = walkPose(w.walk, tick, pose);
      const spot = at && !isWithin(from, at, HAND.stillM) ? landing(at) : null;
      if (spot === null || typeof spot === 'string') {
        movement.setDown(null, tick);
        return spot;
      }
      const village = villageOf(held);
      const isLost = village?.lost?.person === held;
      // Meant for home is home, also if they stand a little beside it.
      const isHome = isLost && at !== null && (isHomeAt(village, at) || isHomeAt(village, spot));
      if (isHome) settlements.endLost(village.id, Author.God, tick);
      else {
        if (isLost) settlements.moveLost(village.id, spot, tick);
        options.record({
          ...{ tick, kind: EventKind.Carried, by: Author.God, at: spot },
          ...{ who: [held], numbers: [] },
        });
      }
      movement.setDown(spot, tick);
      return null;
    },
    advance(tick) {
      if (tick % HAND.stepTicks !== 0) return;
      for (const { id, home, lost } of settlements.settlements) {
        if (!lost || !home || lost.person === movement.held) continue;
        const w = movement.whereIs(lost.person);
        if (w && isWithin(home, walkPose(w.walk, tick, pose), HAND.foundM)) {
          settlements.endLost(id, Author.People, tick);
        }
      }
    },
  };
}
