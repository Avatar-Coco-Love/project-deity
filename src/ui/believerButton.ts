/**
 * The button back to the first believer (M5-45), beside the menu: the corner of the hand and the
 * compass has no room for it while a power is on, and there it would lie under the cards. Thin DOM.
 */

import { BUTTON_STYLE, FROM_EDGE, GLASS_STYLE, GOLD } from './hud';
import { icon } from './icons';

export interface BelieverButton {
  /** `name`: whose it is; null: there is nobody, or the player is not in the game yet. */
  update(name: string | null): void;
  dispose(): void;
}

export function createBelieverButton(
  onGo: () => void,
  parent: HTMLElement = document.body,
): BelieverButton {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'to-believer';
  Object.assign(button.style, BUTTON_STYLE, GLASS_STYLE, {
    position: 'fixed',
    // The menu's 44 px and a gap.
    right: FROM_EDGE.right.replace(/\)$/, ' + 52px)'),
    top: FROM_EDGE.top,
    display: 'none',
    placeItems: 'center',
    width: '44px',
    height: '44px',
    borderRadius: '50%',
    color: GOLD,
    zIndex: '20',
  } satisfies Partial<CSSStyleDeclaration>);
  button.innerHTML = icon('believer', 24);
  button.addEventListener('click', onGo);
  parent.append(button);
  let shown: string | null = null;
  return {
    update(name) {
      if (name === shown) return;
      shown = name;
      button.style.display = name === null ? 'none' : 'grid';
      if (name !== null) button.setAttribute('aria-label', `Back to ${name}`);
    },
    dispose: () => button.remove(),
  };
}
