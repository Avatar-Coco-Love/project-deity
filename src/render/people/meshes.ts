/**
 * The five looks of people as one table of vertices (M5-04), a row per look, so that everyone near
 * is one draw call and everyone far another. See docs/ARCHITECTURE.md, "People rendering".
 */

import { type ShapeTable, coarseTable } from '../shadowShapes';
import {
  PERSON_LOOKS,
  PERSON_PART,
  SETTLEMENT_MODELS,
  type SettlementModelName,
} from '../../shared/models/settlement';
import type { Model } from '../../shared/models/model';
import { decodeModel } from '../models';

/** What a colour stands for: only these differ from person to person. */
export const PAINT = { Fixed: 0, Skin: 1, Cloth: 2, Hair: 3 } as const;
const PAINT_OF: Readonly<Record<string, number>> = {
  skin: PAINT.Skin,
  cloth: PAINT.Cloth,
  hair: PAINT.Hair,
};

export const PART_COUNT = Object.keys(PERSON_PART).length;

export interface PeopleMeshes {
  /** Vertices of the largest look; the others end in points without area. */
  readonly vertexCount: number;
  readonly rows: number;
  /** Two texels per vertex, in two lines per row: position and part; colour and paint. */
  readonly texels: Float32Array;
  /** Pivots by row and part (metres). */
  readonly pivots: Float32Array;
  /**
   * How far the arms swing by row: left, right, and what is carried (radians). An arm that holds
   * something up does not, one that holds something swings little.
   */
  readonly swing: Float32Array;
  /** Height of the hips by row (metres): the length of a leg. */
  readonly legs: Float32Array;
  /** Top by row (metres): the head, or what is held over it; not a spear beside it. */
  readonly tops: Float32Array;
}

const SWING = 0.5;
const SWING_HOLDING = 0.1;

function modelsOf(far: boolean): Model[] {
  return PERSON_LOOKS.map((look) => {
    const name = (far ? `${look}_far` : look) as SettlementModelName;
    return SETTLEMENT_MODELS[name];
  });
}

/** The table of the near or the far version of every look. */
export function peopleMeshes(far: boolean): PeopleMeshes {
  const models = modelsOf(far);
  const rows = models.length;
  const vertexCount = 3 * Math.max(...models.map((m) => m.triangles));
  const texels = new Float32Array(2 * rows * vertexCount * 4);
  const pivots = new Float32Array(3 * rows * PART_COUNT);
  const swing = new Float32Array(3 * rows);
  const legs = new Float32Array(rows);
  const tops = new Float32Array(rows);
  models.forEach((model, row) => {
    const { position, tint, part, material } = decodeModel(model);
    const paints = model.materials.map(({ name }) => PAINT_OF[name] ?? PAINT.Fixed);
    for (let v = 0; v < part.length; v++) {
      const at = 4 * (2 * row * vertexCount + v);
      texels.set(position.subarray(3 * v, 3 * v + 3), at);
      texels[at + 3] = part[v] as number;
      const color = at + 4 * vertexCount;
      texels.set(tint.subarray(4 * v, 4 * v + 3), color);
      texels[color + 3] = paints[material[v] as number] as number;
    }
    model.parts.forEach(({ pivot }, i) => pivots.set(pivot, 3 * (PART_COUNT * row + i)));
    legs[row] = pivots[3 * (PART_COUNT * row + PERSON_PART.LegLeft) + 1] as number;
    const holders = model.parts[PERSON_PART.Carried]?.heldBy ?? [];
    const armSwing = (arm: string): number =>
      !holders.includes(arm) ? SWING : holders.length > 1 ? 0 : SWING_HOLDING;
    const right = armSwing('arm_right');
    swing.set([armSwing('arm_left'), right, holders.length === 1 ? right : 0], 3 * row);
    for (let v = 0; v < part.length; v++) {
      if (part[v] === PERSON_PART.Carried && holders.length === 1) continue;
      tops[row] = Math.max(tops[row] as number, position[3 * v + 1] as number);
    }
    // What is carried turns with the arm, about the shoulder.
    if (holders.length === 1) {
      const from = 3 * (PART_COUNT * row + PERSON_PART.ArmRight);
      pivots.copyWithin(3 * (PART_COUNT * row + PERSON_PART.Carried), from, from + 3);
    }
  });
  return { vertexCount, rows, texels, pivots, swing, legs, tops };
}

/**
 * People in the shadow map (M3-32), 12 triangles: its texels are as wide as an arm, so one hull over all
 * of them does, that walks as they do.
 */
export function personShape(meshes: PeopleMeshes): ShapeTable {
  return coarseTable(meshes, () => ({ hull: '', corners: 8 }));
}
