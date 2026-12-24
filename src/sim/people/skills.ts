/** What people can be good at: the livelihoods of M5-06, M5-07, M5-10 and M5-12. */

/** Skill ids: the index in `Person.skills`. Stable: append new ones at the end. */
export const Skill = {
  Foraging: 0,
  Hunting: 1,
  Fishing: 2,
  Woodcutting: 3,
  Building: 4,
  Farming: 5,
  Herding: 6,
  Mining: 7,
  Crafting: 8,
  Healing: 9,
} as const;
export type Skill = (typeof Skill)[keyof typeof Skill];

/** By {@link Skill}. */
export const SKILL_NAMES = [
  'foraging',
  'hunting',
  'fishing',
  'woodcutting',
  'building',
  'farming',
  'herding',
  'mining',
  'crafting',
  'healing',
] as const satisfies Readonly<Record<Skill, string>> & readonly string[];

export const SKILL_COUNT = SKILL_NAMES.length;
