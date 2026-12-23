/** What the player reads when the sim refuses a command (M4-02). Pure, tested. */

import type { CommandRejectionReason } from '../shared/events';
import { formatFaith } from './faithFormat';

const TEXT: Readonly<Record<Exclude<CommandRejectionReason, 'faith'>, string>> = {
  invalid: 'That is not a place on this world.',
  notReady: 'The world is still taking shape.',
  fog: 'Too far into the fog. Build where you can see.',
  ocean: 'An effigy cannot stand in the sea.',
  lake: 'An effigy cannot stand in a lake.',
  river: 'An effigy cannot stand in a river.',
  steep: 'Too steep for an effigy. Find flatter ground.',
  occupied: 'Too close to another effigy.',
};

/** `cost`: what the refused effigy costs (M4-03). */
export function rejectionText(reason: CommandRejectionReason, cost: number): string {
  if (reason === 'faith') return `Not enough faith. An effigy costs ${formatFaith(cost)}.`;
  return TEXT[reason];
}
