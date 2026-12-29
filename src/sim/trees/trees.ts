/**
 * What the god's hand has done to the trees (M5-59). The trees themselves are made from the seed and
 * never change (`World.treeAt`); here is only which of them stand no more, and which lie somewhere.
 * A tree is known by its cell of the plant lattice, standing, held or lying. Pure and deterministic.
 */

import type { SurfacePoint } from '../../shared/types';
import { PLANT_TYPES, PlantKind } from '../../world/vegetation/palette';
import { PLANT_LATTICE_N } from '../../world/vegetation/scatter';
import { type TreeSample, treeHeightM } from '../../world/worldQuery';
import { TREES } from './params';

/** A tree on the ground, plain data: how it looks stays with it, whatever becomes of its old place. */
export type LyingTree = TreeSample;

export interface Trees {
  /** Cells whose tree was pulled up, the first pulled up first. */
  readonly taken: readonly number[];
  /** What lies on the ground, the longest there first. Each of them is in `taken` or was once. */
  readonly lying: readonly LyingTree[];
}

export const NO_TREES: Trees = Object.freeze({
  taken: Object.freeze([]),
  lying: Object.freeze([]),
});

/** Firewood of a tree, in whole kg. */
export const woodKg = (tree: Pick<TreeSample, 'type' | 'size'>): number =>
  Math.max(1, Math.round(TREES.woodKgPerM2 * treeHeightM(tree) ** 2));

/** The last `most` of them. */
const newest = <T>(all: readonly T[], most: number): readonly T[] =>
  Object.freeze(all.length > most ? all.slice(all.length - most) : all);

/** The tree is gone from where it stood or lay. */
export function withoutTree({ taken, lying }: Trees, cell: number): Trees {
  return Object.freeze({
    // Again if a new one had grown there: it is the last to come back.
    taken: newest([...taken.filter((c) => c !== cell), cell], TREES.mostTaken),
    lying: Object.freeze(lying.filter((t) => t.cell !== cell)),
  });
}

/** It lies at `at` from now on, and stands no more. */
export function withLying(trees: Trees, tree: TreeSample, at: SurfacePoint): Trees {
  const { taken, lying } = withoutTree(trees, tree.cell);
  const { x, y, z } = at;
  const laid = Object.freeze({ ...tree, at: Object.freeze({ x, y, z }) });
  return Object.freeze({ taken, lying: newest([...lying, laid], TREES.mostLying) });
}

/** Checked, frozen copy of what a save holds, for `readSave`. Throws on the first fault. */
export function readTrees(raw: unknown): Trees {
  const fail = (): never => {
    throw new RangeError('trees');
  };
  const { taken, lying } = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(taken) || taken.length > TREES.mostTaken) return fail();
  if (!Array.isArray(lying) || lying.length > TREES.mostLying) return fail();
  const whole = (x: unknown, most: number): number =>
    typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= most ? x : fail();
  const cellOf = (x: unknown): number => whole(x, 6 * PLANT_LATTICE_N ** 2 - 1);
  const cells = Array.from(taken as unknown[], cellOf);
  const trees = Array.from(lying as unknown[], (item): LyingTree => {
    const t = (item ?? {}) as Record<string, unknown>;
    const { x, y, z } = (t['at'] ?? {}) as Record<string, unknown>;
    const isPlace =
      typeof x === 'number' &&
      typeof y === 'number' &&
      typeof z === 'number' &&
      Math.abs(Math.hypot(x, y, z) - 1) < 1e-6;
    if (!isPlace) return fail();
    const type = whole(t['type'], PLANT_TYPES.length - 1);
    if (type === 0 || PLANT_TYPES[type]?.kind !== PlantKind.Tree) fail();
    return Object.freeze({
      ...{ cell: cellOf(t['cell']), at: Object.freeze({ x, y, z }), type },
      ...{ size: whole(t['size'], 255), tint: whole(t['tint'], 255) },
      rotation: whole(t['rotation'], 255),
    });
  });
  if (new Set(cells).size < cells.length) fail();
  if (new Set(trees.map((t) => t.cell)).size < trees.length) fail();
  return Object.freeze({ taken: Object.freeze(cells), lying: Object.freeze(trees) });
}
