/**
 * Faith readout (M4-03), top left between the perf button and the overlay selector: the faith held
 * and what it grows by. Thin DOM; written only when the text changes. Takes no taps.
 */

import type { FaithView } from '../sim/sim';
import { formatFaith, formatFaithRate } from './faithFormat';

/** The amount is rewritten at most this often (ms), as it changes every frame at 100x. */
export const FAITH_TEXT_REFRESH_MS = 200;

export interface FaithReadout {
  /** Shows `faith`, or hides (null: the player is not in the game yet). `nowMs` = frame time. */
  update(faith: FaithView | null, nowMs: number): void;
  dispose(): void;
}

export function createFaithReadout(parent: HTMLElement = document.body): FaithReadout {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Faith');
  root.dataset['testid'] = 'faith';
  Object.assign(root.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 54px)',
    top: 'calc(env(safe-area-inset-top, 0px) + 10px)',
    // The row of the 44 px overlay selector, which leaves 110 px on a 360 px phone.
    height: '44px',
    maxWidth: '110px',
    boxSizing: 'border-box',
    padding: '4px 10px',
    borderRadius: '10px',
    background: 'rgba(11, 13, 23, 0.82)',
    color: '#e8eaf6',
    font: '400 12px/1.25 system-ui, -apple-system, sans-serif',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
    pointerEvents: 'none',
    userSelect: 'none',
    zIndex: '20',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  const line1 = document.createElement('div');
  Object.assign(line1.style, { fontWeight: '600', fontSize: '15px' });
  const amount = document.createElement('span');
  amount.style.color = '#ffc35a';
  amount.dataset['testid'] = 'faith-amount';
  line1.append('Faith ', amount);
  const rate = document.createElement('div');
  Object.assign(rate.style, { opacity: '0.75', fontSize: '12px' });
  rate.dataset['testid'] = 'faith-rate';
  root.append(line1, rate);
  parent.append(root);

  let visible = false;
  let shownAmount = '';
  let shownRate = -1;
  let shownUnits = 0;
  let lastText = -Infinity;
  return {
    update(faith, nowMs) {
      if ((faith !== null) !== visible) {
        visible = faith !== null;
        root.style.display = visible ? 'block' : 'none';
      }
      if (!faith) return;
      const { perHour, units } = faith;
      // Spending shows at once, income in steps.
      const acted = units < shownUnits || perHour !== shownRate;
      if (!acted && nowMs - lastText < FAITH_TEXT_REFRESH_MS) return;
      lastText = nowMs;
      if (perHour !== shownRate) rate.textContent = formatFaithRate(faith);
      shownRate = perHour;
      shownUnits = units;
      const text = formatFaith(faith.amount);
      if (text !== shownAmount) amount.textContent = shownAmount = text;
    },
    dispose() {
      root.remove();
    },
  };
}
