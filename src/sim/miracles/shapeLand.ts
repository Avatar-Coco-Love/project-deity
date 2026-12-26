/**
 * Raising and lowering land (M4-04), the first miracle: its rules and the list of terrain edits,
 * which it owns. Pure and deterministic, stepped by commands from `Sim.tick()`. See
 * docs/ARCHITECTURE.md, "Terrain edits".
 */

import { Author, EventKind } from '../../shared/chronicle';
import type { ShapeLandKind } from '../../shared/commands';
import type { CommandRejectionReason } from '../../shared/events';
import { unitOrNull } from '../../shared/math';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { SurfacePoint, Tick } from '../../shared/types';
import {
  type TerrainEdit,
  applyTerrainEdit,
  mergedDab,
  terrainEditList,
} from '../../world/terrainEdits';
import type { World } from '../../world/worldQuery';
import type { RecordEvent } from '../chronicle';
import type { Effigy } from '../effigies';
import type { FaithStore } from '../faith';
import type { FogGrid } from '../fog';
import { SITE_PARAMS } from '../settlements/params';
import { isWithin } from '../settlements/site';
import { SHAPE_LAND } from './params';

/** The part of the world this miracle reads and changes. */
export type ShapeableWorld = Pick<
  World,
  'standingWaterAt' | 'elevationM' | 'elevationAfterEditM' | 'setTerrainEdits'
>;

export interface ShapeLandSystem {
  /** All edits (a new array whenever they change). */
  readonly edits: readonly TerrainEdit[];
  /** The generated planet, which gets the edits; until then every dab is refused (`notReady`). */
  setWorld(world: ShapeableWorld | null): void;
  /** Why a dab at `target` would be refused now, or null. Changes nothing. */
  refusal(kind: ShapeLandKind, target: SurfacePoint): CommandRejectionReason | null;
  /** Changes the land, pays for it and reports it: the dab, or why not (then nothing changed). */
  cast(kind: ShapeLandKind, target: SurfacePoint, tick: Tick): TerrainEdit | CommandRejectionReason;
}

const rad = (m: number): number => m / PLANET_RADIUS_M;
const RADIUS = rad(SHAPE_LAND.radiusM);

export interface ShapeLandOptions {
  readonly fog: FogGrid | null;
  readonly faith: FaithStore;
  readonly effigies: () => readonly Effigy[];
  /** The middles of the settlements (M5-03). Default none. */
  readonly homes?: () => readonly SurfacePoint[];
  /** Edits of a saved world. Default none. */
  readonly edits?: readonly TerrainEdit[] | undefined;
  /** Told of every dab, with the whole metres the ground at its target moved. */
  readonly record?: RecordEvent;
}

export function createShapeLand(options: ShapeLandOptions): ShapeLandSystem {
  const { fog, faith, effigies, homes = () => [] } = options;
  let world: ShapeableWorld | null = null;
  let edits = terrainEditList(options.edits ?? []);

  /** The brush would reach the foot of an effigy or the ground of a settlement. */
  const nearBuilt = (c: SurfacePoint): boolean => {
    const { radiusM, effigyFootM } = SHAPE_LAND;
    return (
      effigies().some((e) => isWithin(e.position, c, radiusM + effigyFootM)) ||
      homes().some((h) => isWithin(h, c, radiusM + SITE_PARAMS.radiusM))
    );
  };

  /** The dab and the list after it, or why not. */
  const plan = (
    kind: ShapeLandKind,
    target: SurfacePoint,
  ): { dab: TerrainEdit; next: readonly TerrainEdit[]; moved: number } | CommandRejectionReason => {
    const p = unitOrNull(target);
    if (!p) return 'invalid';
    if (!world) return 'notReady';
    // Faith comes from effigies alone: spent before the first one stands, it would never return.
    if (effigies().length === 0) return 'noEffigy';
    // Before anything that would tell what lies under the fog.
    if (fog && !fog.isRevealed(p.x, p.y, p.z)) return 'fog';
    const water = world.standingWaterAt(p.x, p.y, p.z);
    if (water !== 'none') return water;
    const metres = kind === 'raiseLand' ? SHAPE_LAND.stepM : -SHAPE_LAND.stepM;
    const asked: TerrainEdit = { center: p, radius: RADIUS, metres };
    const merged = mergedDab(edits, asked, rad(SHAPE_LAND.mergeM));
    // Moved too near something that came after the edit it would join: it stays where asked.
    const dab = nearBuilt(merged.center) ? asked : merged;
    if (nearBuilt(dab.center)) return 'occupied';
    const now = world.elevationM(p.x, p.y, p.z);
    const moved = Math.abs(world.elevationAfterEditM(p.x, p.y, p.z, dab) - now);
    if (moved < SHAPE_LAND.minEffectM) return 'limit';
    const next = applyTerrainEdit(edits, dab);
    if (next.length > SHAPE_LAND.maxEdits) return 'full';
    // Last, as for effigies: no use saving up for a dab that would be refused anyway.
    return faith.canAfford(SHAPE_LAND.cost) ? { dab, next, moved } : 'faith';
  };

  return {
    get edits() {
      return edits;
    },
    setWorld(next) {
      world = next;
      world?.setTerrainEdits(edits);
    },
    refusal(kind, target) {
      const planned = plan(kind, target);
      return typeof planned === 'string' ? planned : null;
    },
    cast(kind, target, tick) {
      const planned = plan(kind, target);
      if (typeof planned === 'string') return planned;
      faith.spend(SHAPE_LAND.cost);
      edits = planned.next;
      world?.setTerrainEdits(edits);
      options.record?.({
        tick,
        kind: kind === 'raiseLand' ? EventKind.LandRaised : EventKind.LandLowered,
        by: Author.God,
        at: planned.dab.center,
        who: [],
        numbers: [Math.round(planned.moved)],
      });
      return planned.dab;
    },
  };
}
