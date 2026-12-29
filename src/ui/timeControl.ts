/**
 * The clock (M2-08, M5-54), bottom left: local time and season at the view centre (`clockDisplay`,
 * pure) and the speed that is on. A tap opens the date and the speeds, which issue `SetTimeSpeed`
 * through the caller (the sim): the players' own, and in developer mode the fast ones too (M5-48).
 * Thin DOM; text is rewritten only when it changes.
 */

import { PLAYER_TIME_SPEEDS, TIME_SPEEDS, type TimeSpeed } from '../shared/commands';
import type { DeveloperView } from './developerMode';
import {
  BOTTOM_ROW_PX,
  BUTTON_STYLE,
  CALLED_SHADOW,
  GLASS_STYLE,
  GOLD,
  HUD_FONT,
  ON_COLOR,
  POPOVER_STYLE,
  createShield,
} from './hud';
import { icon } from './icons';
import { clockDisplay } from './timeFormat';

/**
 * The clock text is rewritten at most this often (ms): at 100x the minutes change every frame,
 * and repainting the DOM every frame cost ~0.3 ms of main-thread frame time in measurements.
 */
const TIME_TEXT_REFRESH_MS = 200;

const HEIGHT_PX = 48;

export interface TimeControl {
  /**
   * Shows the clock at `tick` (fractional ok) for the view centre, and the active speed. `nowMs`
   * (frame time) throttles the text to {@link TIME_TEXT_REFRESH_MS}; the speed shows at once.
   */
  update(tick: number, speed: TimeSpeed, lat: number, lon: number, nowMs: number): void;
  /** The guidance speaks of the clock (M5-45): it glows. */
  setCalled(isCalled: boolean): void;
  dispose(): void;
}

export interface TimeControlOptions {
  /**
   * Called with the speed the player picked, and with the fastest player speed when developer mode
   * goes off while a faster one runs.
   */
  readonly onSpeed: (speed: TimeSpeed) => void;
  readonly developer: DeveloperView;
}

const FASTEST_PLAYER_SPEED: TimeSpeed = Math.max(...PLAYER_TIME_SPEEDS) as TimeSpeed;

const speedName = (speed: TimeSpeed): string =>
  speed === 0 ? 'Pause' : speed === 1 ? 'Normal speed' : `Fast forward ${speed} times`;

const showSpeed = (element: HTMLElement, speed: TimeSpeed, iconPx: number): void => {
  if (speed === 0) element.innerHTML = icon('pause', iconPx);
  else element.textContent = `${speed}\u00d7`;
};

export function createTimeControl(options: TimeControlOptions, corner: HTMLElement): TimeControl {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Time');
  root.dataset['testid'] = 'time-control';
  Object.assign(root.style, { position: 'relative', pointerEvents: 'auto' });

  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'clock';
  button.setAttribute('aria-expanded', 'false');
  Object.assign(button.style, BUTTON_STYLE, GLASS_STYLE, {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: `${HEIGHT_PX}px`,
    padding: '0 8px 0 14px',
    borderRadius: `${HEIGHT_PX / 2}px`,
    font: `400 12px/1.25 ${HUD_FONT}`,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'left',
    whiteSpace: 'nowrap',
  } satisfies Partial<CSSStyleDeclaration>);
  const text = document.createElement('span');
  text.dataset['testid'] = 'time-text';
  const time = document.createElement('span');
  Object.assign(time.style, { display: 'block', fontWeight: '600', fontSize: '15px' });
  const season = document.createElement('span');
  Object.assign(season.style, { display: 'block', opacity: '0.75' });
  text.append(time, season);
  const chip = document.createElement('span');
  chip.dataset['testid'] = 'time-speed';
  Object.assign(chip.style, {
    display: 'grid',
    placeItems: 'center',
    minWidth: '32px',
    height: '32px',
    boxSizing: 'border-box',
    padding: '0 6px',
    borderRadius: '16px',
    fontWeight: '600',
  } satisfies Partial<CSSStyleDeclaration>);
  button.append(text, chip);

  const panel = document.createElement('div');
  panel.dataset['testid'] = 'time-panel';
  Object.assign(panel.style, POPOVER_STYLE, {
    left: '0',
    bottom: `${(HEIGHT_PX + BOTTOM_ROW_PX) / 2 + 8}px`,
    // As wide as the buttons in a row; they wrap where the screen is narrower than that.
    width: 'max-content',
    maxWidth: 'calc(100vw - 20px)',
    padding: '10px 6px 6px',
    font: `400 14px/1.25 ${HUD_FONT}`,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  } satisfies Partial<CSSStyleDeclaration>);
  const date = document.createElement('div');
  date.dataset['testid'] = 'time-date';
  Object.assign(date.style, { padding: '0 8px 8px' });
  const speeds = document.createElement('div');
  speeds.dataset['testid'] = 'time-speeds';
  Object.assign(speeds.style, { display: 'flex', flexWrap: 'wrap', gap: '4px' });
  panel.append(date, speeds);

  /** The speed on show, and one picked that the sim has yet to take (it waits while a world loads). */
  let shownSpeed: TimeSpeed | null = null;
  let picked: TimeSpeed | null = null;
  const buttons = new Map<TimeSpeed, HTMLButtonElement>();
  for (const speed of TIME_SPEEDS) {
    const b = document.createElement('button');
    b.type = 'button';
    showSpeed(b, speed, 18);
    b.setAttribute('aria-label', speedName(speed));
    b.setAttribute('aria-pressed', 'false');
    b.dataset['testid'] = `time-speed-${speed}`;
    Object.assign(b.style, BUTTON_STYLE, {
      display: 'grid',
      placeItems: 'center',
      // Six in a row at 360 px.
      minWidth: '48px',
      minHeight: '48px',
      borderRadius: '9px',
      font: `600 15px/1 ${HUD_FONT}`,
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => {
      set(false);
      picked = speed;
      options.onSpeed(speed);
    });
    buttons.set(speed, b);
  }
  root.append(button, panel);
  corner.append(root);

  let open = false;
  const set = (next: boolean): void => {
    if (!next && panel.contains(document.activeElement)) button.focus();
    open = next;
    panel.style.display = next ? 'block' : 'none';
    button.setAttribute('aria-expanded', String(next));
    shield.set(next);
  };
  const shield = createShield({
    inside: [root],
    onClose: (byKey) => {
      set(false);
      if (byKey) button.focus();
    },
  });
  button.addEventListener('click', () => set(!open));

  const written = new Map<HTMLElement, string>();
  const write = (element: HTMLElement, words: string): void => {
    if (written.get(element) === words) return;
    written.set(element, words);
    element.textContent = words;
  };
  let lastText = -Infinity;

  let developer = false;
  let shownCalled = false;
  const unwatch = options.developer.watch((on) => {
    const offered: readonly TimeSpeed[] = on ? TIME_SPEEDS : PLAYER_TIME_SPEEDS;
    speeds.replaceChildren(...[...buttons].filter(([s]) => offered.includes(s)).map(([, b]) => b));
    // Nobody is left at a speed that has no button. `?speed=` without developer mode stays as asked.
    const speed = picked ?? shownSpeed;
    if (developer && !on && speed !== null && !offered.includes(speed)) {
      picked = FASTEST_PLAYER_SPEED;
      options.onSpeed(FASTEST_PLAYER_SPEED);
    }
    developer = on;
  });
  return {
    update(tick, speed, lat, lon, nowMs) {
      if (speed === picked) picked = null;
      if (nowMs - lastText >= TIME_TEXT_REFRESH_MS || speed !== shownSpeed) {
        lastText = nowMs;
        const d = clockDisplay(tick, lat, lon);
        write(time, d.time);
        write(season, d.season);
        write(date, d.date);
      }
      if (speed !== shownSpeed) {
        shownSpeed = speed;
        showSpeed(chip, speed, 18);
        // A world that stands still must not be taken for a broken one.
        chip.style.background = speed === 0 ? GOLD : 'rgba(232, 234, 246, 0.14)';
        chip.style.color = speed === 0 ? ON_COLOR : 'inherit';
        button.setAttribute('aria-label', `Time, now: ${speedName(speed)}`);
        for (const [s, b] of buttons) {
          const on = s === speed;
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
          b.style.background = on ? GOLD : 'rgba(232, 234, 246, 0.12)';
          b.style.color = on ? ON_COLOR : 'inherit';
        }
      }
    },
    setCalled(isCalled) {
      if (isCalled === shownCalled) return;
      shownCalled = isCalled;
      button.style.boxShadow = isCalled ? CALLED_SHADOW : GLASS_STYLE.boxShadow;
    },
    dispose() {
      unwatch();
      shield.dispose();
      root.remove();
    },
  };
}
