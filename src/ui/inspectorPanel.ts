/**
 * World inspector panel (M2-04): a small card listing what is known at the tapped point. Plain
 * DOM; content comes from `placeCard.ts` (pure, tested), with `?perf` the raw data below it.
 */

import type { InspectorRow } from './inspectorFormat';
import type { Card } from './placeCard';
import { TIME_CONTROL_CLEARANCE_PX } from './timeControl';

export interface InspectorPanel {
  /** Shows the card, and the raw data below it if any is given. */
  show(card: Card, raw?: readonly InspectorRow[]): void;
  hide(): void;
  readonly visible: boolean;
  dispose(): void;
}

export interface InspectorPanelOptions {
  /** Called when the player closes the panel with its button. */
  readonly onClose?: () => void;
}

export function createInspectorPanel(
  parent: HTMLElement = document.body,
  options: InspectorPanelOptions = {},
): InspectorPanel {
  const root = document.createElement('section');
  root.setAttribute('aria-label', 'Place');
  root.dataset['testid'] = 'inspector';
  Object.assign(root.style, {
    position: 'fixed',
    // Bottom sheet: thumb-reachable on phones, above the time widget (bottom left, M2-08).
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    bottom: `calc(env(safe-area-inset-bottom, 0px) + ${10 + TIME_CONTROL_CLEARANCE_PX}px)`,
    width: 'min(calc(100vw - 20px), 380px)',
    boxSizing: 'border-box',
    maxHeight: '36vh',
    overflowY: 'auto',
    padding: '8px 10px 10px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.82)',
    color: '#e8eaf6',
    font: '400 14px/1.35 system-ui, -apple-system, sans-serif',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
    zIndex: '20',
    display: 'none',
    touchAction: 'pan-y',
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
  Object.assign(close.style, {
    minWidth: '44px',
    minHeight: '44px',
    margin: '-6px -6px -6px 0',
    border: 'none',
    borderRadius: '8px',
    background: 'transparent',
    color: 'inherit',
    font: '400 22px/1 system-ui, sans-serif',
    cursor: 'pointer',
  });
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
  root.append(header, table);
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
    show(card, raw = []) {
      title.textContent = card.title;
      table.replaceChildren();
      for (const row of [...card.rows, ...raw]) {
        const dt = document.createElement('dt');
        dt.textContent = row.label;
        Object.assign(dt.style, { opacity: '0.7', whiteSpace: 'nowrap' });
        const dd = document.createElement('dd');
        Object.assign(dd.style, {
          margin: '0',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: row.units ? 'nowrap' : 'normal',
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
    hide,
    get visible() {
      return visible;
    },
    dispose() {
      root.remove();
    },
  };
}
