/**
 * Time widget (M2-08), bottom left: local time, season and date at the view centre
 * (`clockDisplay`, pure) and touch-friendly speed buttons (pause, 1x, 10x, 100x; 44 px targets)
 * that issue `SetTimeSpeed` through the caller (the sim). Thin DOM; text is rewritten only when
 * it changes. The inspector sheet sits above it ({@link TIME_CONTROL_CLEARANCE_PX}).
 */

import { TIME_SPEEDS, type TimeSpeed } from '../shared/commands';
import { clockDisplay } from './timeFormat';

/** Height the widget reserves at the bottom of the screen (CSS px, above the safe area). */
export const TIME_CONTROL_CLEARANCE_PX = 64;

/**
 * The clock text is rewritten at most this often (ms): at 100x the minutes change every frame,
 * and repainting the DOM every frame cost ~0.3 ms of main-thread frame time in measurements.
 */
export const TIME_TEXT_REFRESH_MS = 200;

export interface TimeControl {
  /**
   * Shows the clock at `tick` (fractional ok) for the view centre, and the active speed. `nowMs`
   * (frame time) throttles the text to {@link TIME_TEXT_REFRESH_MS}; the speed shows at once.
   */
  update(tick: number, speed: TimeSpeed, lat: number, lon: number, nowMs: number): void;
  dispose(): void;
}

export interface TimeControlOptions {
  /** Called with the speed the player picked. */
  readonly onSpeed: (speed: TimeSpeed) => void;
}

const SPEED_LABELS: Record<TimeSpeed, { text: string; aria: string }> = {
  0: { text: '\u275a\u275a', aria: 'Pause' },
  1: { text: '1\u00d7', aria: 'Normal speed' },
  10: { text: '10\u00d7', aria: 'Fast forward 10 times' },
  100: { text: '100\u00d7', aria: 'Fast forward 100 times' },
};

export function createTimeControl(
  options: TimeControlOptions,
  parent: HTMLElement = document.body,
): TimeControl {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Time');
  root.dataset['testid'] = 'time-control';
  Object.assign(root.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 10px)',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '4px 4px 4px 10px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.78)',
    color: '#e8eaf6',
    font: '400 12px/1.25 system-ui, -apple-system, sans-serif',
    fontVariantNumeric: 'tabular-nums',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
    zIndex: '20',
    userSelect: 'none',
    touchAction: 'manipulation',
  } satisfies Partial<CSSStyleDeclaration>);

  const text = document.createElement('div');
  Object.assign(text.style, { minWidth: '112px', marginRight: '2px', whiteSpace: 'nowrap' });
  const line1 = document.createElement('div');
  Object.assign(line1.style, { fontWeight: '600', fontSize: '14px' });
  const line2 = document.createElement('div');
  Object.assign(line2.style, { opacity: '0.7', fontSize: '11px' });
  text.dataset['testid'] = 'time-text';
  text.append(line1, line2);
  root.append(text);

  const buttons = new Map<TimeSpeed, HTMLButtonElement>();
  for (const speed of TIME_SPEEDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = SPEED_LABELS[speed].text;
    b.setAttribute('aria-label', SPEED_LABELS[speed].aria);
    b.setAttribute('aria-pressed', 'false');
    b.dataset['testid'] = `time-speed-${speed}`;
    Object.assign(b.style, {
      minWidth: '44px',
      minHeight: '44px',
      padding: '0 6px',
      border: 'none',
      borderRadius: '9px',
      background: 'transparent',
      color: 'inherit',
      font: '600 13px/1 system-ui, -apple-system, sans-serif',
      cursor: 'pointer',
      touchAction: 'manipulation',
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      options.onSpeed(speed);
    });
    // Keep taps on the widget from reaching the planet (orbit input listens on the canvas, but
    // be explicit for pointer events that bubble to the document).
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    buttons.set(speed, b);
    root.append(b);
  }
  parent.append(root);

  let shown1 = '';
  let shown2 = '';
  let shownSpeed: TimeSpeed | null = null;
  let lastText = -Infinity;
  return {
    update(tick, speed, lat, lon, nowMs) {
      if (nowMs - lastText >= TIME_TEXT_REFRESH_MS || speed !== shownSpeed) {
        lastText = nowMs;
        const d = clockDisplay(tick, lat, lon);
        const l1 = `${d.time} \u00b7 ${d.season}`;
        if (l1 !== shown1) line1.textContent = shown1 = l1;
        if (d.date !== shown2) line2.textContent = shown2 = d.date;
      }
      if (speed !== shownSpeed) {
        shownSpeed = speed;
        for (const [s, b] of buttons) {
          const on = s === speed;
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
          b.style.background = on ? 'rgba(232, 234, 246, 0.2)' : 'transparent';
        }
      }
    },
    dispose() {
      root.remove();
    },
  };
}
