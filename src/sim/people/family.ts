/** Kinship, worked out from the parents (M5-02). */

import type { EntityId } from '../../shared/types';
import type { Kin } from './person';

/** Finds anyone, living or dead. */
export type KinLookup = (id: EntityId) => Pick<Kin, 'id' | 'parents'> | undefined;

/**
 * Too near to marry: one descends from the other, or they share a parent or grandparent (siblings
 * and half-siblings, aunts and uncles, first cousins).
 */
export function closeKin(a: EntityId, b: EntityId, find: KinLookup): boolean {
  const line = (id: EntityId): Set<EntityId> => {
    const ids = new Set([id]);
    // A set also visits what is added while it is walked: stop after two generations.
    for (let generation = 0; generation < 2; generation++) {
      for (const known of [...ids]) for (const p of find(known)?.parents ?? []) ids.add(p);
    }
    return ids;
  };
  const mine = line(a);
  return [...line(b)].some((id) => mine.has(id));
}
