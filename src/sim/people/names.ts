/**
 * Names (M5-02): a registry of naming customs and the pick of names that are easy to tell apart.
 * A name says nothing about a person that the record does not.
 */

import type { Rng } from '../../shared/rng';
import { Sex } from './person';

export interface NamingCustom {
  readonly name: string;
  readonly onsets: readonly string[];
  readonly vowels: readonly string[];
  readonly links: readonly string[];
  /** By `Sex`. */
  readonly ends: readonly [female: readonly string[], male: readonly string[]];
}

const words = (list: string): readonly string[] => list.split(' ');

/** A name is onset, vowel, link and end, sometimes with a second vowel and link: Br-e-n-a. */
export const NAMING_CUSTOMS: readonly NamingCustom[] = [
  {
    name: 'coast',
    onsets: words('B Br C D F G H K L M N P R S T Tr V W'),
    vowels: words('a e i o ae'),
    links: words('l ll n nn r s v d m'),
    ends: [words('a ah eth i is wyn ena'), words('an ek en or o os ac')],
  },
  {
    name: 'highland',
    onsets: words('B D Dr F Fr G Gr H J K M R S Sk St T Th V'),
    vowels: words('a e i o u'),
    links: words('d g k l n r v'),
    ends: [words('a dis ja ith la run va'), words('ald ar i ik mar orn ulf')],
  },
  {
    name: 'plains',
    onsets: words('B Ch D F G H J K L M N R S Sh T V Y Z'),
    vowels: words('a e i o u'),
    links: words('b d l m n r s sh v z'),
    ends: [words('a ani een eh i ika iya'), words('ad ak esh im o oun ur')],
  },
];

/**
 * Beginnings and parts that make a name rude, a slur or a grim joke in one of the larger languages.
 * Look through what new syllables can form before adding them.
 */
const UNFIT = new RegExp(
  [
    // Bodies, sex and insults
    'anal|anus|bob|boll|bon[ei]r|bub|bug|bum|cac|coc|colon|col[ao]|conn?[aeo]|dik|dum|faen|fag|fann|fella',
    'fi[gk]|fo[dg]|foll|fu[dgk]|gon[ao]|hod[ei]|homo|hor[ae]|hur[aei]|ji[sz]|k[aiou]k|kaz|kon[ao]|kul[ao]',
    'kum|kurv|kus|labi|lolit|lub|mama|mam+[ao]|mari[ck]a|merd|moles|moron|mushi|nob|nud|p[ae]ed|ped',
    'pen[aeio]|pim|pis|pol[ae]|poll|rap[ei]|sadis|sem[ei]n|senil|shiz|si[ck]|sodo|su[ck]|tran|turd|urin',
    'vag|vomi|vulv|yeb|yob|z[eio]b|ziz|zona|baka|dild|kag|gash|tarad',
    // Peoples and faiths
    'allah|chav|chin|chim|cho[dln]|chu[dl]|gok|guk|haram|heb|jesu|jig|jud|kanak|koran|moro|n[ei]g|ramadan|sudak|yid',
    // Deeds and those known for them
    'devil|drug|hamas|hell|kil|laden|lenin|malad|nasi|naz|hiv|sadam|stalin|thug|tum',
  ].join('|'),
  'i',
);

/** Whether anybody could go by it without a smirk. */
export function isFitName(name: string): boolean {
  return !UNFIT.test(name);
}

/** House names: things of the land, so a house is easy to remember and to draw. */
export const HOUSE_NAMES: readonly string[] = words(
  'Heron Alder Flint Otter Raven Barley Willow Hare Ember Salmon Thistle Badger Birch Falcon ' +
    'Clay Stag Rowan Sorrel Tern Boulder',
);

/** Whether one letter changed, added or left out makes one of the other. */
export function lookAlike(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  const most = Math.min(a.length, b.length) - start;
  while (end < most && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return Math.max(a.length, b.length) - start - end <= 1;
}

/** Tries for a name with a beginning nobody has, and for one that looks different. */
const TRIES = { newBeginning: 40, newLooks: 100 } as const;

/** Gives a name nobody in `taken` has, as unlike them as can be, and adds it. */
export function pickName(rng: Rng, custom: NamingCustom, sex: Sex, taken: Set<string>): string {
  for (let attempt = 0; ; attempt++) {
    const beginning = rng.pick(custom.onsets) + rng.pick(custom.vowels);
    let name = beginning + rng.pick(custom.links);
    // Longer as the names run out, so there is always another.
    for (let more = Math.floor(attempt / 200) + Number(rng.bool(0.2)); more > 0; more--) {
      name += rng.pick(custom.vowels) + rng.pick(custom.links);
    }
    name += rng.pick(custom.ends[sex]);
    const others = [...taken];
    if (
      !isFitName(name) ||
      taken.has(name) ||
      (attempt < TRIES.newBeginning && others.some((x) => x.startsWith(beginning))) ||
      (attempt < TRIES.newLooks && others.some((x) => lookAlike(name, x)))
    ) {
      continue;
    }
    taken.add(name);
    return name;
  }
}
