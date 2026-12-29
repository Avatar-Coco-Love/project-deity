/**
 * What the controls at the edges of the screen share (M5-54): where they stand, how they look, and
 * what keeps touches that are meant for them from the world.
 */

import { TAP } from '../render/cameraFeel';

/** Distance of the controls from the safe area (CSS px). */
const EDGE_PX = 10;
/** Height of the bottom row: the clock on the left, the compass and the hand on the right. */
export const BOTTOM_ROW_PX = 60;
/** Cards stand this far above the safe area: over the bottom row, never on it. */
export const CARD_BOTTOM_PX = EDGE_PX + BOTTOM_ROW_PX + 8;

/** CSS distances from the edges of the screen, inside the notch and the home bar. */
export const FROM_EDGE = {
  left: `calc(env(safe-area-inset-left, 0px) + ${EDGE_PX}px)`,
  right: `calc(env(safe-area-inset-right, 0px) + ${EDGE_PX}px)`,
  top: `calc(env(safe-area-inset-top, 0px) + ${EDGE_PX}px)`,
  bottom: `calc(env(safe-area-inset-bottom, 0px) + ${EDGE_PX}px)`,
} as const;

/** Over the cards (20, 21), so that what a control opens lies on top; under the menu's page (35). */
const CONTROLS_Z = '25';
/** The ring around a held place: over everything but the menu's page. */
export const RING_Z = '33';
/** Over the world and under every control and card. */
const SHIELD_Z = '18';

export const HUD_FONT = 'system-ui, -apple-system, sans-serif';
export const GOLD = '#ffc35a';
/** Text on gold and on the colours of the powers. */
export const ON_COLOR = '#10131f';

/** The look of a control. */
export const GLASS_STYLE = {
  background: 'rgba(11, 13, 23, 0.78)',
  color: '#e8eaf6',
  // The bright line keeps its edge at night, the shadow by day.
  boxShadow: '0 0 0 1px rgba(232, 234, 246, 0.16), 0 4px 16px rgba(0, 0, 0, 0.3)',
  userSelect: 'none',
  touchAction: 'manipulation',
} as const satisfies Partial<CSSStyleDeclaration>;

/** Around a control that would help now (M5-45), over the shadow of {@link GLASS_STYLE}. */
export const CALLED_SHADOW = `0 0 0 3px ${GOLD}, 0 0 18px 5px rgba(255, 195, 90, 0.6)`;

/** The look of what a control opens. */
export const POPOVER_STYLE = {
  ...GLASS_STYLE,
  position: 'absolute',
  boxSizing: 'border-box',
  borderRadius: '12px',
  background: 'rgba(11, 13, 23, 0.92)',
  display: 'none',
} as const satisfies Partial<CSSStyleDeclaration>;

/** A bare button: size, colours and place are the caller's. */
export const BUTTON_STYLE = {
  padding: '0',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  touchAction: 'manipulation',
} as const satisfies Partial<CSSStyleDeclaration>;

/** One end of the bottom row; its controls stand in it side by side. */
export function createBottomCorner(
  side: 'left' | 'right',
  parent: HTMLElement = document.body,
): HTMLElement {
  const corner = document.createElement('div');
  Object.assign(corner.style, {
    position: 'fixed',
    [side]: FROM_EDGE[side],
    bottom: FROM_EDGE.bottom,
    height: `${BOTTOM_ROW_PX}px`,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    zIndex: CONTROLS_Z,
    // Between the controls the world takes the touch.
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(corner);
  return corner;
}

/** The shields that are on, the last one opened on top. */
const opened: object[] = [];

/** Something open lies over the world: a finger that is still down on it from before means nothing. */
export const isWorldCovered = (): boolean => opened.length > 0;

export interface Shield {
  /** `shade`: another one for this time. */
  set(on: boolean, shade?: string): void;
  dispose(): void;
}

/**
 * Closes what is open when the player touches anything else, or presses Escape: one Escape closes
 * only what was opened last. Other controls and cards still take that touch; the world does not: it
 * would open a card, or shape the land.
 */
export function createShield(
  options: {
    /** What is open and the button that opens it. */
    readonly inside: readonly HTMLElement[];
    readonly onClose: (byKey: boolean) => void;
    /** CSS background over the world while it is open. */
    readonly shade?: string;
  },
  parent: HTMLElement = document.body,
): Shield {
  const shield = document.createElement('div');
  shield.dataset['testid'] = 'shield';
  Object.assign(shield.style, {
    position: 'fixed',
    inset: '0',
    zIndex: SHIELD_Z,
    display: 'none',
    touchAction: 'none',
    background: options.shade ?? 'transparent',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(shield);

  let on = false;
  /**
   * Fingers that came down on the shield. It stays until they are gone, as all they do is its; the
   * second tap of a double tap is kept off by {@link guardWorld}.
   */
  const fingers = new Set<number>();
  const show = (): void => {
    shield.style.display = on || fingers.size > 0 ? 'block' : 'none';
    shield.style.opacity = on ? '1' : '0';
  };
  const onDown = (e: PointerEvent): void => {
    if (e.target === shield) fingers.add(e.pointerId);
    if (on && !options.inside.some((el) => el.contains(e.target as Node))) options.onClose(false);
  };
  const onUp = (e: PointerEvent): void => {
    if (fingers.delete(e.pointerId)) show();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!on || e.key !== 'Escape' || opened.at(-1) !== options) return;
    // Nor do the shields under it hear of it.
    e.stopImmediatePropagation();
    options.onClose(true);
  };
  // No `click` after a touch: it would land on what is there when the shield is gone.
  const onTouchEnd = (e: Event): void => {
    if (e.cancelable) e.preventDefault();
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('keydown', onKey, true);
  shield.addEventListener('touchend', onTouchEnd, { passive: false });
  return {
    set(next, shade) {
      if (next === on) return;
      on = next;
      if (next) opened.push(options);
      else opened.splice(opened.indexOf(options), 1);
      if (shade !== undefined) shield.style.background = shade;
      show();
    },
    dispose() {
      if (on) opened.splice(opened.indexOf(options), 1);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      shield.remove();
    },
  };
}

/**
 * Keeps the second tap of a double tap on a control from the world: what was tapped may be gone by
 * then, and with Raise on it would cost faith. Only a press as near and as soon after as a double tap
 * is ignored (`TAP`), so whoever goes on elsewhere, or a moment later, notices nothing. If a second
 * finger joins, two are meant and the world gets both. `isOnControl`: a finger lifted from the world
 * now is on a control all the same, to which it slid (the ring, M5-55).
 */
export function guardWorld(
  world: HTMLElement,
  isOnControl: () => boolean = () => false,
): { dispose(): void } {
  /** Where and when a finger last left something that is not the world. */
  let last: { readonly t: number; readonly x: number; readonly y: number } | null = null;
  /** Ignored fingers that are still down, and where. */
  const ignored = new Map<number, PointerEvent>();
  let isReplaying = false;
  const replay = (e: PointerEvent): void => {
    const { pointerId, pointerType, isPrimary, clientX, clientY } = e;
    world.dispatchEvent(
      new PointerEvent('pointerdown', {
        ...{ pointerId, pointerType, isPrimary, clientX, clientY },
        ...{ button: 0, buttons: 1, bubbles: true, cancelable: true },
      }),
    );
  };
  const onDown = (e: PointerEvent): void => {
    if (isReplaying || e.target !== world) return;
    if (ignored.size > 0) {
      isReplaying = true;
      for (const finger of ignored.values()) replay(finger);
      isReplaying = false;
      ignored.clear();
      return;
    }
    const isSecond =
      last !== null &&
      e.timeStamp - last.t <= TAP.doubleMs &&
      Math.hypot(e.clientX - last.x, e.clientY - last.y) <= TAP.doublePx;
    if (!isSecond) return;
    ignored.set(e.pointerId, e);
    e.stopPropagation();
  };
  const onMove = (e: PointerEvent): void => {
    if (ignored.has(e.pointerId)) ignored.set(e.pointerId, e);
  };
  const onUp = (e: PointerEvent): void => {
    ignored.delete(e.pointerId);
    last =
      e.target === world && !isOnControl() ? null : { t: e.timeStamp, x: e.clientX, y: e.clientY };
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  return {
    dispose() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    },
  };
}

/**
 * Keeps the second tap of a double tap from a button that was not there for the first: the question
 * the first one asked, the button under a page it closed (M5-55). Such a click is dropped; twice on
 * the same button counts twice. Judged as by {@link guardWorld}, by the time stamps of the events.
 */
export function guardClicks(): { dispose(): void } {
  interface Press {
    /** When it came down and was lifted, and where. */
    readonly from: number;
    readonly t: number;
    readonly x: number;
    readonly y: number;
    /** The control it came down on, or the world. */
    readonly on: EventTarget | null;
  }
  const controlAt = (e: Event): EventTarget | null =>
    (e.target as Element | null)?.closest?.('button, select') ?? e.target;
  const down = new Map<number, Pick<Press, 'from' | 'on'>>();
  /** The last ones, as clicks may come after the next press. */
  const presses: Press[] = [];
  const onDown = (e: PointerEvent): void =>
    void down.set(e.pointerId, { from: e.timeStamp, on: controlAt(e) });
  const onUp = (e: PointerEvent): void => {
    const start = down.get(e.pointerId);
    down.delete(e.pointerId);
    if (!start) return;
    presses.push({ ...start, t: e.timeStamp, x: e.clientX, y: e.clientY });
    if (presses.length > 4) presses.shift();
  };
  const onClick = (e: MouseEvent): void => {
    // By the keyboard.
    if (e.detail === 0) return;
    // The last of them is its own press.
    const [first, own] = presses.filter(({ t }) => t <= e.timeStamp).slice(-2);
    if (!first || !own || first.on === controlAt(e)) return;
    const isSecond =
      own.from - first.t <= TAP.doubleMs &&
      Math.hypot(e.clientX - first.x, e.clientY - first.y) <= TAP.doublePx;
    if (!isSecond) return;
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('click', onClick, true);
  return {
    dispose() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('click', onClick, true);
    },
  };
}
