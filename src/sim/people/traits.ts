/** Character traits (M5-02): a registry. A new trait is a new entry, with its effect. */

import { Reading } from '../../shared/chronicle';
import type { Effects } from './effects';
import { Skill } from './skills';

/** Trait ids. Stable (saved): append new ones at the end, keep retired ones. */
export const Trait = {
  Brave: 0,
  Timid: 1,
  Diligent: 2,
  Lazy: 3,
  Sociable: 4,
  Solitary: 5,
  Kind: 6,
  Vengeful: 7,
  Cheerful: 8,
  Gloomy: 9,
  Patient: 10,
  Restless: 11,
  Devout: 12,
  Doubting: 13,
  Greedy: 14,
  Handy: 15,
} as const;
export type Trait = (typeof Trait)[keyof typeof Trait];

export interface TraitInfo {
  readonly name: string;
  readonly effects: Effects;
  /** Nobody has both. Holds in both directions. */
  readonly opposite?: Trait;
}

/** By {@link Trait}. */
export const TRAITS = [
  {
    name: 'brave',
    opposite: Trait.Timid,
    effects: [
      { on: 'reading', reading: Reading.Wonder, points: 8 },
      { on: 'jobChoice', skill: Skill.Hunting, points: 20 },
      { on: 'mood', when: 'storm', points: 4 },
    ],
  },
  {
    name: 'timid',
    opposite: Trait.Brave,
    effects: [
      { on: 'growth', points: 10 },
      { on: 'reading', reading: Reading.Wrath, points: 16 },
      { on: 'jobChoice', skill: Skill.Hunting, points: -25 },
      { on: 'mood', when: 'storm', points: -10 },
      { on: 'mood', when: 'sawDeath', points: -10 },
    ],
  },
  {
    name: 'diligent',
    opposite: Trait.Lazy,
    effects: [
      { on: 'reading', reading: Reading.Ease, points: -12 },
      { on: 'workSpeed', skill: 'any', factor: 1.12 },
      { on: 'mood', when: 'idle', points: -5 },
    ],
  },
  {
    name: 'lazy',
    opposite: Trait.Diligent,
    effects: [
      { on: 'reading', reading: Reading.Ease, points: 16 },
      { on: 'workSpeed', skill: 'any', factor: 0.85 },
      { on: 'mood', when: 'idle', points: 8 },
    ],
  },
  {
    name: 'sociable',
    opposite: Trait.Solitary,
    effects: [
      { on: 'trust', points: 5 },
      { on: 'growth', points: 10 },
      { on: 'relationships', grows: 'friendship', factor: 1.5 },
      { on: 'mood', when: 'inCompany', points: 6 },
      { on: 'mood', when: 'alone', points: -8 },
    ],
  },
  {
    name: 'solitary',
    opposite: Trait.Sociable,
    effects: [
      { on: 'trust', points: -10 },
      { on: 'relationships', grows: 'friendship', factor: 0.6 },
      { on: 'mood', when: 'alone', points: 6 },
      { on: 'mood', when: 'inCompany', points: -5 },
    ],
  },
  {
    name: 'kind',
    opposite: Trait.Vengeful,
    effects: [
      { on: 'trust', points: 10 },
      { on: 'reading', reading: Reading.Mercy, points: 6 },
      { on: 'relationships', grows: 'grudge', factor: 0.5 },
      { on: 'jobChoice', skill: Skill.Healing, points: 20 },
    ],
  },
  {
    name: 'vengeful',
    opposite: Trait.Kind,
    effects: [
      { on: 'reading', reading: Reading.Wrath, points: 10 },
      { on: 'relationships', grows: 'grudge', factor: 2 },
    ],
  },
  {
    name: 'cheerful',
    opposite: Trait.Gloomy,
    effects: [
      { on: 'reading', reading: Reading.Mercy, points: 8 },
      { on: 'mood', when: 'sunshine', points: 5 },
      { on: 'mood', when: 'withFamily', points: 5 },
      { on: 'relationships', grows: 'friendship', factor: 1.2 },
    ],
  },
  {
    name: 'gloomy',
    opposite: Trait.Cheerful,
    effects: [
      { on: 'reading', reading: Reading.Neglect, points: 10 },
      { on: 'reading', reading: Reading.Wrath, points: 5 },
      { on: 'mood', when: 'night', points: -5 },
      { on: 'mood', when: 'sawDeath', points: -8 },
    ],
  },
  {
    name: 'patient',
    opposite: Trait.Restless,
    effects: [
      { on: 'growth', points: -10 },
      { on: 'workSpeed', skill: Skill.Fishing, factor: 1.15 },
      { on: 'workSpeed', skill: Skill.Crafting, factor: 1.15 },
      { on: 'relationships', grows: 'grudge', factor: 0.8 },
    ],
  },
  {
    name: 'restless',
    opposite: Trait.Patient,
    effects: [
      { on: 'growth', points: 10 },
      { on: 'jobChoice', skill: Skill.Foraging, points: 15 },
      { on: 'jobChoice', skill: Skill.Herding, points: 15 },
      { on: 'mood', when: 'idle', points: -6 },
    ],
  },
  {
    name: 'devout',
    opposite: Trait.Doubting,
    effects: [
      { on: 'trust', points: 10 },
      { on: 'reading', reading: Reading.Mercy, points: 14 },
      { on: 'reading', reading: Reading.Wonder, points: 8 },
      { on: 'reading', reading: Reading.Chance, points: -14 },
      { on: 'mood', when: 'atWorship', points: 10 },
      { on: 'mood', when: 'sawMiracle', points: 10 },
    ],
  },
  {
    name: 'doubting',
    opposite: Trait.Devout,
    effects: [
      { on: 'trust', points: -25 },
      { on: 'reading', reading: Reading.Chance, points: 24 },
      { on: 'mood', when: 'atWorship', points: -8 },
    ],
  },
  {
    name: 'greedy',
    effects: [
      { on: 'reading', reading: Reading.Neglect, points: 10 },
      { on: 'reading', reading: Reading.Ease, points: 10 },
      { on: 'mood', when: 'hungry', points: -10 },
      { on: 'jobChoice', skill: Skill.Mining, points: 15 },
      { on: 'relationships', grows: 'grudge', factor: 1.3 },
    ],
  },
  {
    name: 'handy',
    effects: [
      { on: 'workSpeed', skill: Skill.Building, factor: 1.2 },
      { on: 'workSpeed', skill: Skill.Crafting, factor: 1.2 },
    ],
  },
] as const satisfies Readonly<Record<Trait, TraitInfo>> & readonly TraitInfo[];

/** Whether nobody has both. */
export function traitsClash(a: Trait, b: Trait): boolean {
  const info: TraitInfo = TRAITS[a];
  return info.opposite === b;
}
