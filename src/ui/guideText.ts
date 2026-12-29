/**
 * What the guidance of the first minutes says (M5-45): one line at a time, about somebody by name.
 * Pure, tested. A line has to be read at a glance on a phone held upright: {@link MAX_LINE}.
 */

import { Plea } from '../sim/daily';
import type { Person } from '../sim/people';
import type { SaveNotice } from './saveText';
import { ASKS_FOR, pronounsOf } from './storyText';

/** Letters of the longest line, with a name of ten: three rows of the card at 360 px. */
export const MAX_LINE = 120;

type Someone = Pick<Person, 'name' | 'sex'>;

export const lookLine = (who: Someone, isInHut: boolean): string => {
  const { them, they } = pronounsOf(who);
  return isInHut
    ? `${who.name} alone believes in you. Now ${they} is in the hut: tap ${them} when ${they} comes out.`
    : `${who.name} is calling you, and nobody else does yet. Tap ${them} to look closer.`;
};

const LACKS: Readonly<Record<Plea, string>> = {
  [Plea.Water]: 'It has long been dry, and the village runs out of water.',
  [Plea.Way]: 'Steep ground cuts the village off from it.',
  [Plea.Lost]: 'Out in the wild they do not find home.',
  [Plea.Wood]: 'The last of it is burnt, and the hearth is cold.',
};
/** `lost`: who is missing, if that is what they pray about. */
export const prayerLine = (who: Someone, need: Plea, lost: Someone | null = null): string =>
  need === Plea.Lost && lost
    ? `${who.name} prays for ${lost.name}, who went out and does not find the way home.`
    : `${who.name} prays for ${ASKS_FOR[need]}. ${LACKS[need]}`;

/** How to help, by the need. */
const HELPS: Readonly<Record<Plea, (cost: number) => string>> = {
  [Plea.Water]: (cost) => `Open the hand, take Rain (${cost} faith) and tap the village.`,
  [Plea.Way]: (cost) =>
    `Take Lower or Raise (${cost} faith each time) and even out the steep ground.`,
  [Plea.Lost]: () => 'Hold whoever is lost until they rise, and carry them home.',
  [Plea.Wood]: () => 'Hold a tree until it rises, and carry it to the store.',
};
export const helpLine = (
  who: Someone,
  need: Plea,
  cost: number,
  { isAsked, isAffordable }: { readonly isAsked: boolean; readonly isAffordable: boolean },
): string => {
  if (!isAffordable) {
    return `Help costs ${cost} faith, and you have less. ${who.name} gives you some with every hour of prayer.`;
  }
  const first = isAsked ? `You can help ${who.name}.` : `${who.name} still needs help.`;
  return `${first} ${HELPS[need](cost)}`;
};

/** How to bring home whoever is lost: with nothing but the hand (M5-58). */
export const fetchLine = (lost: Someone): string => {
  const { they, them } = pronounsOf(lost);
  return `Find ${lost.name}. Hold ${them} with a finger until ${they} rises, then carry ${them} home.`;
};
/** While the hand holds them. */
export const carryLine = (lost: Someone): string =>
  `Carry ${lost.name} to the huts without lifting your finger, and let go there.`;

/** While the hand holds a tree, and they lack wood (M5-59). */
export const treeLine = (): string =>
  'Carry the tree to the store by the huts without lifting your finger, and let go there.';

/** What came of it. `byGod` null: the need is gone, and nobody knows how. */
export function outcomeLine(
  who: Someone,
  need: Plea,
  byGod: boolean | null,
  lost: Someone | null = null,
): string {
  const { them } = pronounsOf(who);
  if (byGod === null)
    return `The village is no longer in need. ${who.name} will pray to you again.`;
  if (need === Plea.Lost) {
    const name = lost?.name ?? 'Whoever was lost';
    return byGod
      ? `You carried ${name} home, as ${who.name} prayed. Now the village makes up its mind about it.`
      : `${name} found home alone, it was not your doing. What ${who.name} makes of it is up to ${them}.`;
  }
  if (need === Plea.Wood) {
    return byGod
      ? `You brought the wood that ${who.name} prayed for. Now the village makes up its mind about it.`
      : `They found wood again, it was not your doing. What ${who.name} makes of it is up to ${them}.`;
  }
  if (need === Plea.Way) {
    return byGod
      ? `You opened the way that ${who.name} prayed for. Now the village makes up its mind about it.`
      : `The way is open, and it was not your doing. What ${who.name} makes of it is up to ${them}.`;
  }
  return byGod
    ? `You sent the rain that ${who.name} prayed for. Now the village makes up its mind about it.`
    : `Rain came by itself, it was not your doing. What ${who.name} makes of it is up to ${them}.`;
}

/** `from`: who told it; null: nobody has told a story yet. */
export const wordLine = (told: { readonly to: Someone; readonly from: string } | null): string =>
  told
    ? `Word of you spreads. Tap ${told.to.name}, who heard a story about you from ${told.from}.`
    : 'Soon they will talk about you. Watch for the signs over people who tell a story.';

/** Whoever has it from nobody but saw it; `isDeed`: the god did it. */
export const sawLine = (who: Someone, isDeed: boolean): string => {
  const { them, they } = pronounsOf(who);
  return isDeed
    ? `${who.name} saw what you did. Tap ${them} to read what ${they} makes of it.`
    : `${who.name} has a story of what ${they} saw. Tap ${them} to read what ${they} makes of it.`;
};

export const timeLine = (who: Someone): string =>
  `${who.name} prays again in the morning. Tap the clock to let time run faster, or to stop it.`;

/** Why the camera rises no higher (M5-39). */
export const LIMIT_TEXT = {
  whisper:
    'You are only a whisper here, and rise no higher yet. The deeper they believe, the more you see.',
  village: 'You rise no higher than this for now.',
} as const;

/** What the players reads when the button back to the believer leads elsewhere. */
export const elsewhereNotice = (who: Someone, isAlive: boolean): SaveNotice => ({
  text: isAlive
    ? `${who.name} is out of your sight. This is where ${pronounsOf(who).they} belongs.`
    : `${who.name}, who believed in you first, is dead. This is where it began.`,
  reload: false,
});

/** They are where it leads, but nobody can see them. */
export const inHutNotice = (who: Someone): SaveNotice => ({
  text: `${who.name} is in this hut now. Wait until ${pronounsOf(who).they} comes out.`,
  reload: false,
});

/** The moment the first village is won. */
export interface WonText {
  readonly title: string;
  readonly text: string;
}

const TURNED = {
  love: 'They turn to you with love',
  fear: 'They bow to you in fear',
  awe: 'They look up to you in awe',
} as const;

/** `most`: what they feel most for the god; `isAlive`: the first believer sees it. */
export function wonText(
  who: Someone,
  isAlive: boolean,
  people: number,
  most: keyof typeof TURNED,
): WonText {
  const first = isAlive
    ? `${who.name} was the only one who believed in you.`
    : `${who.name} was the first who believed in you, and did not live to see this.`;
  return {
    title: 'The village is yours',
    text: `${first} Now a whole village is with you, ${people} people. ${TURNED[most]}, and from now on they pray together every morning.`,
  };
}
