/**
 * A setting on the menu's page (M5-55): what it is about, and all it can be side by side, the one that
 * is on in gold. Thin DOM.
 */

import { GOLD } from './hud';
import { MENU_BUTTON_STYLE } from './menu';

export interface MenuChoice<V extends string> {
  /** Shows `value` as the one that is on. */
  show(value: V): void;
  /** Whether it is on the page at all. */
  offer(offered: boolean): void;
  dispose(): void;
}

export interface MenuChoiceOptions<V extends string> {
  /** Test id; that of a value is `<id>-<value>`. */
  readonly id: string;
  readonly label: string;
  readonly note?: string;
  readonly values: readonly { readonly value: V; readonly text: string }[];
  readonly value: V;
  readonly onPick: (value: V) => void;
  /** Where it goes. */
  readonly menu: HTMLElement;
}

export function createMenuChoice<V extends string>(options: MenuChoiceOptions<V>): MenuChoice<V> {
  const { id, label, note, values, onPick, menu } = options;
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', label);
  root.dataset['testid'] = id;
  const name = document.createElement('div');
  name.textContent = label;
  name.style.fontWeight = '600';
  root.append(name);
  if (note !== undefined) {
    const more = document.createElement('div');
    more.textContent = note;
    Object.assign(more.style, { fontSize: '13px', opacity: '0.7' });
    root.append(more);
  }
  const row = document.createElement('div');
  Object.assign(row.style, {
    display: 'flex',
    gap: '4px',
    marginTop: '6px',
    padding: '4px',
    borderRadius: '13px',
    background: 'rgba(232, 234, 246, 0.08)',
  } satisfies Partial<CSSStyleDeclaration>);
  const buttons = values.map(({ value, text }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.dataset['testid'] = `${id}-${value}`;
    Object.assign(b.style, MENU_BUTTON_STYLE, { flex: '1', padding: '0 8px', textAlign: 'center' });
    b.addEventListener('click', () => {
      show(value);
      onPick(value);
    });
    return { value, b };
  });
  row.append(...buttons.map(({ b }) => b));
  root.append(row);
  menu.append(root);

  const show = (now: V): void => {
    for (const { value, b } of buttons) {
      const isOn = value === now;
      b.setAttribute('aria-pressed', String(isOn));
      b.style.background = isOn ? 'rgba(255, 195, 90, 0.16)' : 'transparent';
      b.style.boxShadow = isOn ? `inset 0 0 0 1.5px ${GOLD}` : 'none';
      b.style.color = isOn ? GOLD : 'inherit';
    }
  };
  show(options.value);
  return {
    show,
    offer(offered) {
      root.style.display = offered ? 'block' : 'none';
    },
    dispose: () => root.remove(),
  };
}
