/** What the player reads about the saved world (M4-05). Pure, tested. */

import type { SaveSlotState } from '../storage/saveSlot';

export interface SaveNotice {
  readonly text: string;
  /** Loading the page again may help. */
  readonly reload: boolean;
  /** A button that does what the text speaks of. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

const NOTICES: Partial<Record<SaveSlotState, SaveNotice>> = {
  failing: { text: 'Progress is not being saved. Is the storage full?', reload: false },
  taken: {
    text: 'This world is open in another tab. Progress here is no longer saved, and Reload drops it.',
    reload: true,
  },
  unreadable: {
    text: 'Your saved world cannot be read. It is kept, and this one is not saved until you choose a new world.',
    reload: false,
  },
  newer: {
    text: 'Your saved world is from a newer version of the game. It is kept, and this one is not saved.',
    reload: true,
  },
  unavailable: {
    text: 'Saved worlds cannot be reached. Progress here is not saved.',
    reload: true,
  },
};

/** What to tell in this state, or null when all is well. */
export function saveNotice(state: SaveSlotState): SaveNotice | null {
  return NOTICES[state] ?? null;
}

/**
 * After an update of the game generated the saved planet anew; `lost`: effigies now under water;
 * `people`: what became of a settlement whose ground is (M5-03).
 */
export function remadeNotice(
  lost: number,
  people: 'stayed' | 'moved' | 'homeless' = 'stayed',
): SaveNotice {
  const effigies = lost === 1 ? '1 effigy' : `${lost} effigies`;
  const text =
    lost === 0
      ? 'An update of the game reshaped this world. Your effigies still stand.'
      : `An update of the game reshaped this world. The water took ${effigies}; the faith is yours again.`;
  const home = {
    stayed: '',
    moved: ' The settlement had to move to dry land.',
    homeless: ' The people lost their settlement to the water and look for dry land.',
  }[people];
  return { text: text + home, reload: false };
}

export const NEW_WORLD_TITLE = 'Start a new world?';
/** `state` null: this session does not use the saved world. */
export function newWorldText(state: SaveSlotState | null): string {
  switch (state) {
    case null:
      return 'You leave this world, which is not saved.';
    case 'saving':
    case 'loading':
      return 'It replaces your current world, which cannot be brought back.';
    default:
      return 'It replaces your saved world and this one. Neither can be brought back.';
  }
}
export const NEW_WORLD_FAILED_TEXT =
  'The new world cannot be saved, so your saved world was not replaced. You can still play a new world without saving.';
