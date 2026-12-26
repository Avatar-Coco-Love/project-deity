/**
 * What a person looks like (M5-04): which model, how large, which colours. A function of the person
 * and the tick alone, so everyone looks the same tomorrow. Clothes tell the house, a spear or a
 * basket the trade. See docs/ARCHITECTURE.md, "People rendering".
 */

import { hash32, hashToUnit } from '../../shared/rng';
import type { PERSON_LOOKS } from '../../shared/models/settlement';
import type { Tick } from '../../shared/types';
import { PACE } from '../../sim/movement';
import { ADULT_AGE, type Person, Sex, Skill, ageAt } from '../../sim/people';

export type PersonLook = (typeof PERSON_LOOKS)[number];

/** sRGB. One tribe: near each other. */
export const SKIN_TONES = [0x8f5c3e, 0x9d6847, 0xad7552, 0xbb835d, 0xc79069] as const;
/** Plant and earth dyes, a house has one of them. */
export const CLOTH_DYES = [
  0x9e402e, 0x406b73, 0xb08a3c, 0x5f6e3a, 0x7d4a63, 0xb9ab8c, 0xa8602f, 0x4d5a78,
] as const;
/** The last three are grey. */
export const HAIR_COLORS = [
  0x211712, 0x2b1f17, 0x3d2616, 0x5c361c, 0x8d877d, 0xb8b5ad, 0xd2cfc8,
] as const;
const GREYS = 3;

export interface PersonStyle {
  readonly look: PersonLook;
  /** Size relative to the model. */
  readonly size: number;
  /** Indices into the lists above. */
  readonly skin: number;
  readonly cloth: number;
  readonly hair: number;
  /** Brightness of the clothes. */
  readonly shade: number;
  /** 0..1, for whatever is to differ between people. */
  readonly luck: number;
}

const pick = (n: number, u: number): number => Math.min(n - 1, Math.floor(u * n));

/** Share of its grown size (the child of the models is about 6) by age in years. */
function childSize(age: number): number {
  return age < 6 ? 0.62 + (0.38 * age) / 6 : 1 + (0.38 * (age - 6)) / (ADULT_AGE - 6);
}

export function lookOf(person: Person, tick: Tick): PersonLook {
  const age = ageAt(person, tick);
  if (age < ADULT_AGE) return 'child';
  if (age >= PACE.elderAge) return 'elder';
  let best = 0;
  person.skills.forEach((level, i) => {
    if (level > (person.skills[best] as number)) best = i;
  });
  return best === Skill.Hunting ? 'hunter' : best === Skill.Foraging ? 'gatherer' : 'villager';
}

export function styleOf(person: Person, tick: Tick): PersonStyle {
  const { id, house, sex } = person;
  const age = ageAt(person, tick);
  const luck = (use: number): number => hashToUnit(hash32(id, use));
  const look = lookOf(person, tick);
  const own = 0.96 + 0.08 * luck(1);
  const family = hashToUnit(hash32(house, 1)) * (SKIN_TONES.length - 1);
  const skin = Math.round(family + 1.2 * (luck(2) - 0.5));
  const grey = look === 'elder' ? 1 : age > 45 ? 0.4 : 0;
  const dark = HAIR_COLORS.length - GREYS;
  return {
    look,
    size: own * (look === 'child' ? childSize(age) : sex === Sex.Male ? 1.03 : 0.96),
    skin: Math.min(SKIN_TONES.length - 1, Math.max(0, skin)),
    // Neighbouring houses never share a dye.
    cloth: house % CLOTH_DYES.length,
    hair: luck(3) < grey ? dark + pick(GREYS, luck(4)) : pick(dark, luck(4)),
    shade: 0.82 + 0.3 * luck(5),
    luck: luck(6),
  };
}
