/**
 * Map overlay selector, in the menu (M4-08), and legend (M2-04), top right of the screen. A native `<select>` (the
 * phone's own picker: large touch targets, accessible) plus a legend card with the ramp, min/max
 * (and centre) in display units. Plain DOM; legend text comes from `legendModel` (pure, tested).
 */

import type { OverlayChoice, OverlaySpec } from '../world/overlay';
import { legendModel } from './inspectorFormat';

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
  /** Called with the new overlay (null = off) when the player changes it. */
  readonly onChange: (overlay: OverlaySpec | null) => void;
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
  Object.assign(select.style, {
    minHeight: '44px',
    padding: '0 10px',
    borderRadius: '10px',
    border: '1px solid rgba(255, 255, 255, 0.2)',
    background: 'rgba(11, 13, 23, 0.82)',
    color: 'inherit',
    font: '500 14px system-ui, -apple-system, sans-serif',
  });

  const legend = document.createElement('div');
  legend.dataset['testid'] = 'overlay-legend';
  Object.assign(legend.style, {
    display: 'none',
    padding: '6px 8px 8px',
    borderRadius: '10px',
    background: 'rgba(11, 13, 23, 0.82)',
  });
  const legendTitle = document.createElement('div');
  Object.assign(legendTitle.style, { fontWeight: '600', marginBottom: '4px' });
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
  legend.append(legendTitle, bar, labels, note);
  options.menu.prepend(select);
  root.append(legend);
  parent.append(root);

  let choices: readonly OverlayChoice[] = [];
  let selected: OverlaySpec | null = null;

  const renderLegend = (): void => {
    if (!selected) {
      legend.style.display = 'none';
      return;
    }
    const m = legendModel(selected);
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
    const off = document.createElement('option');
    off.value = OVERLAY_OFF;
    off.textContent = 'Map overlay: off';
    select.append(off);
    for (const c of choices) {
      const o = document.createElement('option');
      o.value = c.id;
      o.textContent = c.label;
      select.append(o);
    }
    select.value = selected ? selected.id : OVERLAY_OFF;
    renderLegend();
  };

  select.addEventListener('change', () => {
    selected = choices.find((c) => c.id === select.value)?.spec() ?? null;
    renderLegend();
    options.onChange(selected);
  });

  render();
  return {
    setOptions(next) {
      choices = next;
      if (selected) {
        const still = next.find((c) => c.id === selected?.id)?.spec() ?? null;
        const changed = still !== selected;
        selected = still;
        render();
        if (changed) options.onChange(selected);
      } else {
        render();
      }
    },
    get selected() {
      return selected;
    },
    dispose() {
      select.remove();
      root.remove();
    },
  };
}
