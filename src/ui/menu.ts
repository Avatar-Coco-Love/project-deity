/**
 * The menu (M4-08): one 44 px button at the top right with what is needed now and then: map
 * overlays, a new world, the performance stats. A tap anywhere else only closes it. Thin DOM; the
 * controls put themselves into {@link Menu.items}.
 */

import { GLASS_STYLE, createShield } from './hud';
import { icon } from './icons';

export interface Menu {
  /** The open menu's list. */
  readonly items: HTMLElement;
  close(): void;
  /** Closes after a choice by touch or mouse; stays open for the keyboard, whose arrows browse. */
  closeAfterPick(): void;
  dispose(): void;
}

export function createMenu(parent: HTMLElement = document.body): Menu {
  const place = (top: number): Partial<CSSStyleDeclaration> => ({
    position: 'fixed',
    right: 'calc(env(safe-area-inset-right, 0px) + 10px)',
    top: `calc(env(safe-area-inset-top, 0px) + ${top}px)`,
    color: '#e8eaf6',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
    touchAction: 'manipulation',
  });
  const button = document.createElement('button');
  button.type = 'button';
  button.innerHTML = icon('menu', 22);
  button.setAttribute('aria-label', 'Menu');
  button.setAttribute('aria-expanded', 'false');
  button.dataset['testid'] = 'menu';
  Object.assign(button.style, GLASS_STYLE, place(10), {
    display: 'grid',
    placeItems: 'center',
    width: '44px',
    height: '44px',
    padding: '0',
    border: 'none',
    borderRadius: '50%',
    boxShadow: GLASS_STYLE.boxShadow,
    cursor: 'pointer',
    zIndex: '20',
  } satisfies Partial<CSSStyleDeclaration>);

  const items = document.createElement('div');
  items.setAttribute('role', 'group');
  items.setAttribute('aria-label', 'Menu');
  items.dataset['testid'] = 'menu-items';
  Object.assign(items.style, place(60), {
    width: '200px',
    boxSizing: 'border-box',
    flexDirection: 'column',
    gap: '6px',
    padding: '6px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.92)',
    // Over the legend, the save notice and the perf panel.
    zIndex: '32',
    // Sideways it is higher than the screen.
    maxHeight:
      'calc(100dvh - 72px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(button, items);

  let open = false;
  let byKeyboard = false;
  const set = (next: boolean): void => {
    open = next;
    items.style.display = next ? 'flex' : 'none';
    button.setAttribute('aria-expanded', String(next));
    shield.set(next);
  };
  const shield = createShield(
    {
      inside: [items, button],
      onClose: (byKey) => {
        set(false);
        if (byKey) button.focus();
      },
    },
    parent,
  );
  button.addEventListener('click', () => set(!open));
  const onPointer = (): void => {
    byKeyboard = false;
  };
  const onKey = (): void => {
    byKeyboard = true;
  };
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey, true);
  return {
    items,
    close: () => set(false),
    closeAfterPick() {
      if (!byKeyboard) set(false);
    },
    dispose() {
      shield.dispose();
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
      button.remove();
      items.remove();
    },
  };
}

/** The look of a button in the menu. */
export const MENU_BUTTON_STYLE = {
  minHeight: '44px',
  padding: '0 12px',
  border: 'none',
  borderRadius: '9px',
  background: 'rgba(232, 234, 246, 0.12)',
  color: 'inherit',
  font: '500 14px system-ui, -apple-system, sans-serif',
  textAlign: 'left',
  cursor: 'pointer',
  touchAction: 'manipulation',
} as const satisfies Partial<CSSStyleDeclaration>;
