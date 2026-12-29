/**
 * What the player sees of the hand on somebody (M5-58): a ring and the name on whom the finger rests,
 * their name over them while they are carried, and the place to let go on that puts them back. Thin DOM,
 * written only when something changed.
 */

import type { Point } from './fanLayout';
import { GLASS_STYLE, GOLD } from './hud';
import { LIFT } from './liftFlow';

export interface LiftMarkView {
  readonly name: string;
  /** Their middle on the page; null: out of view. */
  readonly at: Point | null;
  /** They are in the hand; else the finger only rests on them. */
  readonly isCarried: boolean;
  readonly isOverCancel: boolean;
  /** To let go brings home whoever was lost. */
  readonly isHome: boolean;
}

export interface LiftMark {
  /** The middle of the place that puts them back, on the page. */
  readonly cancel: Point;
  update(view: LiftMarkView | null): void;
  dispose(): void;
}

/** Half the ring around whom the finger rests on, and how far over the finger the name stands (px). */
const HALO_PX = 30;
const NAME_OVER_PX = { aim: 62, carried: 30 } as const;
/** Under the controls, over the world and the marks of the guidance. */
const MARK_Z = '20';

export function createLiftMark(parent: HTMLElement = document.body): LiftMark {
  const fixed: Partial<CSSStyleDeclaration> = {
    position: 'fixed',
    display: 'none',
    pointerEvents: 'none',
    zIndex: MARK_Z,
  };
  const halo = document.createElement('div');
  halo.dataset['testid'] = 'lift-halo';
  Object.assign(halo.style, fixed, {
    left: `${-HALO_PX}px`,
    top: `${-HALO_PX}px`,
    width: `${2 * HALO_PX}px`,
    height: `${2 * HALO_PX}px`,
    boxSizing: 'border-box',
    borderRadius: '50%',
    border: `3px solid ${GOLD}`,
    background: 'radial-gradient(closest-side, rgba(255, 214, 130, 0.5), rgba(255, 214, 130, 0))',
    willChange: 'transform',
  } satisfies Partial<CSSStyleDeclaration>);
  const name = document.createElement('div');
  name.dataset['testid'] = 'lift-name';
  name.setAttribute('role', 'status');
  Object.assign(name.style, GLASS_STYLE, fixed, {
    left: '0',
    top: '0',
    padding: '5px 11px',
    borderRadius: '14px',
    font: '600 15px/1.2 system-ui, -apple-system, sans-serif',
    whiteSpace: 'nowrap',
    willChange: 'transform',
  } satisfies Partial<CSSStyleDeclaration>);
  const cancel = document.createElement('div');
  cancel.dataset['testid'] = 'lift-cancel';
  cancel.textContent = 'Put back';
  Object.assign(cancel.style, GLASS_STYLE, fixed, {
    left: '50%',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)',
    width: `${2 * LIFT.cancelPx}px`,
    height: `${2 * LIFT.cancelPx}px`,
    marginLeft: `${-LIFT.cancelPx}px`,
    boxSizing: 'border-box',
    borderRadius: '50%',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    font: '600 13px/1.15 system-ui, -apple-system, sans-serif',
    boxShadow: `0 0 0 2px ${GOLD}`,
    // Over the bottom row: it is the only thing down there the finger can use now.
    zIndex: '26',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(halo, name, cancel);

  let shown = '';
  let middle: Point | null = null;
  const onResize = (): void => {
    middle = null;
  };
  window.addEventListener('resize', onResize);
  return {
    get cancel() {
      if (!middle) {
        // Only there while somebody is carried.
        const { left, top, width, height } = cancel.getBoundingClientRect();
        if (width === 0) return { x: window.innerWidth / 2, y: window.innerHeight };
        middle = { x: left + width / 2, y: top + height / 2 };
      }
      return middle;
    },
    update(view) {
      const x = Math.round(view?.at?.x ?? 0);
      const y = Math.round(view?.at?.y ?? 0);
      const key = view
        ? `${view.name}:${view.at ? `${x},${y}` : ''}:${view.isCarried}:${view.isOverCancel}:${view.isHome}`
        : '';
      if (key === shown) return;
      shown = key;
      const { at = null, isCarried = false, isOverCancel = false, isHome = false } = view ?? {};
      halo.style.display = at && !isCarried ? 'block' : 'none';
      name.style.display = at ? 'block' : 'none';
      cancel.style.display = isCarried ? 'flex' : 'none';
      if (!view) return;
      halo.style.transform = `translate(${x}px, ${y}px)`;
      if (name.textContent !== view.name) name.textContent = view.name;
      name.style.background = isHome ? GOLD : GLASS_STYLE.background;
      name.style.color = isHome ? '#1b1405' : GLASS_STYLE.color;
      const inside = Math.min(window.innerWidth - 50, Math.max(50, x));
      const over = Math.max(70, y - NAME_OVER_PX[isCarried ? 'carried' : 'aim']);
      name.style.transform = `translate(${inside}px, ${over}px) translate(-50%, -50%)`;
      cancel.style.background = isOverCancel ? GOLD : GLASS_STYLE.background;
      cancel.style.color = isOverCancel ? '#1b1405' : GLASS_STYLE.color;
    },
    dispose() {
      window.removeEventListener('resize', onResize);
      halo.remove();
      name.remove();
      cancel.remove();
    },
  };
}
