/**
 * What the controls at the edges of the screen share (M5-54): where they stand, how they look, and
 * the shield that keeps a tap beside something open from the world.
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

/** Over the cards (20, 21), so that what a control opens lies on top; under the menu (32). */
const CONTROLS_Z = '25';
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

export interface Shield {
  set(on: boolean): void;
  dispose(): void;
}

/**
 * Closes what is open when the player touches anything else, or presses Escape. Other controls and
 * cards still take that touch; the world does not: it would open a card, or shape the land.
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
  /** Fingers that came down on the shield. It stays until they are gone, as all they do is its. */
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
    if (!fingers.delete(e.pointerId) || fingers.size > 0) return;
    // A mouse still has its click to come; and the second tap of a double tap is no first one.
    window.setTimeout(show, TAP.doubleMs);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!on || e.key !== 'Escape') return;
    e.stopPropagation();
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
    set(next) {
      if (next === on) return;
      on = next;
      show();
    },
    dispose() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      shield.remove();
    },
  };
}
