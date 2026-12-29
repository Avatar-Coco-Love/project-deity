/** The way to the list of favourites (M5-09), on the menu's page. Thin DOM. */

import { MAX_FAVOURITES } from '../sim/people';
import { MENU_BUTTON_STYLE } from './menu';
import type { SaveNotice } from './saveText';

/** What the player reads when no more can be marked. */
export const FULL_NOTICE: SaveNotice = {
  text: `You have ${MAX_FAVOURITES} favourites. Take the star from one of them first.`,
  reload: false,
};

export function createFavouritesButton({
  menu,
  onOpen,
}: {
  readonly menu: HTMLElement;
  readonly onOpen: () => void;
}): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Your favourites \u203a';
  button.dataset['testid'] = 'favourites';
  Object.assign(button.style, MENU_BUTTON_STYLE);
  button.addEventListener('click', onOpen);
  menu.append(button);
}
