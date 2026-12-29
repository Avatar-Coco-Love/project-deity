/**
 * Points at what the guidance speaks of (M5-45), or at whom the open card is about (M5-09): a mark over
 * it in the world, or while it is out of view an arrow at the edge of the screen, which leads there
 * with a tap. `pointAt` is pure and
 * tested; the DOM is thin and written only when something moved.
 */

import type { ScreenPlace } from '../render/onScreen';
import type { Area, Point } from './fanLayout';
import { BUTTON_STYLE, CARD_BOTTOM_PX, GLASS_STYLE, GOLD } from './hud';

/** The arrow is this large (CSS px). */
export const ARROW_PX = 44;
/**
 * The mark and the middle of the arrow keep inside the safe area by this much (CSS px): below the faith
 * and the menu, over the bottom row.
 */
export const POINTER_INSETS = {
  left: 30,
  right: 30,
  top: 86,
  bottom: CARD_BOTTOM_PX + 26,
} as const;
/** The card with the line and the room around it, bottom left in that area: three rows of text. */
export const LINE_ROOM = { width: 380, height: 92 } as const;
/** What of that area is covered, from its bottom left. */
export interface Room {
  readonly width: number;
  readonly height: number;
  /** An arrow goes beside it, not above. */
  readonly isAside?: true;
}

/**
 * What the card of a person covers (M5-09; sizes as in `personPanel.ts`); null: all there is, as the
 * full sheet does on a phone held upright. From the left inset on, so that an arrow just clears it.
 */
export function cardRoom(isFull: boolean, width: number, height: number): Room | null {
  const small = Math.max(0.38 * height, Math.min(280, height - CARD_BOTTOM_PX - 64));
  if (width <= 600) return isFull ? null : { width, height: small };
  return isFull
    ? { width: 444, height: Infinity, isAside: true }
    : { width: 384, height: small, isAside: true };
}

/** Whoever is shown stands so far over the card, and has so much room beside it (CSS px). */
const STAND_PX = 26;

/**
 * Where the camera shows whom the small card is about (-1 to 1, right and up); null: in the middle,
 * where the card leaves them in view.
 */
export function clearSpot(width: number, height: number): Point | null {
  const room = cardRoom(false, width, height);
  if (!room) return null;
  if (room.isAside) {
    const edge = POINTER_INSETS.left - ARROW_PX / 2 + room.width;
    return width / 2 >= edge + STAND_PX ? null : { x: edge / width, y: 0 };
  }
  const feet = height - CARD_BOTTOM_PX - room.height - STAND_PX;
  return feet >= height / 2 - STAND_PX ? null : { x: 0, y: 1 - (2 * feet) / height };
}

/** So far over the head of a person, clear of the drop of a prayer (CSS px). */
const OVER_PERSON_PX = 34;
/** Smaller moves are not worth a repaint (CSS px). */
const STEP_PX = 0.5;

/** Where to draw: over the place, or an arrow that points `turn` radians clockwise from the right. */
export type Pointing =
  | { readonly kind: 'mark'; readonly x: number; readonly y: number }
  | { readonly kind: 'arrow'; readonly x: number; readonly y: number; readonly turn: number };

/** `area`: what the controls leave free ({@link POINTER_INSETS}). */
export function pointAt(
  place: Readonly<ScreenPlace>,
  area: Area,
  width: number,
  height: number,
  room: Room = LINE_ROOM,
): Pointing {
  const { x, y, dx, dy, isInSight } = place;
  // A low window has hardly any height left.
  const over = Math.max(area.top, area.bottom - room.height);
  const beside = area.left + room.width;
  const isUnderLine = (at: Point): boolean =>
    at.x < beside && (over > area.top ? at.y > over : room.isAside === true);
  const isIn = x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
  if (isInSight && isIn && !isUnderLine(place)) return { kind: 'mark', x, y };
  const middle = { x: width / 2, y: height / 2 };
  let at = edgeOf(area, middle, place);
  if (isUnderLine(at)) {
    const free = room.isAside ? { ...area, left: beside } : { ...area, bottom: over };
    at = edgeOf(free, middle, place);
  }
  // A place near the edge is looked at from where the arrow stands.
  const turn = isInSight ? Math.atan2(y - at.y, x - at.x) : Math.atan2(dy, dx);
  return { kind: 'arrow', ...at, turn };
}

/** From `middle` that way, as far as the area goes. */
function edgeOf(area: Area, middle: Point, { dx, dy }: { dx: number; dy: number }): Point {
  const x = Math.min(area.right, Math.max(area.left, middle.x));
  const y = Math.min(area.bottom, Math.max(area.top, middle.y));
  const toX = dx > 0 ? (area.right - x) / dx : dx < 0 ? (area.left - x) / dx : Infinity;
  const toY = dy > 0 ? (area.bottom - y) / dy : dy < 0 ? (area.top - y) / dy : Infinity;
  const way = Math.min(toX, toY);
  return { x: x + dx * way, y: y + dy * way };
}

export interface Pointer {
  /** `place`: null hides it. */
  /** `room`: what is covered. Default: {@link LINE_ROOM}. */
  update(place: Readonly<ScreenPlace> | null, isPerson: boolean, room?: Room): void;
  dispose(): void;
}

export interface PointerLook {
  /** For the test ids of the mark and the arrow. */
  readonly name: string;
  /** What the arrow says to who cannot see it. */
  readonly label: string;
  readonly color: string;
  /** It asks for something to be done: it moves. */
  readonly isCalling: boolean;
}
const GUIDE_LOOK: PointerLook = {
  name: 'guide',
  label: 'Go to what the hint speaks of',
  color: GOLD,
  isCalling: true,
};
/** Of whoever a card is about: a quiet, pale mark. */
export const CARD_LOOK: PointerLook = {
  name: 'card',
  label: 'Go to whom the card is about',
  color: '#e8eaf6',
  isCalling: false,
};

export function createPointer(
  /** The arrow was tapped. */
  onGo: () => void,
  parent: HTMLElement = document.body,
  look: PointerLook = GUIDE_LOOK,
): Pointer {
  const moving: Partial<CSSStyleDeclaration> = {
    position: 'fixed',
    left: '0',
    top: '0',
    display: 'none',
    willChange: 'transform',
    // Over the world, under every control and card.
    zIndex: '17',
  };
  const mark = document.createElement('div');
  mark.dataset['testid'] = `${look.name}-mark`;
  mark.setAttribute('aria-hidden', 'true');
  Object.assign(mark.style, moving, { pointerEvents: 'none' });
  // The point of the sign is at the place.
  mark.innerHTML =
    '<svg viewBox="-16 -34 32 36" width="32" height="36" ' +
    'style="display:block;position:absolute;left:-16px;top:-34px;overflow:visible">' +
    `<path d="M0 0-12-15H-5V-31H5V-15H12Z" fill="${look.color}" stroke="#10131f" stroke-width="2.5" ` +
    'stroke-linejoin="round"/></svg>';
  const sign = mark.firstElementChild;
  const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (sign && look.isCalling && !isCalm) {
    sign.animate([{ transform: 'translateY(-7px)' }, { transform: 'translateY(0)' }], {
      duration: 650,
      easing: 'ease-in-out',
      direction: 'alternate',
      iterations: Infinity,
    });
  }

  const arrow = document.createElement('button');
  arrow.type = 'button';
  arrow.dataset['testid'] = `${look.name}-arrow`;
  arrow.setAttribute('aria-label', look.label);
  Object.assign(arrow.style, BUTTON_STYLE, GLASS_STYLE, moving, {
    width: `${ARROW_PX}px`,
    height: `${ARROW_PX}px`,
    margin: `${-ARROW_PX / 2}px 0 0 ${-ARROW_PX / 2}px`,
    borderRadius: '50%',
    boxShadow: `0 0 0 2px ${look.color}, 0 4px 16px rgba(0, 0, 0, 0.4)`,
  } satisfies Partial<CSSStyleDeclaration>);
  arrow.innerHTML =
    `<svg viewBox="-22 -22 44 44" width="${ARROW_PX}" height="${ARROW_PX}" aria-hidden="true" ` +
    `style="display:block"><path d="M13 0-6-10-2 0-6 10Z" fill="${look.color}"/></svg>`;
  arrow.addEventListener('click', onGo);

  /** As large as the area it may stand in; measured only when the window changes. */
  const frame = document.createElement('div');
  const inset = (side: 'left' | 'right' | 'top' | 'bottom'): string =>
    `calc(env(safe-area-inset-${side}, 0px) + ${POINTER_INSETS[side]}px)`;
  Object.assign(frame.style, {
    position: 'fixed',
    left: inset('left'),
    right: inset('right'),
    top: inset('top'),
    bottom: inset('bottom'),
    visibility: 'hidden',
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(frame, mark, arrow);
  let area: Area | null = null;
  const onResize = (): void => {
    area = null;
  };
  window.addEventListener('resize', onResize);

  let shown: Pointing | null = null;
  const show = (next: Pointing | null): void => {
    const before = shown;
    if (
      next !== null &&
      next.kind === before?.kind &&
      Math.abs(next.x - before.x) < STEP_PX &&
      Math.abs(next.y - before.y) < STEP_PX &&
      (next.kind === 'mark' || before.kind === 'mark' || Math.abs(next.turn - before.turn) < 0.01)
    ) {
      return;
    }
    if (next?.kind !== before?.kind) {
      mark.style.display = next?.kind === 'mark' ? 'block' : 'none';
      arrow.style.display = next?.kind === 'arrow' ? 'block' : 'none';
    }
    shown = next;
    if (!next) return;
    const to = `translate(${next.x.toFixed(1)}px, ${next.y.toFixed(1)}px)`;
    if (next.kind === 'mark') mark.style.transform = to;
    else arrow.style.transform = `${to} rotate(${next.turn.toFixed(3)}rad)`;
  };
  return {
    update(place, isPerson, room) {
      if (!place) {
        if (shown) show(null);
        return;
      }
      if (!area) {
        const { left, top, right, bottom } = frame.getBoundingClientRect();
        // A low window: a line across its middle is left.
        area = { left, top, right, bottom: Math.max(top, bottom) };
      }
      const next = pointAt(place, area, window.innerWidth, window.innerHeight, room);
      const up = isPerson && next.kind === 'mark' ? OVER_PERSON_PX : 0;
      show(up > 0 ? { ...next, y: next.y - up } : next);
    },
    dispose() {
      window.removeEventListener('resize', onResize);
      frame.remove();
      mark.remove();
      arrow.remove();
    },
  };
}
