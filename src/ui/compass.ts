/**
 * The compass (M5-53), bottom right in reach of the thumb: its needle points north, a tap opens the
 * heights to fly to and the way back to north. Thin DOM; written only when something changed.
 */

import type { CameraStop } from '../render/cameraFeel';
import { TIME_CONTROL_CLEARANCE_PX } from './timeControl';

/** The button is this large (CSS px); what stands above it at the right edge keeps clear of it. */
const COMPASS_PX = 48;
export const COMPASS_CLEARANCE_PX = COMPASS_PX + 8;

/** On a narrower screen the time widget needs the whole row: the compass stands above the powers. */
const NARROW = '(max-width: 391px)';
/** Height of the powers and the gap to them (CSS px). */
const POWERS_PX = 116;

/** Where the list opens. */
const ABOVE = { position: 'static', top: '', right: '' } as const;
const BESIDE = { position: 'absolute', top: '0', right: `${COMPASS_CLEARANCE_PX}px` } as const;

/** Smaller turns are not worth a repaint (degrees). */
const NEEDLE_STEP_DEG = 0.5;

export interface Compass {
  /** `heading`: of the view (radians, 0 = north is up); null hides it. */
  update(heading: number | null): void;
  dispose(): void;
}

export interface CompassOptions {
  /** The heights offered, from low to high; asked whenever the list opens. */
  readonly stops: () => readonly CameraStop[];
  readonly onStop: (stop: CameraStop) => void;
  readonly onNorth: () => void;
}

/** Turn of the needle (whole CSS degrees, clockwise) for a view heading in radians. */
export function needleDeg(heading: number): number {
  return (-heading * 180) / Math.PI;
}

export function createCompass(
  options: CompassOptions,
  parent: HTMLElement = document.body,
): Compass {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Camera');
  Object.assign(root.style, {
    position: 'fixed',
    right: 'calc(env(safe-area-inset-right, 0px) + 10px)',
    display: 'none',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: '8px',
    // The open list lies over the cards and the powers; only what is seen takes taps.
    zIndex: '25',
    pointerEvents: 'none',
    color: '#e8eaf6',
    userSelect: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const list = document.createElement('div');
  list.dataset['testid'] = 'compass-stops';
  Object.assign(list.style, {
    display: 'none',
    flexDirection: 'column',
    gap: '4px',
    padding: '4px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.92)',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);

  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'compass';
  button.setAttribute('aria-label', 'Compass: heights and north');
  button.setAttribute('aria-expanded', 'false');
  Object.assign(button.style, {
    width: `${COMPASS_PX}px`,
    height: `${COMPASS_PX}px`,
    padding: '0',
    border: 'none',
    borderRadius: '50%',
    background: 'rgba(11, 13, 23, 0.78)',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
    color: 'inherit',
    cursor: 'pointer',
    touchAction: 'manipulation',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);
  button.innerHTML =
    '<svg viewBox="-24 -24 48 48" width="48" height="48" aria-hidden="true" style="display:block">' +
    '<path d="M0-9 5 4H-5Z" fill="#ff6b5a"/><path d="M0 17 5 4H-5Z" fill="#e8eaf6" opacity=".7"/>' +
    '<text y="-11" text-anchor="middle" fill="currentColor" ' +
    'style="font:700 11px system-ui,-apple-system,sans-serif">N</text></svg>';
  const needle = button.firstElementChild as SVGElement;
  root.append(list, button);
  parent.append(root);

  let open = false;
  const item = (label: string, id: string, onPick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = id;
    Object.assign(b.style, {
      minWidth: '116px',
      minHeight: '44px',
      padding: '0 14px',
      border: 'none',
      borderRadius: '9px',
      background: 'rgba(232, 234, 246, 0.12)',
      color: 'inherit',
      font: '600 15px/1 system-ui, -apple-system, sans-serif',
      textAlign: 'left',
      cursor: 'pointer',
      touchAction: 'manipulation',
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => {
      set(false);
      onPick();
    });
    return b;
  };
  const set = (next: boolean): void => {
    if (next === open) return;
    open = next;
    list.style.display = next ? 'flex' : 'none';
    button.setAttribute('aria-expanded', String(next));
    if (!next) return;
    // The highest on top, as they lie in the world.
    const stops = [...options.stops()].reverse();
    list.replaceChildren(
      ...stops.map((s) => item(s.label, `stop-${s.id}`, () => options.onStop(s))),
      item('Face north', 'stop-north', options.onNorth),
    );
  };
  button.addEventListener('click', () => set(!open));
  const outside = (e: Event): void => {
    if (open && !root.contains(e.target as Node)) set(false);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !open) return;
    set(false);
    button.focus();
  };
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', onKey, true);

  const narrow = window.matchMedia(NARROW);
  const place = (): void => {
    root.style.bottom = `calc(env(safe-area-inset-bottom, 0px) + ${
      narrow.matches ? `${20 + TIME_CONTROL_CLEARANCE_PX + POWERS_PX}px + 36vh` : '12px'
    })`;
    // Up there the list has no room above: it opens beside the compass and downwards.
    Object.assign(list.style, narrow.matches ? BESIDE : ABOVE);
  };
  place();
  narrow.addEventListener('change', place);

  let visible = false;
  let shown = Number.NaN;
  return {
    update(heading) {
      if ((heading !== null) !== visible) {
        visible = heading !== null;
        root.style.display = visible ? 'flex' : 'none';
        if (!visible) set(false);
      }
      if (heading === null) return;
      const deg = needleDeg(heading);
      if (Math.abs(deg - shown) < NEEDLE_STEP_DEG) return;
      shown = deg;
      needle.style.transform = `rotate(${deg.toFixed(1)}deg)`;
    },
    dispose() {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', onKey, true);
      narrow.removeEventListener('change', place);
      root.remove();
    },
  };
}
