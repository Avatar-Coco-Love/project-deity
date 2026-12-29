/**
 * The god's hand and the trees (M5-59): it pulls up a tree that stands within its reach, or lifts one
 * that lies there. Set down at the store of a village it is firewood, elsewhere it lies on the ground,
 * and where it cannot lie it goes back to where it was, as if nothing had been. Pure and deterministic.
 * See docs/systems/god-powers.md, "The hand".
 */

import { Author, EventKind } from '../../shared/chronicle';
import type { CommandRejectionReason } from '../../shared/events';
import { normalize } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import { effigyClearing, isCleared, villageClearing } from '../../world/vegetation/clearing';
import type { TreeSample, World } from '../../world/worldQuery';
import type { RecordEvent } from '../chronicle';
import type { Effigy } from '../effigies';
import type { FogGrid } from '../fog';
import {
  type MovementSystem,
  createWalkPose,
  isIndoors,
  metresBetween,
  walkPose,
} from '../movement';
import { type People, ageAt } from '../people';
import { Like } from '../people/likes';
import { type SettlementSystem, type VillageLayout, isWithin } from '../settlements';
import { type LyingTree, TREES, type Trees, withLying, withoutTree, woodKg } from '../trees';
import { HAND } from './params';

export interface TreeHand {
  /** The cell of the tree it holds, or null. Not saved: until it is set down it is where it was. */
  readonly held: number | null;
  /** A new object whenever a tree was moved. */
  readonly trees: Trees;
  liftRefusal(tree: number): CommandRejectionReason | null;
  setDownRefusal(at: SurfacePoint): CommandRejectionReason | null;
  /** Pulls it up, or says why not. */
  lift(tree: number): CommandRejectionReason | null;
  /** Sets it down, or puts it back and says why. `at` null: back, as the player wants it. */
  setDown(at: SurfacePoint | null, tick: Tick): CommandRejectionReason | null;
  /** The planet was made anew by other code: other trees stand there now. */
  forget(): void;
}

/** A world that does not know its trees has none to lift. */
export type TreeWorld = Pick<World, 'standingWaterAt' | 'slopeAt'> & Partial<Pick<World, 'treeAt'>>;

export interface TreeHandOptions {
  /** The world's seed as a number (`hashString`). */
  readonly seed: number;
  readonly fog: Pick<FogGrid, 'isRevealed'> | null;
  readonly world: () => TreeWorld | null;
  readonly now: () => Tick;
  readonly effigies: () => readonly Effigy[];
  readonly people: () => People;
  readonly settlements: Pick<SettlementSystem, 'settlements' | 'homes' | 'giveWood' | 'woodRoomKg'>;
  readonly movement: Pick<MovementSystem, 'whereabouts' | 'layouts' | 'held'>;
  readonly record: RecordEvent;
  /** Of a saved world. */
  readonly trees: Trees;
}

/** Where a tree becomes firewood: at their store, or by the fire where there is no room for one. */
export const woodPlaceOf = ({ store, fire }: VillageLayout): SurfacePoint => store?.at ?? fire;

/** The village at whose store `at` is, if any: the hand does not have to hit the store itself. */
export const storeNear = (
  layouts: readonly VillageLayout[],
  at: SurfacePoint,
): VillageLayout | undefined => layouts.find((l) => isWithin(woodPlaceOf(l), at, HAND.storeM));

export function createTreeHand(options: TreeHandOptions): TreeHand {
  const { fog, settlements, movement, seed } = options;
  let { trees } = options;
  let isTaken = new Set(trees.taken);
  let held: { readonly tree: TreeSample; readonly isLying: boolean } | null = null;
  const pose = createWalkPose();

  const change = (next: Trees): void => {
    trees = next;
    isTaken = new Set(next.taken);
  };

  const reachRefusal = ({ x, y, z }: SurfacePoint): CommandRejectionReason | null =>
    options.effigies().length === 0 ? 'noEffigy' : fog && !fog.isRevealed(x, y, z) ? 'fog' : null;

  /** The tree as it is there to be lifted: it lies somewhere, or stands where it grew. */
  const find = (cell: number): { tree: TreeSample | LyingTree; isLying: boolean } | null => {
    const lying = trees.lying.find((t) => t.cell === cell);
    if (lying) return { tree: lying, isLying: true };
    const tree = isTaken.has(cell) ? null : options.world()?.treeAt?.(cell);
    if (!tree) return null;
    const { at, size, tint, rotation } = tree;
    // Not drawn where an effigy stands or people live.
    const clearings = [
      ...options.effigies().map((e) => effigyClearing(e.position)),
      ...settlements.homes.map(villageClearing),
    ];
    const isGone = clearings.some((c) => isCleared(c, at.x, at.y, at.z, size, tint, rotation));
    return isGone ? null : { tree, isLying: false };
  };

  const liftRefusal = (cell: number): CommandRejectionReason | null => {
    if (!options.world()) return 'notReady';
    if (held !== null || movement.held !== null) return 'occupied';
    const found = find(cell);
    return found ? reachRefusal(found.tree.at) : 'gone';
  };

  /** `still`: it has not been moved, so nothing happens. */
  type Landing = { readonly village: VillageLayout } | { readonly at: SurfacePoint } | 'still';
  /** Where it would come down, or why it cannot. */
  const landing = (target: SurfacePoint): Landing | CommandRejectionReason => {
    const world = options.world();
    if (!world) return 'notReady';
    const length = Math.hypot(target.x, target.y, target.z);
    if (held === null || !(length > 0 && length < Infinity)) return 'invalid';
    const at = normalize(target);
    const refused = reachRefusal(at);
    if (refused) return refused;
    const village = storeNear(movement.layouts, at);
    if (village) {
      return settlements.woodRoomKg(village.settlement) < HAND.leastRoomKg ? 'full' : { village };
    }
    // Let go where it was.
    if (isWithin(held.tree.at, at, HAND.stillM)) return 'still';
    const water = world.standingWaterAt(at.x, at.y, at.z);
    if (water !== 'none') return water;
    // It would roll down the slope.
    if (world.slopeAt(at.x, at.y, at.z) > HAND.treeSlope) return 'steep';
    const { cell } = held.tree;
    const isIn = (p: SurfacePoint, radiusM: number): boolean => isWithin(p, at, radiusM);
    const isBlocked =
      options.effigies().some((e) => isIn(e.position, HAND.treeEffigyM)) ||
      movement.layouts.some(
        ({ fire, fireRadiusM, huts }) =>
          isIn(fire, fireRadiusM + HAND.treeAsideM) ||
          huts.some((h) => isIn(h.at, h.radiusM + HAND.treeAsideM)),
      ) ||
      trees.lying.some((t) => t.cell !== cell && isIn(t.at, HAND.treeAsideM)) ||
      // Nobody comes to harm.
      movement.whereabouts.some(
        (w) =>
          !isIndoors(w, options.now()) &&
          metresBetween(walkPose(w.walk, options.now(), pose), at) < HAND.treeAsideM,
      );
    return isBlocked ? 'occupied' : { at };
  };

  /**
   * Who loves the tree that stood there: somebody of the nearest village who likes the forest. The
   * same whenever it is asked, as long as the same people live there. Most trees nobody loves.
   */
  const loverOf = ({ cell, at }: TreeSample): EntityId | null => {
    const { share, metres, fromAge } = TREES.loved;
    if (hashToUnit(seed, cell, 1) >= share) return null;
    const near = settlements.settlements
      .flatMap((s) => (s.home ? [{ s, away: metresBetween(s.home, at) }] : []))
      .sort((a, b) => a.away - b.away)[0];
    if (!near || near.away > metres) return null;
    const { members } = near.s;
    const fond = options
      .people()
      .persons.filter(
        (p) =>
          members.includes(p.id) &&
          ageAt(p, options.now()) >= fromAge &&
          p.likes.includes(Like.Forest),
      );
    return fond[Math.floor(hashToUnit(seed, cell, 2) * fond.length)]?.id ?? null;
  };

  return {
    get held() {
      return held?.tree.cell ?? null;
    },
    get trees() {
      return trees;
    },
    liftRefusal,
    setDownRefusal(at) {
      const where = landing(at);
      return typeof where !== 'string' || where === 'still' ? null : where;
    },
    lift(cell) {
      const refused = liftRefusal(cell);
      if (refused !== null) return refused;
      held = find(cell);
      return null;
    },
    setDown(at, tick) {
      if (held === null) return 'gone';
      const { tree, isLying } = held;
      const where = at ? landing(at) : 'still';
      held = null;
      if (where === 'still') return null;
      if (typeof where === 'string') return where;
      // Whoever loved it grieved when it was pulled up, not each time it is moved.
      const lover = isLying ? null : loverOf(tree);
      if ('village' in where) {
        change(withoutTree(trees, tree.cell));
        settlements.giveWood(
          where.village.settlement,
          { kg: woodKg(tree), at: woodPlaceOf(where.village), lover },
          tick,
        );
        return null;
      }
      change(withLying(trees, tree, where.at));
      options.record({
        ...{ tick, kind: EventKind.TreePulled, by: Author.God, at: where.at },
        ...{ who: [lover], numbers: [lover === null ? 0 : 1] },
      });
      return null;
    },
    forget() {
      held = null;
      change({ taken: [], lying: [] });
    },
  };
}
