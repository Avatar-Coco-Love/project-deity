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

/** The same for a held place where no power can do anything (M5-55). */
export function placeRejectionText(reason: CommandRejectionReason): string {
  if (reason === 'fog') return 'Too far into the fog. Your powers reach what you can see.';
  return shapeRejectionText('raiseLand', reason, 0);
}
