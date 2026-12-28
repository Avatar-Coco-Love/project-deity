/**
 * Map overlay selector, on the menu's page (M4-08, M5-55), and legend (M2-04), top right of the
 * screen. A native `<select>` (the phone's own picker: large touch targets, accessible) plus a legend
 * card with the ramp, min/max (and centre) in display units, and a cross that turns the overlay off.
 * Which overlays and how exact a legend goes by developer mode (`overlaysFor`, M5-56). Plain DOM; legend
 * text comes from `legendModel` (pure, tested).
 */

import type { OverlayChoice, OverlaySpec } from '../world/overlay';
import { type DeveloperView, overlaysFor } from './developerMode';
import { BUTTON_STYLE } from './hud';
import { icon } from './icons';
import { legendModel } from './inspectorFormat';
import { MENU_BUTTON_STYLE } from './menu';

/** Id of the "no overlay" choice (biome colors). */
const OVERLAY_OFF = 'off';

export interface OverlayControl {
  /** Replaces the choices (e.g. when the planet data arrives); keeps the selection if still offered. */
  setOptions(options: readonly OverlayChoice[]): void;
  /** The selected overlay, or null for off. */
  readonly selected: OverlaySpec | null;
  dispose(): void;
}

export interface OverlayControlOptions {
  /** Called with the new overlay (null = off), also when the selected one is no longer offered. */
  readonly onChange: (overlay: OverlaySpec | null) => void;
  /** The player picked one. */
  readonly onPick?: () => void;
  readonly developer: DeveloperView;
  /** Where the selector goes. */
  readonly menu: HTMLElement;
}

export function createOverlayControl(
  options: OverlayControlOptions,
  parent: HTMLElement = document.body,
): OverlayControl {
  const root = document.createElement('div');
  Object.assign(root.style, {
    position: 'fixed',
    right: 'calc(env(safe-area-inset-right, 0px) + 10px)',
    // Below the menu button.
    top: 'calc(env(safe-area-inset-top, 0px) + 60px)',
    width: '180px',
    pointerEvents: 'none',
    zIndex: '20',
    font: '400 12px/1.3 system-ui, -apple-system, sans-serif',
    color: '#e8eaf6',
  } satisfies Partial<CSSStyleDeclaration>);

  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Map overlay');
  select.dataset['testid'] = 'overlay-select';
  Object.assign(select.style, MENU_BUTTON_STYLE, {
    width: '100%',
    background: '#262a3c',
    // The arrow keeps off the edge.
    borderRight: '12px solid transparent',
  });
  const label = document.createElement('div');
  label.textContent = 'Paint the world with';
  label.style.fontWeight = '600';
  const field = document.createElement('div');
  Object.assign(field.style, { display: 'flex', flexDirection: 'column', gap: '6px' });
  field.append(label, select);

  const legend = document.createElement('div');
  legend.dataset['testid'] = 'overlay-legend';
  Object.assign(legend.style, {
    display: 'none',
    padding: '6px 8px 8px',
    borderRadius: '10px',
    background: 'rgba(11, 13, 23, 0.82)',
  });
  const legendTitle = document.createElement('div');
  Object.assign(legendTitle.style, { flex: '1', padding: '8px 0', fontWeight: '600' });
  const off = document.createElement('button');
  off.type = 'button';
  off.innerHTML = icon('close', 18);
  off.setAttribute('aria-label', 'Turn the map overlay off');
  off.dataset['testid'] = 'overlay-off';
  Object.assign(off.style, BUTTON_STYLE, {
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    width: '44px',
    height: '44px',
    margin: '-6px -8px 0 0',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);
  const legendHead = document.createElement('div');
  legendHead.style.display = 'flex';
  legendHead.append(legendTitle, off);
  const bar = document.createElement('div');
  Object.assign(bar.style, { height: '10px', borderRadius: '3px' });
  const labels = document.createElement('div');
  Object.assign(labels.style, {
    display: 'flex',
    justifyContent: 'space-between',
    marginTop: '3px',
    fontVariantNumeric: 'tabular-nums',
    gap: '4px',
  });
  const minEl = document.createElement('span');
  const midEl = document.createElement('span');
  const maxEl = document.createElement('span');
  labels.append(minEl, midEl, maxEl);
  const note = document.createElement('div');
  Object.assign(note.style, { fontSize: '10px', opacity: '0.6', marginTop: '3px' });
  legend.append(legendHead, bar, labels, note);
  options.menu.append(field);
  root.append(legend);
  parent.append(root);

  let all: readonly OverlayChoice[] = [];
  /** Those that are offered. */
  let choices: readonly OverlayChoice[] = [];
  let selected: OverlaySpec | null = null;

  const renderLegend = (): void => {
    if (!selected) {
      legend.style.display = 'none';
      return;
    }
    const m = legendModel(selected, options.developer.on);
    legendTitle.textContent = m.title;
    bar.style.background = m.gradient;
    minEl.textContent = m.minText;
    midEl.textContent = m.midText ?? '';
    maxEl.textContent = m.maxText;
    note.textContent = m.unitsNote ?? '';
    note.style.display = m.unitsNote ? 'block' : 'none';
    legend.style.display = 'block';
  };

  const render = (): void => {
    select.replaceChildren();
    const none = document.createElement('option');
    none.value = OVERLAY_OFF;
    none.textContent = 'Nothing (as it is)';
    select.append(none);
    for (const c of choices) {
      const o = document.createElement('option');
      o.value = c.id;
      o.textContent = c.label;
      select.append(o);
    }
    select.value = selected ? selected.id : OVERLAY_OFF;
    renderLegend();
  };

  const pick = (): void => {
    selected = choices.find((c) => c.id === select.value)?.spec() ?? null;
    renderLegend();
    options.onPick?.();
    options.onChange(selected);
  };
  select.addEventListener('change', pick);
  off.addEventListener('click', () => {
    select.value = OVERLAY_OFF;
    pick();
  });

  const update = (): void => {
    choices = overlaysFor(options.developer.on, all);
    const still = selected && (choices.find((c) => c.id === selected?.id)?.spec() ?? null);
    const changed = still !== selected;
    selected = still;
    render();
    if (changed) options.onChange(selected);
  };
  const unwatch = options.developer.watch(update);
  return {
    setOptions(next) {
      all = next;
      update();
    },
    get selected() {
      return selected;
    },
    dispose() {
      unwatch();
      field.remove();
      root.remove();
    },
  };
}
