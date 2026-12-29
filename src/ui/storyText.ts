/**
 * What happened and what people make of it, in words (M5-35). Sentences are put together when they
 * are shown and never stored. The tables are complete by type: a new `EventKind`, `Reading`,
 * `ReadingReason` or `Author` does not compile until it has its words here. A story whose place is
 * under the fog is told by {@link HIDDEN_STORY} alone. See docs/ARCHITECTURE.md, "Beliefs".
 */

import { Author, type ChronicleEvent, EventKind, Reading } from '../shared/chronicle';
import type { EntityId } from '../shared/types';
import { eventInfo } from '../sim/chronicle';
import { Plea } from '../sim/daily';
import { type FogView, isRevealedIn } from '../sim/fog';
import {
  type People,
  type Person,
  ReadingReason,
  SKILL_NAMES,
  Sex,
  TRAITS,
  type TraitInfo,
} from '../sim/people';

interface StoryWords {
  /**
   * The event as told, by `Belief.grown`: as it was, then larger each time. `{0}` to `{2}` stand
   * for `who`, `{n}` for `amount`. Only the size may grow, never whom it happened to or where.
   */
  readonly told: readonly [string, string, string, string];
  /** The same where `who[0]` is missing: it happened somewhere near (M5-37), or to nobody (M5-59). */
  readonly elsewhere?: readonly [string, string, string, string];
  /** Whose absence among `who` calls for `elsewhere`, if not the first. */
  readonly mayLack?: number;
  /** What truly happened, if that takes other words than `told[0]`. */
  readonly truly?: string;
  /** The first of `numbers` in words. */
  readonly amount?: (n: number) => string;
  /** What they think the god had to do with it, where {@link THINKS} would sound odd. */
  readonly thinks?: Partial<Record<Reading, string>>;
  /** There is nobody to name as the one who did it. */
  readonly nobody?: true;
}

/** What people pray for when they lack something (M5-38); one entry for each of `PRAYED_FOR`. */
export const ASKS_FOR: Readonly<Record<Plea, string>> = {
  [Plea.Water]: 'rain',
  [Plea.Way]: 'a way to the water',
  [Plea.Lost]: 'the return of someone who is lost',
  [Plea.Wood]: 'firewood',
};

/** What the ground moved, summed over the dabs: six make a hill, twenty a landmark. */
const landSize = (metres: number): string =>
  metres < 40 ? 'a little' : metres < 160 ? 'enough for a hill' : 'enough for a landmark';

/** By {@link EventKind}. */
export const STORIES = {
  [EventKind.Married]: {
    told: [
      '{0} and {1} married.',
      '{0} and {1} married, and the feast went on all night.',
      '{0} and {1} married, and the feast went on for days.',
      '{0} and {1} married, and there was never a greater feast.',
    ],
  },
  [EventKind.TakenIn]: {
    told: [
      '{1} took in {0}.',
      '{1} took in {0}, who was cold and hungry.',
      '{1} took in {0}, who was more dead than alive.',
      '{1} took in {0}, whom everyone had given up for dead.',
    ],
  },
  [EventKind.SavedLife]: {
    told: [
      '{0} saved the life of {1}.',
      '{0} saved {1} at the last moment.',
      '{0} saved {1} when all hope was gone.',
      '{0} brought {1} back from the dead.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks you sent help.',
      [Reading.Wonder]: 'Thinks only your might can do that.',
    },
  },
  [EventKind.Slew]: {
    told: [
      '{0} killed {1}.',
      '{0} killed {1} in cold blood.',
      '{0} killed {1} and was proud of it.',
      '{0} killed {1}, and it was the worst deed in living memory.',
    ],
  },
  [EventKind.Jilted]: {
    told: [
      '{0} broke the promise to marry {1}.',
      '{0} left {1} on the eve of the wedding.',
      '{0} left {1} in the middle of the wedding.',
      '{0} left {1} at the wedding, and nobody has ever been so shamed.',
    ],
  },
  [EventKind.StoleHerd]: {
    told: [
      '{0} stole {n} from {1}.',
      '{0} stole a whole herd from {1}.',
      '{0} stole every animal that {1} had.',
      '{0} stole more animals from {1} than anyone can count.',
    ],
    amount: (n) => (n === 1 ? '1 animal' : `${n} animals`),
  },
  [EventKind.BurnedStore]: {
    told: [
      '{0} burned the winter store of {1}.',
      '{0} burned all the food that {1} had.',
      '{0} burned the store of {1}, and the fire lit up the whole land.',
      '{0} burned the store of {1}, and the flames reached the sky.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks you struck those who had earned it.',
      [Reading.Wrath]: 'Thinks it was your punishment.',
      [Reading.Neglect]: 'Thinks you could have stopped it and did not.',
    },
  },
  [EventKind.Befriended]: {
    told: [
      '{0} and {1} became friends.',
      '{0} and {1} became close friends.',
      '{0} and {1} swore to be friends for life.',
      '{0} and {1} became the best friends there ever were.',
    ],
  },
  [EventKind.Quarrelled]: {
    told: [
      '{0} and {1} had a quarrel.',
      '{0} and {1} had a loud quarrel.',
      '{0} and {1} nearly came to blows.',
      '{0} and {1} had a quarrel that shook the huts.',
    ],
  },
  [EventKind.Taught]: {
    told: [
      '{0} taught {1} about {n}.',
      '{0} taught {1} the secrets of {n}.',
      '{0} made {1} a master of {n}.',
      '{0} taught {1} more about {n} than anyone has ever known.',
    ],
    amount: (n) => SKILL_NAMES[n] ?? 'the world',
  },
  [EventKind.EffigyRaised]: {
    told: [
      'An effigy was raised.',
      'A great effigy rose up all at once.',
      'An effigy as tall as a hill rose up.',
      'An effigy rose up until its head was in the clouds.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks it means that you watch over them.',
      [Reading.Wrath]: 'Thinks it is a warning from you.',
      [Reading.Wonder]: 'Thinks it shows your might.',
      [Reading.Chance]: 'Thinks it means nothing.',
    },
  },
  [EventKind.LandRaised]: {
    told: [
      'The land rose.',
      'A great hill rose out of the land.',
      'A mountain rose before their eyes.',
      'A mountain rose until it touched the sky.',
    ],
    truly: 'The land rose, {n}.',
    amount: landSize,
  },
  [EventKind.LandLowered]: {
    told: [
      'The land sank.',
      'The land sank into a deep pit.',
      'The ground opened and swallowed a hill.',
      'The ground opened down to the heart of the world.',
    ],
    truly: 'The land sank, {n}.',
    amount: (n) => landSize(n).replace('hill', 'pit'),
  },
  [EventKind.PeopleSettled]: {
    told: [
      '{n} settled here.',
      'A great many people settled here.',
      'More people settled here than the land could feed.',
      'A whole nation settled here.',
    ],
    amount: (n) => (n === 1 ? '1 person' : `${n} people`),
  },
  [EventKind.Storm]: {
    told: [
      'A storm came over the village.',
      'A storm shook every hut in the village.',
      'A storm came that nearly blew the village away.',
      'A storm came that tore the sky apart.',
    ],
    truly: 'A storm came over the village, {n}.',
    amount: (n) => (n < 35 ? 'not a strong one' : n < 70 ? 'a strong one' : 'a fierce one'),
    thinks: {
      [Reading.Wrath]: 'Thinks it was your anger.',
      [Reading.Wonder]: 'Thinks you were showing your might.',
      [Reading.Chance]: 'Thinks it was only the weather.',
    },
  },
  [EventKind.Rain]: {
    told: [
      'Rain came to the village.',
      'Rain came and filled every jar in the village.',
      'Rain came when the last jar was empty.',
      'Rain came at the last hour and saved them all.',
    ],
    elsewhere: [
      'Rain fell not far from here.',
      'Rain poured down not far from here.',
      'So much rain fell near here that the ground became a lake.',
      'So much rain fell near here as if the sky had broken.',
    ],
    truly: 'Rain came to the village{n}.',
    amount: (n) =>
      n < 25 ? '' : n < 75 ? ', where it had been dry' : ', where it had been very dry',
    thinks: {
      [Reading.Mercy]: 'Thinks you sent it to help them.',
      [Reading.Wonder]: 'Thinks you were showing your might.',
      [Reading.Chance]: 'Thinks it was only the weather.',
    },
  },
  [EventKind.DrySpell]: {
    told: [
      'The rain stayed away.',
      'The rain stayed away and the jars ran low.',
      'The rain stayed away until the ground cracked.',
      'The rain stayed away until the rivers were dust.',
    ],
    truly: 'A dry spell began.',
    thinks: {
      [Reading.Wrath]: 'Thinks you kept the rain back in anger.',
      [Reading.Neglect]: 'Thinks you could have sent rain and did not.',
      [Reading.Chance]: 'Thinks it was only the weather.',
    },
  },
  [EventKind.WayCut]: {
    told: [
      'The path to the water slid away.',
      'The path to the water slid away, and every jar took half a day.',
      'The hill fell on the path to the water.',
      'The earth opened between the village and the water.',
    ],
    truly: 'The slope on the way to the water is too steep to carry anything over.',
    thinks: {
      [Reading.Wrath]: 'Thinks you broke the hill in anger.',
      [Reading.Neglect]: 'Thinks you could have mended the path and did not.',
      [Reading.Chance]: 'Thinks slopes slide, and that is all.',
    },
  },
  [EventKind.WayOpened]: {
    told: [
      'The way to the water was open again.',
      'The hill made way, and the path to the water was open again.',
      'The hill bowed down before them, all the way to the water.',
      'The hill stood up and walked away from the path to the water.',
    ],
    truly: 'The way to the water can be gone again.',
    thinks: {
      [Reading.Mercy]: 'Thinks you made them a path.',
      [Reading.Wonder]: 'Thinks the hills obey you.',
      [Reading.Chance]: 'Thinks the slope settled by itself.',
    },
  },
  [EventKind.Lightning]: {
    told: [
      'Lightning struck the village{n}.',
      'Lightning struck and shook every hut in the village.',
      'Lightning struck and nearly set the whole village on fire.',
      'Lightning struck until the night was as bright as day.',
    ],
    elsewhere: [
      'Lightning struck not far from here{n}.',
      'Lightning split the ground not far from here.',
      'Lightning tore a hole into the land not far from here.',
      'Lightning struck near here until the ground burned.',
    ],
    amount: (n) => (n < 2 ? '' : n === 2 ? ' twice' : ` ${n} times`),
    thinks: {
      [Reading.Wrath]: 'Thinks it was your anger.',
      [Reading.Wonder]: 'Thinks you were showing your might.',
      [Reading.Mercy]: 'Thinks you struck those who had earned it.',
      [Reading.Chance]: 'Thinks it was only the weather.',
    },
  },
  [EventKind.DrySpellOver]: {
    told: [
      'The dry spell came to an end.',
      'The dry spell ended, and the jars were full again.',
      'The dry spell ended just before the last jar was empty.',
      'The dry spell ended when all hope was gone.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks you gave the rain back to them.',
      [Reading.Wonder]: 'Thinks the rain obeys you.',
      [Reading.Chance]: 'Thinks it was only the weather.',
    },
  },
  [EventKind.Prayed]: {
    told: [
      '{0} prayed for {n}.',
      '{0} prayed for {n} all morning.',
      '{0} prayed for {n} until the voice failed.',
      '{0} prayed for {n} for days without food or sleep.',
    ],
    amount: (need) => ASKS_FOR[need as Plea] ?? 'help',
    nobody: true,
  },
  [EventKind.PrayerUnanswered]: {
    told: [
      '{0} prayed for {n}, and nothing came.',
      '{0} prayed for {n} all morning, and nothing came.',
      '{0} prayed for {n} until the voice failed, and nothing came.',
      '{0} prayed for {n} for days without food or sleep, and nothing came.',
    ],
    amount: (need) => ASKS_FOR[need as Plea] ?? 'help',
    nobody: true,
    thinks: {
      [Reading.Neglect]: 'Thinks you heard and did not answer.',
      [Reading.Wrath]: 'Thinks you refused in anger.',
      [Reading.Chance]: 'Thinks nobody was listening.',
    },
  },
  [EventKind.Carried]: {
    told: [
      '{0} rose into the air and came down again somewhere else.',
      '{0} rose above the trees and came down again somewhere else.',
      '{0} flew over the hills like a bird.',
      '{0} rose up to the clouds and was gone for half a day.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks you carry those you love.',
      [Reading.Wrath]: 'Thinks nobody is safe from your hand.',
      [Reading.Wonder]: 'Thinks nothing is too heavy for you.',
      [Reading.Chance]: 'Thinks it was a gust of wind.',
    },
  },
  [EventKind.WentMissing]: {
    told: [
      '{1} went out and did not come home.',
      '{1} went out and did not come home, and all called until dark.',
      '{1} went out and did not come home, and wolves were heard.',
      '{1} went out, and the wild closed behind them.',
    ],
  },
  [EventKind.BroughtHome]: {
    told: [
      '{1} was lost, and came home through the air.',
      '{1} was lost, and came down from the sky between the huts.',
      '{1} was lost for days, and came flying home over the hills.',
      '{1} was lost beyond the end of the world, and the sky gave them back.',
    ],
    truly: '{1} was lost in the wild and was set down at home.',
    thinks: {
      [Reading.Mercy]: 'Thinks you look for those who are lost.',
      [Reading.Wrath]: 'Thinks you had taken them away first.',
      [Reading.Wonder]: 'Thinks nobody is out of your reach.',
      [Reading.Chance]: 'Thinks they would have come home anyway.',
    },
  },
  [EventKind.FoundHome]: {
    told: [
      '{1} was lost, and found the way home.',
      '{1} was lost, and found the way home in the dark.',
      '{1} was lost for days, and still found the way home.',
      '{1} was lost beyond the hills, and came home when nobody hoped any more.',
    ],
    thinks: {
      [Reading.Mercy]: 'Thinks you showed them the way.',
      [Reading.Wonder]: 'Thinks you were walking beside them.',
      [Reading.Chance]: 'Thinks they simply found the path again.',
    },
  },
  [EventKind.WoodGone]: {
    told: [
      'The last firewood was burnt, and the hearth went cold.',
      'The last firewood was burnt, and everyone froze by a cold hearth.',
      'The hearth was cold for days, and they burnt the benches.',
      'The hearth was cold so long that nobody knew what fire was.',
    ],
  },
  [EventKind.WoodGiven]: {
    told: [
      'The tree {1} loved came down at the store, {n} of firewood.',
      'The great tree {1} loved came down from the sky, right beside the store.',
      'The oldest tree of all, which {1} loved, came flying over the huts to the store.',
      'The whole forest {1} loved got up and lay down beside the store.',
    ],
    mayLack: 1,
    elsewhere: [
      'A tree came down at the store, {n} of firewood.',
      'A whole tree came down from the sky, right beside the store.',
      'A tree as high as a hill came flying over the huts to the store.',
      'Half the forest got up and lay down beside the store.',
    ],
    amount: (n) => `${n} kg`,
    thinks: {
      [Reading.Mercy]: 'Thinks you did not want them to be cold.',
      [Reading.Wrath]: 'Thinks a god who throws trees may throw them at us.',
      [Reading.Wonder]: 'Thinks you pull up trees like grass.',
      [Reading.Chance]: 'Thinks the wind had torn it out.',
    },
  },
  [EventKind.WoodFound]: {
    told: [
      'They found firewood, and the hearth was lit again.',
      'They found firewood under the snow, and the hearth was lit again.',
      'They went far beyond the hills for firewood, and lit the hearth again.',
      'They had given up, and then found wood for a hundred fires.',
    ],
  },
  [EventKind.TreePulled]: {
    told: [
      'The tree {0} loved was pulled out of the ground and laid down elsewhere.',
      'The great tree {0} loved flew through the air with all its roots.',
      'The oldest tree of all, which {0} loved, was torn out and thrown over the hills.',
      'The whole forest {0} loved was torn out of the ground.',
    ],
    elsewhere: [
      'A tree was pulled out of the ground and laid down elsewhere.',
      'A great tree flew through the air with all its roots.',
      'A tree flew over the hills, and birds still sat in it.',
      'The whole forest rose up and settled somewhere else.',
    ],
    thinks: {
      [Reading.Wrath]: 'Thinks you tore it out in anger.',
      [Reading.Wonder]: 'Thinks you pull up trees like grass.',
      [Reading.Chance]: 'Thinks a storm did it.',
    },
  },
} as const satisfies Readonly<Record<EventKind, StoryWords>>;

const storyOf = (kind: EventKind): StoryWords => STORIES[kind];

/** What they think, by {@link Reading}. */
export const THINKS: Readonly<Record<Reading, string>> = {
  [Reading.Mercy]: 'Thinks you did it to help them.',
  [Reading.Wrath]: 'Thinks you did it in anger.',
  [Reading.Wonder]: 'Thinks you did it to show your might.',
  [Reading.Neglect]: 'Thinks you could have helped and did not.',
  [Reading.Chance]: 'Thinks you had nothing to do with it.',
  [Reading.Ease]: 'Thinks you do the work, so nobody else has to.',
};

/** For the shares of a village: `62% see your might`. */
export const SEES: Readonly<Record<Reading, string>> = {
  [Reading.Mercy]: 'see your kindness',
  [Reading.Wrath]: 'see your anger',
  [Reading.Wonder]: 'see your might',
  [Reading.Neglect]: 'see that you did not help',
  [Reading.Chance]: 'see only chance',
  [Reading.Ease]: 'leave the work to you',
};

/** The truth about who did it, by {@link Author}. */
export const AUTHORS: Readonly<Record<Author, string>> = {
  [Author.Nature]: 'It was nature, not you.',
  [Author.God]: 'It was your doing.',
  [Author.People]: 'It was the doing of people, not yours.',
  [Author.Mixed]: 'Part of it was your doing, part was not.',
};

/** Who did it, where somebody did. */
export const authorText = ({ kind, by }: Pick<ChronicleEvent, 'kind' | 'by'>): string | null =>
  storyOf(kind).nobody ? null : AUTHORS[by];

/** All that is told of an event under the fog, in place of its words, who was in it and when. */
export const HIDDEN_STORY = 'Something happened out of your sight.';
export const HIDDEN_TRUTH = 'Its place lies under the fog. You cannot see what truly happened.';

/** Whether the place of an event is under the fog. One without a place, far away or long ago, is not. */
export function isEventHidden({ at }: Pick<ChronicleEvent, 'at'>, fog: FogView | null): boolean {
  return at !== null && !isRevealedIn(fog, at[0], at[1], at[2]);
}

/** Living or dead; undefined: nobody remembers them. */
export const findKin = ({ persons, dead }: Pick<People, 'persons' | 'dead'>, id: EntityId) =>
  persons.find((p) => p.id === id) ?? dead.find((p) => p.id === id);

/** The event of a story, as told or as it was, with the names in it. */
type StoryEvent = Pick<ChronicleEvent, 'kind' | 'who' | 'numbers'>;

/** A piece of a sentence; `person`: it is the name of somebody who is in the records. */
export interface TextPart {
  readonly text: string;
  readonly person?: EntityId;
}

function fillParts(
  words: string,
  { kind, who, numbers }: StoryEvent,
  people: People,
): readonly TextPart[] {
  const nameOf = (i: number): TextPart => {
    const id = who[i];
    const is = eventInfo(kind).who[i]?.is;
    if (id === null || id === undefined) return { text: 'someone' };
    if (is === 'house') {
      const house = people.houses.find((h) => h.id === id);
      return { text: house ? `the house of ${house.name}` : 'a house' };
    }
    const kin = is === 'person' ? findKin(people, id) : undefined;
    return kin ? { text: kin.name, person: id } : { text: 'someone' };
  };
  const amount = storyOf(kind).amount?.(numbers[0] ?? 0) ?? '';
  const [first, ...rest] = words
    .split(/(\{(?:\d|n)\})/)
    .filter((piece) => piece !== '')
    .map((piece): TextPart => {
      const key = /^\{(\d|n)\}$/.exec(piece)?.[1];
      if (key === undefined) return { text: piece };
      return key === 'n' ? { text: amount } : nameOf(Number(key));
    });
  if (!first) return [];
  return [{ ...first, text: first.text.charAt(0).toUpperCase() + first.text.slice(1) }, ...rest];
}

const joined = (parts: readonly TextPart[]): string => parts.map((p) => p.text).join('');

const wordsFor = ({ kind, who }: StoryEvent): StoryWords['told'] => {
  const { told, elsewhere, mayLack = 0 } = storyOf(kind);
  return who[mayLack] === null && elsewhere ? elsewhere : told;
};

/** The event as told in a story that has grown `grown` times, 0-3. */
export function toldText(event: StoryEvent, grown: number, people: People): string {
  const told = wordsFor(event);
  return joined(fillParts(told[grown] ?? told[3], event, people));
}

/** What truly happened. */
export const factText = (event: StoryEvent, people: People): string =>
  joined(factParts(event, people));

/** The same with whom it names, for links to them (M5-09). */
export function factParts(event: StoryEvent, people: People): readonly TextPart[] {
  const told = wordsFor(event);
  const { truly, elsewhere } = storyOf(event.kind);
  // `truly` speaks of the village.
  if (truly === undefined || told === elsewhere) {
    const house = event.kind === EventKind.Lightning ? event.who[1] : null;
    const hut = house ? ' It hit a hut of {1}.' : '';
    return fillParts(told[0] + hut, event, people);
  }
  return fillParts(truly, event, people);
}

/** What they think of an event of this kind; null: of one the player may not know. */
export const thinksText = (kind: EventKind | null, reading: Reading): string =>
  (kind !== null && storyOf(kind).thinks?.[reading]) || THINKS[reading];

interface Pronouns {
  readonly they: string;
  readonly them: string;
  readonly their: string;
}
/** The record of a person carries it. */
const PRONOUNS: Readonly<Record<Sex, Pronouns>> = {
  [Sex.Female]: { they: 'she', them: 'her', their: 'her' },
  [Sex.Male]: { they: 'he', them: 'him', their: 'his' },
};
export const pronounsOf = ({ sex }: { readonly sex: Sex }): Pronouns => PRONOUNS[sex];

/** Their trait that leans most to a reading, if they have one. */
function traitFor(traits: Person['traits'], reading: Reading): string | null {
  let most = 0;
  let name: string | null = null;
  for (const t of traits) {
    const info: TraitInfo = TRAITS[t];
    for (const e of info.effects) {
      if (e.on !== 'reading' || e.reading !== reading || e.points <= most) continue;
      most = e.points;
      name = info.name;
    }
  }
  return name;
}

interface Reasoner extends Pronouns {
  /** The trait behind it. */
  readonly trait: string | null;
}

const ownReasons = ({ their }: Reasoner): string => `for reasons of ${their} own`;

/** Why they think so. `tells`: it gives away what the event did to somebody. */
const REASONS: Readonly<
  Record<ReadingReason, { readonly text: (p: Reasoner) => string; readonly tells?: true }>
> = {
  [ReadingReason.Common]: { text: () => 'as most would think' },
  [ReadingReason.Character]: {
    text: ({ they, their, trait }) =>
      trait ? `because ${they} is ${trait}` : `because it is ${their} nature`,
  },
  [ReadingReason.Helped]: { text: ({ them }) => `because it helped ${them}`, tells: true },
  [ReadingReason.Harmed]: { text: ({ them }) => `because it harmed ${them}`, tells: true },
  [ReadingReason.LovedOneHelped]: {
    text: ({ them }) => `because it helped someone dear to ${them}`,
    tells: true,
  },
  [ReadingReason.LovedOneHarmed]: {
    text: ({ them }) => `because it harmed someone dear to ${them}`,
    tells: true,
  },
  [ReadingReason.EnemyHelped]: {
    text: ({ they }) => `because it helped someone ${they} dislikes`,
    tells: true,
  },
  [ReadingReason.EnemyHarmed]: {
    text: ({ they }) => `because it harmed someone ${they} dislikes`,
    tells: true,
  },
  [ReadingReason.Love]: { text: ({ they }) => `because ${they} already loved you` },
  [ReadingReason.Fear]: { text: ({ they }) => `because ${they} already feared you` },
  [ReadingReason.Awe]: { text: ({ they }) => `because ${they} was already in awe of you` },
  [ReadingReason.Told]: { text: ({ they }) => `because ${they} was told so` },
  [ReadingReason.Eased]: {
    text: ({ they }) => `because it came when ${they} needed it`,
    tells: true,
  },
  [ReadingReason.Prayed]: {
    text: ({ they }) => `because ${they} had prayed for it`,
    tells: true,
  },
  [ReadingReason.Heard]: {
    text: () => 'because everyone knew who had prayed for it',
    tells: true,
  },
};

const sureWord = (certainty: number): string =>
  certainty < 40
    ? 'Not very sure'
    : certainty < 65
      ? 'Fairly sure'
      : certainty < 85
        ? 'Quite sure'
        : 'Certain';

/** `Quite sure, because she is devout.` `hidden`: the event is under the fog. */
export function sureText(
  { certainty, why, reading }: { certainty: number; why: ReadingReason; reading: Reading },
  person: Pick<Person, 'sex' | 'traits'>,
  hidden: boolean,
): string {
  const { text, tells } = REASONS[why];
  const reasoner = { ...pronounsOf(person), trait: traitFor(person.traits, reading) };
  return `${sureWord(certainty)}, ${hidden && tells ? ownReasons(reasoner) : text(reasoner)}.`;
}
