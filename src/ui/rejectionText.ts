/** What the player reads when the sim refuses a command (M4-02). Pure, tested. */

import type { CommandRejectionReason } from '../shared/events';

export const REJECTION_TEXT: Readonly<Record<CommandRejectionReason, string>> = {
  invalid: 'That is not a place on this world.',
  notReady: 'The world is still taking shape.',
  fog: 'Too far into the fog. Build where you can see.',
  ocean: 'An effigy cannot stand in the sea.',
  lake: 'An effigy cannot stand in a lake.',
  river: 'An effigy cannot stand in a river.',
  steep: 'Too steep for an effigy. Find flatter ground.',
  occupied: 'Too close to another effigy.',
};
