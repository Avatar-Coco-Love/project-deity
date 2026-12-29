/**
 * Trees that do not stand where they grew (M5-59): the one in the god's hand and those that lie on the
 * ground, drawn with the shapes and the shader of the vegetation in one draw call of their own. They
 * are few, so they are placed anew in every frame. See docs/systems/vegetation.md, "Vegetation rendering".
 */

import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { type TreeSample, treeHeightM } from '../world/worldQuery';
import { TEMPERATURE_SCALE } from '../world/faceMesh';
import { type InstancePool, approach } from './instancing';

/** Added to the type of a plant that lies on the ground (`iAttr.x`; there are far fewer types). */
export const LYING_TYPE = 128;

/** The roots hang so far over the ground: this share of the distance to the camera, metres. */
const AIR_SHARE = 0.04;
const MIN_AIR_M = 2;
const MAX_AIR_M = 12;
const RISE_S = 0.14;

/** Seasonal look of a plant, as its chunk brought it. */
export interface PlantClimate {
  readonly climate: Int16Array;
  readonly foliage: Uint8Array;
}
/** Until its chunk is there: warm, and in leaf. */
const IN_LEAF: PlantClimate = {
  climate: new Int16Array(4).fill(15 * TEMPERATURE_SCALE),
  foliage: new Uint8Array(4).fill(255),
};

/** The tree in the hand, over which ground; `isDown`: it comes down there now. */
export interface HeldTree {
  readonly tree: number;
  readonly at: Vec3;
  readonly isDown: boolean;
}

export interface LooseTree {
  readonly tree: TreeSample;
  readonly look: PlantClimate | undefined;
}

export interface LooseTrees {
  /** Places them; `held` over its ground. Returns the triangles drawn. */
  update(
    lying: readonly LooseTree[],
    held: LooseTree | null,
    at: HeldTree | null,
    dt: number,
  ): void;
  /** How far the roots of the held tree are over the ground now, metres. */
  readonly airM: number;
  readonly triangles: number;
}

export function createLooseTrees(options: {
  readonly pool: InstancePool;
  /** Planet radius in world units. */
  readonly radius: number;
  /** World radius of the ground drawn there. */
  readonly groundAt: (x: number, y: number, z: number) => number;
  readonly camera: () => Vec3;
}): LooseTrees {
  const { pool, radius, groundAt } = options;
  const toWorld = radius / PLANET_RADIUS_M;
  let airM = 0;
  pool.begin();
  pool.end();
  const put = ({ tree, look = IN_LEAF }: LooseTree, at: Vec3, overM: number, down: boolean) => {
    const k = pool.reserve(1);
    const r = groundAt(at.x, at.y, at.z) + overM * toWorld;
    (pool.array('iPos') as Float32Array).set([at.x * r, at.y * r, at.z * r], 3 * k);
    const type = tree.type + (down ? LYING_TYPE : 0);
    (pool.array('iAttr') as Uint8Array).set([type, tree.size, tree.tint, tree.rotation], 4 * k);
    (pool.array('iClimate') as Int16Array).set(look.climate, 4 * k);
    (pool.array('iFoliage') as Uint8Array).set(look.foliage, 4 * k);
    (pool.array('iBorn') as Float32Array)[k] = -1e9;
  };
  return {
    get airM() {
      return airM;
    },
    get triangles() {
      return pool.triangles;
    },
    update(lying, held, over, dt) {
      if (lying.length === 0 && !held && pool.count === 0) return;
      pool.begin();
      for (const t of lying) put(t, t.tree.at, 0, true);
      if (held && over) {
        const { at, isDown } = over;
        const r = groundAt(at.x, at.y, at.z);
        const c = options.camera();
        const away = Math.hypot(at.x * r - c.x, at.y * r - c.y, at.z * r - c.z) / toWorld;
        // A tall tree does not have to rise far to be seen in the air.
        const up = Math.min(
          MAX_AIR_M,
          Math.max(MIN_AIR_M, AIR_SHARE * away, 0.1 * treeHeightM(held.tree)),
        );
        airM = approach(airM, isDown ? 0 : up, dt, RISE_S);
        put(held, at, airM, false);
      } else airM = 0;
      pool.end();
    },
  };
}
