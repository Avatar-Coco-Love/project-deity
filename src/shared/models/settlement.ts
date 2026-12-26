/**
 * The models a settlement is drawn with (M5-31): buildings, people, the first effigy. See
 * docs/ARCHITECTURE.md, "Settlement models".
 */

import type { ModelFile } from './model';
import data from './settlement.json';

export type SettlementModelName = keyof typeof data.models;

export const SETTLEMENT_MODELS = (data as unknown as ModelFile<SettlementModelName>).models;

/** The looks of people; each also has a cheap version for afar, `<name>_far`. */
export const PERSON_LOOKS = ['villager', 'gatherer', 'elder', 'hunter', 'child'] as const;

/**
 * Part numbers, the same in every person, near and far. Not everybody carries something. What is
 * carried moves with what holds it; an arm that holds something up (the basket on the head of the
 * gatherer, whose `heldBy` names the head too) does not swing.
 */
export const PERSON_PART = {
  Body: 0,
  Head: 1,
  ArmLeft: 2,
  ArmRight: 3,
  LegLeft: 4,
  LegRight: 5,
  Carried: 6,
} as const;
