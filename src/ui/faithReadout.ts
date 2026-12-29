/**
 * Faith (M4-03, M5-54), top left: the amount held, in a ring that fills until what it is gathered for
 * can be paid (`faithGoal`). A tap tells where it comes from (M5-38), and what that costs and when
 * there is enough (M4-08). The amount is gold while people pray and it grows.
 * Thin DOM; written only when something changes.
 */

import type { TimeSpeed } from '../shared/commands';
import type { FaithView } from '../sim/sim';
import {
  type FaithGoal,
  faithOffer,
  goalPercent,
  formatFaith,
  formatFaithRate,
  nextPrayerText,
  worshipText,
} from './faithFormat';
import {
  BUTTON_STYLE,
  FROM_EDGE,
  GLASS_STYLE,
  GOLD,
  HUD_FONT,
  POPOVER_STYLE,
  createShield,
} from './hud';
import { icon } from './icons';

/** The amount is rewritten at most this often (ms), as it changes every frame at 100x. */
const FAITH_TEXT_REFRESH_MS = 200;

export interface FaithReadout {
  /**
   * Shows `faith` at the time speed that is on, or hides (null: the player is not in the game yet).
   * `nowMs` = frame time.
   */
  update(faith: FaithView | null, goal: FaithGoal, speed: TimeSpeed, nowMs: number): void;
  dispose(): void;
}

/** The ring, whole at a dash of 100, with the flame in the middle. */
const RING =
  '<svg viewBox="-18 -18 36 36" width="36" height="36" aria-hidden="true" style="display:block">' +
  '<circle r="15.5" fill="none" stroke="currentColor" stroke-opacity=".2" stroke-width="3"/>' +
  `<circle r="15.5" fill="none" stroke="${GOLD}" stroke-width="3" pathLength="100" ` +
  'stroke-dasharray="0 100" transform="rotate(-90)"/></svg>';

export function createFaithReadout(parent: HTMLElement = document.body): FaithReadout {
  const root = document.createElement('div');
  root.dataset['testid'] = 'faith';
  Object.assign(root.style, {
    position: 'fixed',
    left: FROM_EDGE.left,
    top: FROM_EDGE.top,
    // What it opens lies over the perf panel and the save notice.
    zIndex: '32',
    display: 'none',
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'faith-button';
  button.setAttribute('aria-expanded', 'false');
  Object.assign(button.style, BUTTON_STYLE, GLASS_STYLE, {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    // The row of the 44 px menu button.
    height: '44px',
    padding: '0 14px 0 4px',
    borderRadius: '22px',
    font: `600 17px/1 ${HUD_FONT}`,
    fontVariantNumeric: 'tabular-nums',
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);
  const ring = document.createElement('span');
  Object.assign(ring.style, { position: 'relative', display: 'grid', placeItems: 'center' });
  ring.innerHTML = RING;
  const share = ring.querySelectorAll('circle')[1] as SVGCircleElement;
  share.dataset['testid'] = 'faith-ring';
  const flame = document.createElement('span');
  Object.assign(flame.style, { position: 'absolute', color: GOLD });
  flame.innerHTML = icon('faith', 18);
  ring.append(flame);
  const amount = document.createElement('span');
  amount.dataset['testid'] = 'faith-amount';
  button.append(ring, amount);

  const details = document.createElement('div');
  details.setAttribute('role', 'status');
  details.dataset['testid'] = 'faith-details';
  Object.assign(details.style, POPOVER_STYLE, {
    left: '0',
    top: '52px',
    padding: '10px 14px',
    font: `400 14px/1.5 ${HUD_FONT}`,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  } satisfies Partial<CSSStyleDeclaration>);
  const line = (id: string): HTMLElement => {
    const element = document.createElement('div');
    element.dataset['testid'] = id;
    details.append(element);
    return element;
  };
  const worship = line('faith-worship');
  const prayer = line('faith-prayer');
  const rate = line('faith-rate');
  const cost = line('faith-next');
  const when = line('faith-when');
  when.style.fontWeight = '600';
  root.append(button, details);
  parent.append(root);

  let open = false;
  const set = (next: boolean): void => {
    open = next;
    details.style.display = next ? 'block' : 'none';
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

  let visible = false;
  let shownAmount = '';
  let shownRate = -1;
  let shownWorship = '';
  let shownPrayer: string | null = '';
  let shownPraying = false;
  let shownUnits = 0;
  let shownSpeed: TimeSpeed | null = null;
  let shownPercent = -1;
  let shownCost = '';
  let shownWhen = '';
  let lastText = -Infinity;
  return {
    update(faith, goal, speed, nowMs) {
      if ((faith !== null) !== visible) {
        visible = faith !== null;
        root.style.display = visible ? 'block' : 'none';
        if (!visible) set(false);
      }
      if (!faith) return;
      const { perHour, units } = faith;
      // Spending shows at once, income in steps.
      const acted = units < shownUnits || perHour !== shownRate || speed !== shownSpeed;
      if (!acted && nowMs - lastText < FAITH_TEXT_REFRESH_MS) return;
      lastText = nowMs;
      if (perHour !== shownRate) rate.textContent = `Your effigies: ${formatFaithRate(faith)}`;
      const given = worshipText(faith);
      if (given !== shownWorship) worship.textContent = shownWorship = given;
      const next = nextPrayerText(faith, speed);
      if (next !== shownPrayer) {
        prayer.textContent = shownPrayer = next;
        prayer.style.display = next === null ? 'none' : 'block';
      }
      const praying = faith.worship.praying > 0;
      if (praying !== shownPraying) {
        shownPraying = praying;
        amount.style.color = praying ? GOLD : 'inherit';
      }
      shownRate = perHour;
      shownUnits = units;
      shownSpeed = speed;
      const text = formatFaith(faith.amount);
      if (text !== shownAmount) {
        amount.textContent = shownAmount = text;
        button.setAttribute('aria-label', `${text} faith: where it comes from, and what for`);
      }
      const percent = goalPercent(faith, goal);
      if (percent !== shownPercent) {
        shownPercent = percent;
        share.setAttribute('stroke-dasharray', `${percent} 100`);
        // Lit once there is enough.
        flame.style.opacity = percent === 100 ? '1' : '0.45';
      }
      const offer = faithOffer(faith, goal, speed);
      if (offer.cost !== shownCost) cost.textContent = shownCost = offer.cost;
      if (offer.when !== shownWhen) {
        shownWhen = offer.when;
        when.textContent = `${offer.when.charAt(0).toUpperCase()}${offer.when.slice(1)}`;
        when.style.color = offer.ready ? GOLD : 'inherit';
      }
    },
    dispose() {
      shield.dispose();
      root.remove();
    },
  };
}
