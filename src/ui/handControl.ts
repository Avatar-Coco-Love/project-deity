/**
 * The hand (M5-54), in the corner under the right thumb: a tap fans out the powers around it. With a
 * power on it wears that power's sign and colour, and beside it stands the way to put it away. Thin
 * DOM of `HandFlow`; written only when something changed.
 */

import { DISC_PX, fanPlaces } from './fanLayout';
import {
  BOTTOM_ROW_PX,
  BUTTON_STYLE,
  CALLED_SHADOW,
  GLASS_STYLE,
  HUD_FONT,
  ON_COLOR,
  createShield,
} from './hud';
import { icon } from './icons';
import { type PowerDisc, createPowerDisc } from './powerDisc';
import { POWERS, type PowerId, type PowerOffer } from './powers';

export interface HandControl {
  /** `offers`: the powers of the open fan, null while it is closed; `active`: the one that is on. */
  update(
    visible: boolean,
    offers: readonly PowerOffer[] | null,
    active: PowerId | null,
    /** The hand holds something that would help now (M5-45). */
    isCalled?: boolean,
  ): void;
  /** Whoever chose a power elsewhere with the keyboard goes on from here. */
  focus(): void;
  dispose(): void;
}

export interface HandControlOptions {
  readonly onPress: () => void;
  readonly onChoose: (power: PowerId) => void;
  readonly onPutAway: () => void;
  /** The player touched something else while the fan was open. */
  readonly onClose: () => void;
}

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
    gap: '6px',
    height: '100%',
    padding: '0 8px 0 12px',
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
  let discs: PowerDisc[] = [];

  /** What the open fan was drawn from. */
  let shownFan = '';
  const showFan = (offers: readonly PowerOffer[]): void => {
    const key = offers.map((o) => `${o.power.id} ${o.cost} ${o.isAffordable} ${o.isCalled}`).join();
    if (key === shownFan) return;
    const isNew = discs.length !== offers.length;
    shownFan = key;
    if (isNew) {
      discs = offers.map((o) =>
        createPowerDisc(o, `power-${o.power.id}`, () => options.onChoose(o.power.id)),
      );
      fan.replaceChildren(...discs.map((d) => d.button));
    }
    const places = fanPlaces(offers.length);
    for (const [i, offer] of offers.entries()) {
      const at = places[i];
      const isLit = offer.power.id === shownActive;
      discs[i]?.show(offer, { isLit, isBarred: false });
      discs[i]?.button.setAttribute('aria-pressed', String(isLit));
      if (at) discs[i]?.moveTo(at, isNew);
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
  let shownCalled = false;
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
    update(visible, offers, active, isCalled = false) {
      if (visible !== shownVisible) {
        shownVisible = visible;
        root.style.display = visible ? 'flex' : 'none';
      }
      const open = visible && offers !== null;
      // The open fan shows which it is, and a power that is on is seen as it is.
      const calls = isCalled && !open && active === null;
      if (calls !== shownCalled) {
        shownCalled = calls;
        root.style.boxShadow = calls ? CALLED_SHADOW : GLASS_STYLE.boxShadow;
      }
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
    focus: () => hand.focus(),
    dispose() {
      window.removeEventListener('keydown', onKey);
      shield.dispose();
      root.remove();
    },
  };
}
