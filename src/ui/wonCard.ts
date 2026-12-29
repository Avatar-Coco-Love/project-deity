/**
 * The moment the first village is won (M5-45): a card that names it and stays until the player answers.
 * Thin DOM; the words are in `guideText.ts`, when it is due says `wonVillage`.
 */

import type { WonText } from './guideText';
import { BUTTON_STYLE, GLASS_STYLE, GOLD, HUD_FONT, ON_COLOR } from './hud';

export interface WonCard {
  /** Null hides it. */
  update(text: WonText | null): void;
  dispose(): void;
}

export interface WonCardOptions {
  /** The player has read it; `look`: and wants to see them. */
  readonly onClose: (look: boolean) => void;
}

export function createWonCard(
  options: WonCardOptions,
  parent: HTMLElement = document.body,
): WonCard {
  const root = document.createElement('section');
  root.setAttribute('role', 'alertdialog');
  root.dataset['testid'] = 'won';
  Object.assign(root.style, GLASS_STYLE, {
    position: 'fixed',
    // Over the middle: the cards below and the world between stay in sight.
    left: 'calc(50% - min(50vw - 16px, 180px))',
    top: 'calc(env(safe-area-inset-top, 0px) + min(14vh, 120px))',
    width: 'min(calc(100vw - 32px), 360px)',
    boxSizing: 'border-box',
    padding: '18px 16px 14px',
    borderRadius: '16px',
    background: 'rgba(11, 13, 23, 0.9)',
    boxShadow: `0 0 0 2px ${GOLD}, 0 0 60px 10px rgba(255, 195, 90, 0.35)`,
    font: `400 15px/1.45 ${HUD_FONT}`,
    textAlign: 'center',
    // Over the controls, under the menu's page.
    zIndex: '34',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  const title = document.createElement('div');
  title.dataset['testid'] = 'won-title';
  Object.assign(title.style, {
    font: `700 22px/1.2 ${HUD_FONT}`,
    color: GOLD,
    marginBottom: '8px',
  });
  const text = document.createElement('div');
  text.dataset['testid'] = 'won-text';
  const row = document.createElement('div');
  Object.assign(row.style, { display: 'flex', gap: '8px', marginTop: '14px' });
  for (const [label, look] of [
    ['Go on', false],
    ['See them', true],
  ] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = look ? 'won-look' : 'won-close';
    Object.assign(b.style, BUTTON_STYLE, {
      flex: look ? '2' : '1',
      minHeight: '52px',
      borderRadius: '10px',
      background: look ? GOLD : 'rgba(232, 234, 246, 0.16)',
      color: look ? ON_COLOR : 'inherit',
      font: `600 16px/1 ${HUD_FONT}`,
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => options.onClose(look));
    row.append(b);
  }
  root.append(title, text, row);
  parent.append(root);
  let shown: string | null = null;
  return {
    update(next) {
      const key = next && `${next.title}\n${next.text}`;
      if (key === shown) return;
      shown = key;
      root.style.display = next ? 'block' : 'none';
      if (!next) return;
      title.textContent = next.title;
      text.textContent = next.text;
      root.setAttribute('aria-label', next.title);
    },
    dispose: () => root.remove(),
  };
}
