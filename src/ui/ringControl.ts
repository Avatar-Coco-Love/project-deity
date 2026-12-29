/**
 * The ring of powers around a held place (M5-55). Thin DOM of `RingFlow`; written only when something
 * changed.
 */

import type { Area, Point } from './fanLayout';
import { CARD_BOTTOM_PX, RING_Z, createShield } from './hud';
import { type PowerDisc, createPowerDisc } from './powerDisc';
import type { PowerId } from './powers';
import type { RingItem } from './ringFlow';

/** The powers keep this far from the edges of the safe area, and below the faith they cost (px). */
const EDGE_PX = 8;
const TOP_PX = 58;

/** Darkens the world around the place, not the place itself: its mark must be seen. */
const shadeAround = ({ x, y }: Point): string =>
  `radial-gradient(circle at ${Math.round(x)}px ${Math.round(y)}px, ` +
  'transparent 36px, rgba(5, 6, 12, 0.42) 96px)';

export interface RingControl {
  /** Where the powers may stand: clear of the bottom row, or if there is no room on it. */
  readonly areas: readonly Area[];
  /** `at`: the held place on the page. Null: the ring is closed. */
  update(at: Point | null, items: readonly RingItem[] | null): void;
  dispose(): void;
}

export interface RingControlOptions {
  readonly onChoose: (power: PowerId) => void;
  /** The player touched something else, turned the phone, or pressed Escape. */
  readonly onClose: () => void;
  /** The ring closed under the keyboard. */
  readonly onFocusLost: () => void;
}

export function createRingControl(
  options: RingControlOptions,
  parent: HTMLElement = document.body,
): RingControl {
  /** As large as the area the powers may stand in. */
  const root = document.createElement('div');
  const from = (side: string, px: number): string =>
    `calc(env(safe-area-inset-${side}, 0px) + ${px}px)`;
  Object.assign(root.style, {
    position: 'fixed',
    left: from('left', EDGE_PX),
    right: from('right', EDGE_PX),
    top: from('top', TOP_PX),
    bottom: from('bottom', EDGE_PX),
    zIndex: RING_Z,
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  /** The held place; the powers stand around it. */
  const middle = document.createElement('div');
  middle.setAttribute('role', 'group');
  middle.setAttribute('aria-label', 'Powers for this place');
  middle.tabIndex = -1;
  middle.dataset['testid'] = 'power-ring';
  Object.assign(middle.style, {
    position: 'absolute',
    display: 'none',
    outline: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  root.append(middle);
  parent.append(root);

  const shield = createShield({ inside: [middle], onClose: options.onClose }, parent);
  const onResize = (): void => {
    // The place is somewhere else on the page now.
    if (isOpen) options.onClose();
  };
  window.addEventListener('resize', onResize);

  let isOpen = false;
  let discs: PowerDisc[] = [];
  let shown = '';
  return {
    get areas() {
      const { left, top, right, bottom } = root.getBoundingClientRect();
      const whole = { left, top, right, bottom };
      return [{ ...whole, bottom: bottom + EDGE_PX - CARD_BOTTOM_PX }, whole];
    },
    update(at, items) {
      const key =
        at && items
          ? items
              .map(
                ({ offer: o, isOver }) =>
                  `${o.power.id} ${o.cost} ${o.isAffordable} ${o.isCalled} ${isOver}`,
              )
              .concat(`${at.x} ${at.y}`)
              .join()
          : '';
      if (key === shown) return;
      shown = key;
      const isNew = !isOpen;
      isOpen = key !== '';
      if (!isOpen || !at || !items) {
        if (middle.contains(document.activeElement as Node | null)) options.onFocusLost();
        middle.style.display = 'none';
        middle.replaceChildren();
        discs = [];
        shield.set(false);
        return;
      }
      if (isNew) {
        const { left, top } = root.getBoundingClientRect();
        middle.style.left = `${at.x - left}px`;
        middle.style.top = `${at.y - top}px`;
        middle.style.display = 'block';
        discs = items.map(({ offer }) =>
          createPowerDisc(offer, `ring-${offer.power.id}`, () => options.onChoose(offer.power.id)),
        );
        middle.replaceChildren(...discs.map((d) => d.button));
        shield.set(true, shadeAround(at));
        // From here the Tab key goes to the powers.
        middle.focus({ preventScroll: true });
      }
      for (const [i, { offer, at: from, isBarred, isOver }] of items.entries()) {
        const disc = discs[i];
        if (!disc) continue;
        disc.show(offer, { isLit: isOver, isBarred });
        disc.button.style.scale = isOver ? '1.14' : '1';
        if (!isNew) continue;
        // They come from under the finger: nobody means one that has not arrived.
        const way = disc.moveTo(from, true);
        if (!way) continue;
        disc.button.style.pointerEvents = 'none';
        way.onfinish = () => {
          disc.button.style.pointerEvents = 'auto';
        };
      }
    },
    dispose() {
      window.removeEventListener('resize', onResize);
      shield.dispose();
      root.remove();
    },
  };
}
