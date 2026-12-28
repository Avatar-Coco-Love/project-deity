/**
 * The compass (M5-53), bottom right beside the hand: its needle points north, a tap opens the
 * heights to fly to, the way back to north and to the village. Far from it that way stands beside it. Thin DOM; written only when something changed.
 */

import type { CameraStop } from '../render/cameraFeel';
import {
  BOTTOM_ROW_PX,
  BUTTON_STYLE,
  GLASS_STYLE,
  HUD_FONT,
  POPOVER_STYLE,
  createShield,
} from './hud';
import { icon } from './icons';

/** The button is this large (CSS px). */
const COMPASS_PX = 48;

const HOME_LABEL = 'To the village';

/** Smaller turns are not worth a repaint (degrees). */
const NEEDLE_STEP_DEG = 0.5;

export interface Compass {
  /**
   * `heading`: of the view (radians, 0 = north is up); null hides it. `isFar`: the village is out of
   * sight, so the way back to it has a button of its own.
   */
  update(heading: number | null, isFar: boolean): void;
  dispose(): void;
}

export interface CompassOptions {
  /** The heights offered, from low to high; asked whenever the list opens. */
  readonly stops: () => readonly CameraStop[];
  readonly onStop: (stop: CameraStop) => void;
  readonly onNorth: () => void;
  /** Whether there is a village; asked whenever the list opens. */
  readonly hasHome: () => boolean;
  readonly onHome: () => void;
}

/** Turn of the needle (whole CSS degrees, clockwise) for a view heading in radians. */
export function needleDeg(heading: number): number {
  return (-heading * 180) / Math.PI;
}

export function createCompass(options: CompassOptions, corner: HTMLElement): Compass {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Camera');
  Object.assign(root.style, {
    position: 'relative',
    display: 'none',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);

  const list = document.createElement('div');
  list.dataset['testid'] = 'compass-stops';
  Object.assign(list.style, POPOVER_STYLE, {
    right: '0',
    bottom: `${(COMPASS_PX + BOTTOM_ROW_PX) / 2 + 8}px`,
    flexDirection: 'column',
    gap: '4px',
    padding: '4px',
  } satisfies Partial<CSSStyleDeclaration>);

  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'compass';
  button.setAttribute('aria-label', 'Compass: heights and north');
  button.setAttribute('aria-expanded', 'false');
  Object.assign(button.style, BUTTON_STYLE, GLASS_STYLE, {
    display: 'block',
    width: `${COMPASS_PX}px`,
    height: `${COMPASS_PX}px`,
    borderRadius: '50%',
  } satisfies Partial<CSSStyleDeclaration>);
  button.innerHTML =
    '<svg viewBox="-24 -24 48 48" width="48" height="48" aria-hidden="true" style="display:block">' +
    '<path d="M0-9 5 4H-5Z" fill="#ff6b5a"/><path d="M0 17 5 4H-5Z" fill="#e8eaf6" opacity=".7"/>' +
    '<text y="-11" text-anchor="middle" fill="currentColor" ' +
    'style="font:700 11px system-ui,-apple-system,sans-serif">N</text></svg>';
  const needle = button.firstElementChild as SVGElement;
  root.append(list, button);

  const home = document.createElement('button');
  home.type = 'button';
  home.dataset['testid'] = 'to-village';
  home.setAttribute('aria-label', HOME_LABEL);
  Object.assign(home.style, BUTTON_STYLE, GLASS_STYLE, {
    display: 'none',
    placeItems: 'center',
    width: `${COMPASS_PX}px`,
    height: `${COMPASS_PX}px`,
    borderRadius: '50%',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);
  home.innerHTML = icon('village', 26);
  home.addEventListener('click', options.onHome);
  corner.append(home, root);

  let open = false;
  const item = (label: string, id: string, onPick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = id;
    Object.assign(b.style, BUTTON_STYLE, {
      minWidth: '116px',
      minHeight: '44px',
      padding: '0 14px',
      borderRadius: '9px',
      background: 'rgba(232, 234, 246, 0.12)',
      font: `600 15px/1 ${HUD_FONT}`,
      textAlign: 'left',
      whiteSpace: 'nowrap',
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
    shield.set(next);
    if (!next) return;
    // The highest on top, as they lie in the world.
    const stops = [...options.stops()].reverse();
    list.replaceChildren(
      ...stops.map((s) => item(s.label, `stop-${s.id}`, () => options.onStop(s))),
      item('Face north', 'stop-north', options.onNorth),
      ...(options.hasHome() ? [item(HOME_LABEL, 'stop-home', options.onHome)] : []),
    );
  };
  button.addEventListener('click', () => set(!open));
  const shield = createShield({
    inside: [root],
    onClose: (byKey) => {
      set(false);
      if (byKey) button.focus();
    },
  });

  let visible = false;
  let shown = Number.NaN;
  let isHomeShown = false;
  return {
    update(heading, isFar) {
      const showsHome = heading !== null && isFar;
      if (showsHome !== isHomeShown) {
        isHomeShown = showsHome;
        home.style.display = showsHome ? 'grid' : 'none';
      }
      if ((heading !== null) !== visible) {
        visible = heading !== null;
        root.style.display = visible ? 'block' : 'none';
        if (!visible) set(false);
      }
      if (heading === null) return;
      const deg = needleDeg(heading);
      if (Math.abs(deg - shown) < NEEDLE_STEP_DEG) return;
      shown = deg;
      needle.style.transform = `rotate(${deg.toFixed(1)}deg)`;
    },
    dispose() {
      shield.dispose();
      home.remove();
      root.remove();
    },
  };
}
