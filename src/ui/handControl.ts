/**
 * The hand (M5-54), in the corner under the right thumb: a tap fans out the powers around it. With a
 * power on it wears that power's sign and colour, and beside it stands the way to put it away. Thin
 * DOM of `HandFlow`; written only when something changed.
 */

import { DISC_PX, fanPlaces } from './fanLayout';
import { formatFaith } from './faithFormat';
import { BOTTOM_ROW_PX, BUTTON_STYLE, GLASS_STYLE, HUD_FONT, ON_COLOR, createShield } from './hud';
import { icon } from './icons';
import { POWERS, type PowerId, type PowerOffer } from './powers';

export interface HandControl {
  /** `offers`: the powers of the open fan, null while it is closed; `active`: the one that is on. */
  update(visible: boolean, offers: readonly PowerOffer[] | null, active: PowerId | null): void;
  dispose(): void;
}

export interface HandControlOptions {
  readonly onPress: () => void;
  readonly onChoose: (power: PowerId) => void;
  readonly onPutAway: () => void;
  /** The player touched something else while the fan was open. */
  readonly onClose: () => void;
}

/** How long the powers take to come out of the hand (ms). */
const FAN_MS = 160;
/** Darkens the world around the fan. */
const SHADE = 'radial-gradient(circle at 100% 100%, rgba(5, 6, 12, 0.6) 25%, transparent 420px)';

export function createHandControl(options: HandControlOptions, corner: HTMLElement): HandControl {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Powers');
  root.dataset['testid'] = 'powers';
  Object.assign(root.style, GLASS_STYLE, {
    position: 'relative',
    height: `${BOTTOM_ROW_PX}px`,
    borderRadius: `${BOTTOM_ROW_PX / 2}px`,
    pointerEvents: 'auto',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const away = document.createElement('button');
  away.type = 'button';
  away.dataset['testid'] = 'power-away';
  Object.assign(away.style, BUTTON_STYLE, {
    display: 'none',
    alignItems: 'center',
    gap: '7px',
    height: '100%',
    padding: '0 10px 0 16px',
    borderRadius: `${BOTTOM_ROW_PX / 2}px 0 0 ${BOTTOM_ROW_PX / 2}px`,
    font: `600 15px/1 ${HUD_FONT}`,
  } satisfies Partial<CSSStyleDeclaration>);
  const awayName = document.createElement('span');
  away.innerHTML = icon('close', 18);
  away.append(awayName);
  away.addEventListener('click', options.onPutAway);

  const hand = document.createElement('button');
  hand.type = 'button';
  hand.dataset['testid'] = 'hand';
  hand.setAttribute('aria-expanded', 'false');
  Object.assign(hand.style, BUTTON_STYLE, {
    display: 'grid',
    placeItems: 'center',
    width: `${BOTTOM_ROW_PX}px`,
    height: `${BOTTOM_ROW_PX}px`,
    borderRadius: '50%',
  } satisfies Partial<CSSStyleDeclaration>);
  hand.addEventListener('click', options.onPress);

  const fan = document.createElement('div');
  fan.id = 'power-fan';
  hand.setAttribute('aria-controls', fan.id);
  fan.dataset['testid'] = 'power-fan';
  // The point the powers stand around: that far from the edges the outer ones have their room.
  Object.assign(fan.style, {
    position: 'absolute',
    right: `${DISC_PX / 2}px`,
    bottom: `${DISC_PX / 2}px`,
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  root.append(away, hand, fan);
  corner.append(root);

  const shield = createShield({
    inside: [root],
    shade: SHADE,
    onClose: (byKey) => {
      options.onClose();
      if (byKey) hand.focus();
    },
  });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && shownActive !== null) options.onPutAway();
  };
  window.addEventListener('keydown', onKey);

  /** The powers of the open fan. */
  let discs: { button: HTMLButtonElement; cost: HTMLElement; price: HTMLElement }[] = [];
  const createDisc = ({ power }: PowerOffer): (typeof discs)[number] => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset['testid'] = `power-${power.id}`;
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
    cost.innerHTML = icon('faith', 11);
    const price = document.createElement('span');
    cost.append(price);
    button.append(name, cost);
    button.addEventListener('click', () => options.onChoose(power.id));
    return { button, cost, price };
  };

  /** What the open fan was drawn from. */
  let shownFan = '';
  const showFan = (offers: readonly PowerOffer[]): void => {
    const key = offers.map((o) => `${o.power.id} ${o.cost} ${o.isAffordable}`).join();
    if (key === shownFan) return;
    const isNew = discs.length !== offers.length;
    shownFan = key;
    if (isNew) {
      discs = offers.map(createDisc);
      fan.replaceChildren(...discs.map((d) => d.button));
    }
    const places = fanPlaces(offers.length);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const [i, { power, cost, isAffordable }] of offers.entries()) {
      const disc = discs[i];
      const at = places[i];
      if (!disc || !at) continue;
      const { button } = disc;
      const isOn = power.id === shownActive;
      button.style.transform = `translate(${at.x}px, ${at.y}px)`;
      button.style.background = isOn ? power.color : 'rgba(17, 20, 34, 0.94)';
      button.style.color = isOn ? ON_COLOR : isAffordable ? power.color : '#8f94a8';
      button.setAttribute('aria-pressed', String(isOn));
      button.setAttribute(
        'aria-label',
        `${power.name}, ${formatFaith(cost)} faith${isAffordable ? '' : ', not enough faith'}`,
      );
      disc.price.textContent = formatFaith(cost);
      disc.cost.style.color = isOn ? ON_COLOR : isAffordable ? '#e8eaf6' : '#ff8a7a';
      if (isNew && !still) {
        button.animate(
          [
            { transform: 'translate(0, 0) scale(0.4)', opacity: 0 },
            { transform: button.style.transform, opacity: 1 },
          ],
          { duration: FAN_MS, easing: 'ease-out' },
        );
      }
    }
  };
  const hideFan = (): void => {
    // Whoever chose with the keyboard goes on from the hand.
    if (fan.contains(document.activeElement)) hand.focus();
    fan.replaceChildren();
    discs = [];
    shownFan = '';
  };

  let shownVisible = false;
  let isFanOpen = false;
  let shownActive: PowerId | null = null;
  const showHand = (): void => {
    // Around the open fan it only closes it.
    const power = isFanOpen ? undefined : POWERS.find((p) => p.id === shownActive);
    hand.innerHTML = isFanOpen ? icon('close', 28) : icon(power?.icon ?? 'hand', 34);
    hand.style.background = power?.color ?? 'transparent';
    hand.style.color = power ? ON_COLOR : 'inherit';
    hand.setAttribute(
      'aria-label',
      isFanOpen ? 'Close powers' : power ? `Powers: ${power.name} is on` : 'Powers',
    );
    // Whoever put it away with the keyboard goes on from the hand.
    if (!power && document.activeElement === away) hand.focus();
    away.style.display = power ? 'flex' : 'none';
    awayName.textContent = power?.name ?? '';
    away.setAttribute('aria-label', `Put ${power?.name ?? ''} away`);
  };
  showHand();
  return {
    update(visible, offers, active) {
      if (visible !== shownVisible) {
        shownVisible = visible;
        root.style.display = visible ? 'flex' : 'none';
      }
      const open = visible && offers !== null;
      const turned = open !== isFanOpen;
      if (turned || active !== shownActive) {
        isFanOpen = open;
        shownActive = active;
        showHand();
      }
      if (turned) {
        fan.style.display = open ? 'block' : 'none';
        hand.setAttribute('aria-expanded', String(open));
        shield.set(open);
        if (!open) hideFan();
      }
      if (open) showFan(offers);
    },
    dispose() {
      window.removeEventListener('keydown', onKey);
      shield.dispose();
      root.remove();
    },
  };
}
