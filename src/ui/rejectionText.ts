/** What the player reads when the sim refuses a command (M4-02). Pure, tested. */

import type { ShapeLandKind, SkyMiracleKind } from '../shared/commands';
import type { CommandRejectionReason } from '../shared/events';
import { LIGHTNING, RAIN } from '../sim/miracles';
import { formatFaith } from './faithFormat';

const TEXT: Readonly<Record<Exclude<CommandRejectionReason, 'faith'>, string>> = {
  invalid: 'That is not a place on this world.',
  notReady: 'The world is still taking shape.',
  fog: 'Too far into the fog. Build where you can see.',
  ocean: 'An effigy cannot stand in the sea.',
  lake: 'An effigy cannot stand in a lake.',
  river: 'An effigy cannot stand in a river.',
  steep: 'Too steep for an effigy. Find flatter ground.',
  occupied: 'Too close to another effigy or to where people live.',
  noEffigy: 'Raise an effigy first.',
  rank: 'Too few believe in you yet to build another effigy.',
  limit: 'The land here can change no further.',
  full: 'The world can bear no more changes to its land.',
  gone: 'There is nobody there.',
  far: 'That is too far from home.',
  cutOff: 'Nobody finds the way home from there.',
};

/** Where shaping land (M4-04) needs other words. */
const SHAPE_TEXT: Partial<typeof TEXT> = {
  fog: 'Shape only land you can see.',
  ocean: 'The sea does not obey. Start on land.',
  lake: 'The lake does not obey. Start on land.',
  river: 'The river does not obey. Start on land.',
  occupied: 'Too close to an effigy or to where people live.',
};

/** `cost`: what the refused effigy costs (M4-03). */
export function rejectionText(reason: CommandRejectionReason, cost: number): string {
  if (reason === 'faith') return `Not enough faith. An effigy costs ${formatFaith(cost)}.`;
  return TEXT[reason];
}

/** The same for a dab of raised or lowered land (M4-04). */
export function shapeRejectionText(
  kind: ShapeLandKind,
  reason: CommandRejectionReason,
  cost: number,
): string {
  if (reason === 'faith') return `Not enough faith. Shaping land costs ${formatFaith(cost)}.`;
  if (reason === 'limit') {
    return `The land here can go no ${kind === 'raiseLand' ? 'higher' : 'lower'}.`;
  }
  return SHAPE_TEXT[reason] ?? TEXT[reason];
}

/** The same for rain and lightning (M5-37). */
export function skyRejectionText(kind: SkyMiracleKind, reason: CommandRejectionReason): string {
  const isRain = kind === 'rain';
  if (reason === 'faith') {
    const [name, cost] = isRain ? ['Rain', RAIN.cost] : ['Lightning', LIGHTNING.cost];
    return `Not enough faith. ${name} costs ${formatFaith(cost)}.`;
  }
  if (reason === 'limit') return 'It is already raining here.';
  if (reason === 'full') return 'It is raining in too many places at once.';
  return reason === 'fog' ? placeRejectionText('fog') : TEXT[reason];
}

/** Where the hand cannot set down whom it holds (M5-58). */
const SET_DOWN_TEXT: Partial<typeof TEXT> = {
  fog: 'Too far into the fog.',
  ocean: 'Nobody can stand in the sea.',
  lake: 'Nobody can stand in a lake.',
  river: 'Nobody can stand in a river.',
  steep: 'Too steep to stand there.',
  occupied: 'There is no room to stand.',
};
/** `isBack`: they were let go there, and are back where they were. */
export const setDownRejectionText = (
  { name }: { readonly name: string },
  reason: CommandRejectionReason,
  isBack: boolean,
): string => {
  const why = (reason !== 'faith' && SET_DOWN_TEXT[reason]) || placeRejectionText(reason);
  return isBack ? `${why} ${name} is back where you took hold.` : why;
};

/** Why somebody cannot be lifted (M5-58); null: nothing the player has to be told. */
export const liftRejectionText = (
  { name }: { readonly name: string },
  reason: CommandRejectionReason,
): string | null =>
  reason === 'gone'
    ? `${name} is in the hut now.`
    : reason === 'fog'
      ? `${name} is out of your reach.`
      : reason === 'occupied'
        ? null
        : placeRejectionText(reason);

/** Where the hand cannot lay down a tree (M5-59). */
const LAY_DOWN_TEXT: Partial<typeof TEXT> = {
  fog: 'Too far into the fog.',
  ocean: 'It would float out to sea.',
  lake: 'It would sink in the lake.',
  river: 'It would block the river.',
  steep: 'It would roll down from there.',
  occupied: 'There is no room for a tree.',
  full: 'Their store is full of firewood.',
};
export const setDownTreeRejectionText = (
  reason: CommandRejectionReason,
  isBack: boolean,
): string => {
  const why = (reason !== 'faith' && LAY_DOWN_TEXT[reason]) || placeRejectionText(reason);
  return isBack ? `${why} The tree is back where you took it.` : why;
};
/** Why a tree cannot be lifted (M5-59). */
export const liftTreeRejectionText = (reason: CommandRejectionReason): string | null =>
  reason === 'occupied'
    ? null
    : reason === 'gone'
      ? 'There is no tree any more.'
      : reason === 'fog'
        ? 'That tree is out of your reach.'
        : placeRejectionText(reason);

/** The same for a held place where no power can do anything (M5-55). */
export function placeRejectionText(reason: CommandRejectionReason): string {
  if (reason === 'fog') return 'Too far into the fog. Your powers reach what you can see.';
  return shapeRejectionText('raiseLand', reason, 0);
}
