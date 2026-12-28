/** The switch of developer mode on the menu's page (M5-56). Thin DOM. */

import type { DeveloperMode } from './developerMode';
import { createMenuChoice } from './menuChoice';

export function createDeveloperControl(options: {
  readonly developer: DeveloperMode;
  /** Where the switch goes. */
  readonly menu: HTMLElement;
}): void {
  const { developer, menu } = options;
  createMenuChoice<'off' | 'on'>({
    id: 'developer',
    label: 'Developer mode',
    note: 'Tools for making the game: performance figures, raw values, coordinates, more map overlays and faster time.',
    values: [
      { value: 'off', text: 'Off' },
      { value: 'on', text: 'On' },
    ],
    value: developer.on ? 'on' : 'off',
    onPick: (value) => developer.choose(value === 'on'),
    menu,
  });
}
