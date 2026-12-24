/**
 * Faith readout (M4-03), top left: the faith held, what it grows by, and what the next effigy costs
 * and when it can be paid (M4-08). Thin DOM; written only when the text changes. Takes no taps.
 */

import type { TimeSpeed } from '../shared/commands';
import type { FaithView } from '../sim/sim';
import { effigyOffer, formatFaith, formatFaithRate } from './faithFormat';

/** The amount is rewritten at most this often (ms), as it changes every frame at 100x. */
const FAITH_TEXT_REFRESH_MS = 200;

export interface FaithReadout {
  /**
   * Shows `faith` at the time speed that is on, or hides (null: the player is not in the game yet).
   * `nowMs` = frame time.
   */
  update(faith: FaithView | null, speed: TimeSpeed, nowMs: number): void;
  dispose(): void;
}

export function createFaithReadout(parent: HTMLElement = document.body): FaithReadout {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Faith');
  root.dataset['testid'] = 'faith';
  Object.assign(root.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    top: 'calc(env(safe-area-inset-top, 0px) + 10px)',
    // The row of the 44 px menu button.
    height: '44px',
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
  Object.assign(rate.style, {
    display: 'inline',
    marginLeft: '8px',
    opacity: '0.75',
    fontWeight: '400',
    fontSize: '12px',
  });
  rate.dataset['testid'] = 'faith-rate';
  line1.append(rate);
  const next = document.createElement('div');
  next.dataset['testid'] = 'faith-next';
  const cost = document.createElement('span');
  cost.style.opacity = '0.75';
  const when = document.createElement('span');
  when.dataset['testid'] = 'faith-when';
  Object.assign(when.style, { marginLeft: '5px', fontWeight: '600' });
  next.append(cost, when);
  root.append(line1, next);
  parent.append(root);

  let visible = false;
  let shownAmount = '';
  let shownRate = -1;
  let shownUnits = 0;
  let shownSpeed: TimeSpeed | null = null;
  let shownCost = '';
  let shownWhen = '';
  let lastText = -Infinity;
  return {
    update(faith, speed, nowMs) {
      if ((faith !== null) !== visible) {
        visible = faith !== null;
        root.style.display = visible ? 'block' : 'none';
      }
      if (!faith) return;
      const { perHour, units } = faith;
      // Spending shows at once, income in steps.
      const acted = units < shownUnits || perHour !== shownRate || speed !== shownSpeed;
      if (!acted && nowMs - lastText < FAITH_TEXT_REFRESH_MS) return;
      lastText = nowMs;
      if (perHour !== shownRate) rate.textContent = formatFaithRate(faith);
      shownRate = perHour;
      shownUnits = units;
      shownSpeed = speed;
      const text = formatFaith(faith.amount);
      if (text !== shownAmount) amount.textContent = shownAmount = text;
      const offer = effigyOffer(faith, speed);
      if (offer.cost !== shownCost) cost.textContent = shownCost = offer.cost;
      if (offer.when !== shownWhen) {
        when.textContent = shownWhen = offer.when;
        when.style.color = offer.ready ? '#ffc35a' : 'inherit';
      }
    },
    dispose() {
      root.remove();
    },
  };
}
