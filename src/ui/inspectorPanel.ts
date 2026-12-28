/**
 * World inspector panel (M2-04): a small card listing what is known at the tapped point. Plain
 * DOM; content comes from `placeCard.ts` (pure, tested), in developer mode the raw data below it.
 */

import { CARD_BOTTOM_PX, GLASS_STYLE } from './hud';
import type { InspectorRow } from './inspectorFormat';
import type { Card } from './placeCard';
import { yieldTaps } from './yieldTaps';

export interface InspectorPanel {
  /**
   * Shows the card, and the raw data below it if any is given. `action`: the words of a button under
   * the title that calls `onAction`; null: none.
   */
  show(card: Card, raw?: readonly InspectorRow[], action?: string | null): void;
  /** The next tap goes through the card (see `yieldTaps`). */
  yieldTaps(): void;
  hide(): void;
  readonly visible: boolean;
  dispose(): void;
}

export interface InspectorPanelOptions {
  /** Called when the player closes the panel with its button. */
  readonly onClose?: () => void;
  readonly onAction?: () => void;
}

/** A card at the bottom: thumb-reachable on phones, above the bottom row (`hud.ts`). */
export const SHEET_STYLE = {
  position: 'fixed',
  left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
  bottom: `calc(env(safe-area-inset-bottom, 0px) + ${CARD_BOTTOM_PX}px)`,
  width: 'min(calc(100vw - 20px), 380px)',
  boxSizing: 'border-box',
  // The world keeps the middle. Sideways there is little height, but room beside the card: there it
  // may go up to the faith readout.
  maxHeight: `max(36vh, min(240px, 100dvh - ${CARD_BOTTOM_PX + 64}px))`,
  borderRadius: '12px',
  background: 'rgba(11, 13, 23, 0.82)',
  color: '#e8eaf6',
  font: '400 14px/1.35 system-ui, -apple-system, sans-serif',
  boxShadow: GLASS_STYLE.boxShadow,
  zIndex: '20',
  display: 'none',
  touchAction: 'pan-y',
} as const satisfies Partial<CSSStyleDeclaration>;

export const CLOSE_BUTTON_STYLE = {
  minWidth: '44px',
  minHeight: '44px',
  margin: '-6px -6px -6px 0',
  border: 'none',
  borderRadius: '8px',
  background: 'transparent',
  color: 'inherit',
  font: '400 22px/1 system-ui, sans-serif',
  cursor: 'pointer',
} as const satisfies Partial<CSSStyleDeclaration>;

/** A button in a card that leads to somebody. */
export const LINK_BUTTON_STYLE = {
  minHeight: '44px',
  padding: '6px 12px',
  border: 'none',
  borderRadius: '9px',
  background: 'rgba(232, 234, 246, 0.14)',
  color: 'inherit',
  font: '600 14px/1.3 system-ui, -apple-system, sans-serif',
  textAlign: 'left',
  cursor: 'pointer',
  // A drag that starts on it scrolls the card.
  touchAction: 'pan-y',
} as const satisfies Partial<CSSStyleDeclaration>;

export function createInspectorPanel(
  parent: HTMLElement = document.body,
  options: InspectorPanelOptions = {},
): InspectorPanel {
  const root = document.createElement('section');
  root.setAttribute('aria-label', 'Place');
  root.dataset['testid'] = 'inspector';
  Object.assign(root.style, SHEET_STYLE, {
    overflowY: 'auto',
    padding: '8px 10px 10px',
  } satisfies Partial<CSSStyleDeclaration>);

  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '4px',
  });
  const title = document.createElement('div');
  title.dataset['testid'] = 'inspector-title';
  Object.assign(title.style, { fontWeight: '600', fontSize: '16px' });
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '\u00d7';
  close.setAttribute('aria-label', 'Close');
  Object.assign(close.style, CLOSE_BUTTON_STYLE);
  header.append(title, close);

  const table = document.createElement('dl');
  Object.assign(table.style, {
    display: 'grid',
    // label | value | units (raw data only, clipped to keep one line per field).
    gridTemplateColumns: 'auto auto minmax(0, 1fr)',
    columnGap: '8px',
    rowGap: '2px',
    alignItems: 'baseline',
    margin: '0',
  });
  // It stays while the card is written again, so that a tap on it is not lost.
  const act = document.createElement('button');
  act.type = 'button';
  act.dataset['testid'] = 'inspector-action';
  Object.assign(act.style, LINK_BUTTON_STYLE, { width: '100%', margin: '2px 0 8px' });
  act.addEventListener('click', () => options.onAction?.());
  root.append(header, act, table);
  parent.append(root);

  let visible = false;
  const hide = (): void => {
    visible = false;
    root.style.display = 'none';
  };
  close.addEventListener('click', () => {
    hide();
    options.onClose?.();
  });

  return {
    show(card, raw = [], action = null) {
      title.textContent = card.title;
      act.style.display = action === null ? 'none' : 'block';
      if (action !== null && act.textContent !== action) act.textContent = action;
      table.replaceChildren();
      for (const row of [...card.rows, ...raw]) {
        const dt = document.createElement('dt');
        dt.textContent = row.label;
        Object.assign(dt.style, { opacity: '0.7', whiteSpace: 'nowrap' });
        const dd = document.createElement('dd');
        Object.assign(dd.style, {
          margin: '0',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: row.units ? 'nowrap' : 'pre-line',
          // Rows without units span both value columns.
          gridColumn: row.units ? 'auto' : 'span 2',
        });
        dd.textContent = row.value;
        if (row.title) dd.title = row.title;
        table.append(dt, dd);
        if (row.units) {
          const units = document.createElement('dd');
          units.textContent = row.units;
          units.title = row.units;
          Object.assign(units.style, {
            margin: '0',
            fontSize: '11px',
            opacity: '0.55',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });
          table.append(units);
        }
      }
      visible = true;
      root.style.display = 'block';
    },
    yieldTaps: () => yieldTaps(root),
    hide,
    get visible() {
      return visible;
    },
    dispose() {
      root.remove();
    },
  };
}
