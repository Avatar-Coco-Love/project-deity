/**
 * Whether the player wants hints (M5-45), kept on this device; what is done of them is kept with each
 * world. A value that is missing, unknown or cannot be stored is the default: on. Pure; `main.ts` hands
 * in the browser.
 */

import { createMenuChoice } from './menuChoice';

/** Key in the local storage. */
export const HINTS_KEY = 'deity-hints';

export interface HintSetting {
  readonly isOn: boolean;
  /** The player's choice, kept for the next visits. */
  choose(isOn: boolean): void;
}

/** `storage`: the device's; it may be missing or refuse (private mode). */
export function createHintSetting(
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
): HintSetting {
  let isOn = true;
  try {
    isOn = storage().getItem(HINTS_KEY) !== 'off';
  } catch {
    // No storage: the default.
  }
  return {
    get isOn() {
      return isOn;
    },
    choose(next) {
      isOn = next;
      try {
        storage().setItem(HINTS_KEY, next ? 'on' : 'off');
      } catch {
        // Holds for this visit.
      }
    },
  };
}

/** The switch on the menu's page. */
export function createHintControl(setting: HintSetting, menu: HTMLElement): void {
  createMenuChoice({
    id: 'hints',
    label: 'Hints',
    note: 'One line at a time in the first minutes of a new world.',
    values: [
      { value: 'on', text: 'On' },
      { value: 'off', text: 'Off' },
    ],
    value: setting.isOn ? 'on' : 'off',
    onPick: (value) => setting.choose(value === 'on'),
    menu,
  });
}
