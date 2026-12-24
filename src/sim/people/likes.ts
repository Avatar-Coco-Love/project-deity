/**
 * What people like or dislike (M5-02): one registry for both. A new entry says what it does to
 * those who like it and to those who do not.
 */

import type { Effects, Moment } from './effects';
import { Skill } from './skills';

/** Ids for `Person.likes` and `dislikes`. Stable (saved): append at the end, keep retired ones. */
export const Like = {
  Sunshine: 0,
  Rain: 1,
  Snow: 2,
  Storms: 3,
  Night: 4,
  Sea: 5,
  Forest: 6,
  Heights: 7,
  Animals: 8,
  Fish: 9,
  Meat: 10,
  Bread: 11,
  Berries: 12,
  Crowds: 13,
  Worship: 14,
  Hunting: 15,
  Fishing: 16,
  Woodcutting: 17,
  Building: 18,
  Farming: 19,
  Herding: 20,
  Crafting: 21,
} as const;
export type Like = (typeof Like)[keyof typeof Like];

export interface LikeInfo {
  readonly name: string;
  readonly liked: Effects;
  readonly disliked: Effects;
}

/** Something that is there or happens: it moves the mood. */
const mood = (name: string, when: Moment, liked: number, disliked: number): LikeInfo => ({
  name,
  liked: [{ on: 'mood', when, points: liked }],
  disliked: [{ on: 'mood', when, points: disliked }],
});

/** A kind of work: done sooner and better by those who like it. */
const work = (name: string, skill: Skill): LikeInfo => ({
  name,
  liked: [
    { on: 'jobChoice', skill, points: 15 },
    { on: 'workSpeed', skill, factor: 1.05 },
  ],
  disliked: [
    { on: 'jobChoice', skill, points: -15 },
    { on: 'workSpeed', skill, factor: 0.92 },
  ],
});

/** By {@link Like}. */
export const LIKES = [
  mood('sunshine', 'sunshine', 6, -4),
  mood('rain', 'rain', 6, -6),
  mood('snow', 'snow', 6, -6),
  mood('storms', 'storm', 8, -8),
  mood('the night', 'night', 4, -4),
  mood('the sea', 'nearSea', 6, -5),
  mood('the forest', 'inForest', 6, -5),
  mood('high places', 'onHeights', 6, -8),
  mood('animals', 'nearAnimals', 6, -6),
  mood('fish', 'ateFish', 8, -8),
  mood('meat', 'ateMeat', 8, -8),
  mood('bread', 'ateGrain', 8, -6),
  mood('berries and roots', 'ateForage', 8, -6),
  mood('crowds', 'inCompany', 5, -6),
  mood('prayer', 'atWorship', 8, -8),
  work('hunting', Skill.Hunting),
  work('fishing', Skill.Fishing),
  work('cutting wood', Skill.Woodcutting),
  work('building', Skill.Building),
  work('field work', Skill.Farming),
  work('tending animals', Skill.Herding),
  work('making things', Skill.Crafting),
] as const satisfies Readonly<Record<Like, LikeInfo>> & readonly LikeInfo[];
