/** A power as a round button with its price: in the fan of the hand and in the ring (M5-55). Thin DOM. */

import { formatFaith } from './faithFormat';
import { DISC_PX } from './fanLayout';
import { BUTTON_STYLE, CALLED_SHADOW, GLASS_STYLE, HUD_FONT, ON_COLOR } from './hud';
import { icon } from './icons';
import type { PowerOffer } from './powers';

/** How long the powers take to come out of the hand or the finger (ms). */
const OUT_MS = 160;

export interface DiscLook {
  /** In its colour: the power that is on, or the one under the finger. */
  readonly isLit: boolean;
  /** It cannot be used at the place in question. */
  readonly isBarred: boolean;
}

export interface PowerDisc {
  readonly button: HTMLButtonElement;
  show(offer: PowerOffer, look: DiscLook): void;
  /**
   * Its middle, from where all come out; `isNew`: it is seen to come. The way there, if it is seen.
   */
  moveTo(at: { readonly x: number; readonly y: number }, isNew: boolean): Animation | null;
}

export function createPowerDisc(
  { power }: PowerOffer,
  testid: string,
  onChoose: () => void,
): PowerDisc {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = testid;
  Object.assign(button.style, GLASS_STYLE, BUTTON_STYLE, {
    position: 'absolute',
    left: `${-DISC_PX / 2}px`,
    top: `${-DISC_PX / 2}px`,
    width: `${DISC_PX}px`,
    height: `${DISC_PX}px`,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '2px',
    borderRadius: '50%',
    font: `600 13px/1 ${HUD_FONT}`,
    pointerEvents: 'auto',
  } satisfies Partial<CSSStyleDeclaration>);
  button.innerHTML = icon(power.icon, 26);
  const name = document.createElement('span');
  name.textContent = power.name;
  const cost = document.createElement('span');
  Object.assign(cost.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
  } satisfies Partial<CSSStyleDeclaration>);
  const flame = document.createElement('span');
  flame.innerHTML = icon('faith', 11);
  const price = document.createElement('span');
  cost.append(flame, price);
  button.append(name, cost);
  button.addEventListener('click', onChoose);
  return {
    button,
    show({ cost: faith, isAffordable, isCalled }, { isLit, isBarred }) {
      const can = isAffordable && !isBarred;
      button.style.background = isLit ? power.color : 'rgba(17, 20, 34, 0.94)';
      button.style.color = isLit ? ON_COLOR : can ? power.color : '#8f94a8';
      button.style.boxShadow = isCalled && !isBarred ? CALLED_SHADOW : GLASS_STYLE.boxShadow;
      price.textContent = isBarred ? 'not here' : formatFaith(faith);
      flame.style.display = isBarred ? 'none' : 'block';
      cost.style.color = isLit ? ON_COLOR : can ? '#e8eaf6' : '#ff8a7a';
      const why = isBarred ? ', not here' : isAffordable ? '' : ', not enough faith';
      const help = isCalled && !isBarred ? ', would help' : '';
      button.setAttribute('aria-label', `${power.name}, ${formatFaith(faith)} faith${why}${help}`);
    },
    moveTo({ x, y }, isNew) {
      button.style.transform = `translate(${x}px, ${y}px)`;
      if (!isNew || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
      return button.animate(
        [
          { transform: 'translate(0, 0) scale(0.4)', opacity: 0 },
          { transform: button.style.transform, opacity: 1 },
        ],
        { duration: OUT_MS, easing: 'ease-out' },
      );
    },
  };
}
