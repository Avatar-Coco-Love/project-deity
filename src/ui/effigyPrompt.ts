/**
 * The effigy prompt (M4-02): one card above the bottom row for the hint, the question and the
 * refusal of `EffigyFlow`, and the ring that fills under a finger held still. Thin DOM; written
 * only when something changed.
 */

import type { EffigyPromptView } from './effigyFlow';
import { CARD_BOTTOM_PX, GLASS_STYLE } from './hud';

/** The card keeps this far (CSS px) from the held place. */
const CLEAR_OF_MARK_PX = 52;
/** The card stays this far (CSS px) from the top of the screen: below the faith readout (M4-03). */
const EDGE_PX = 60;
/** Share of the hold time after which the ring appears, so a tap shows none. */
const RING_FROM = 0.3;

export interface EffigyPrompt {
  /** Shows `view`; `heldY` = client y of the held place, kept free of the card. */
  update(view: EffigyPromptView, heldY: number | null): void;
  /** The ring around a press becoming a hold (`PlanetScene.press`), or none. */
  setPress(
    press: { readonly x: number; readonly y: number; readonly progress: number } | null,
  ): void;
  dispose(): void;
}

export interface EffigyPromptOptions {
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * CSS `bottom` of a card `height` px high wanted `bottom` px above the safe area, but never over
 * the top of the screen (a short landscape window), even if it then covers the held place.
 */
export function cardBottomCss(bottom: number, height: number): string {
  const top = `100% - ${height + EDGE_PX}px - env(safe-area-inset-top, 0px)`;
  return `min(env(safe-area-inset-bottom, 0px) + ${bottom}px, ${top})`;
}

export function createEffigyPrompt(
  options: EffigyPromptOptions,
  parent: HTMLElement = document.body,
): EffigyPrompt {
  const root = document.createElement('section');
  root.setAttribute('aria-label', 'Effigy');
  root.dataset['testid'] = 'effigy-prompt';
  Object.assign(root.style, {
    position: 'fixed',
    left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
    width: 'min(calc(100vw - 20px), 380px)',
    boxSizing: 'border-box',
    padding: '12px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.82)',
    color: '#e8eaf6',
    font: '500 15px/1.3 system-ui, -apple-system, sans-serif',
    textAlign: 'center',
    boxShadow: GLASS_STYLE.boxShadow,
    zIndex: '21',
    display: 'none',
    touchAction: 'manipulation',
  } satisfies Partial<CSSStyleDeclaration>);
  const text = document.createElement('div');
  text.setAttribute('role', 'status');
  text.dataset['testid'] = 'effigy-text';
  const buttons = document.createElement('div');
  Object.assign(buttons.style, { gap: '8px', marginTop: '10px' });
  const button = (label: string, id: string, gold: boolean, onClick: () => void): void => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = id;
    Object.assign(b.style, {
      flex: gold ? '2' : '1',
      minHeight: '52px',
      border: 'none',
      borderRadius: '10px',
      background: gold ? '#f0b54a' : 'rgba(232, 234, 246, 0.16)',
      color: gold ? '#1b1405' : 'inherit',
      font: '600 16px/1 system-ui, -apple-system, sans-serif',
      cursor: 'pointer',
      touchAction: 'manipulation',
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', onClick);
    buttons.append(b);
  };
  button('Cancel', 'effigy-cancel', false, options.onCancel);
  button('Raise effigy', 'effigy-confirm', true, options.onConfirm);
  root.append(text, buttons);

  const ring = document.createElement('div');
  ring.dataset['testid'] = 'hold-ring';
  Object.assign(ring.style, {
    position: 'fixed',
    left: '-36px',
    top: '-36px',
    width: '72px',
    height: '72px',
    borderRadius: '50%',
    // A ring: the middle is cut out.
    mask: 'radial-gradient(closest-side, transparent 84%, #000 86%)',
    pointerEvents: 'none',
    zIndex: '19',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(root, ring);

  let shown = '';
  let shownBottom = '';
  let ringOn = false;
  return {
    update(view, heldY) {
      const key = view.kind === 'none' ? '' : `${view.kind}:${view.text}`;
      if (key !== shown) {
        shown = key;
        root.style.display = view.kind === 'none' ? 'none' : 'block';
        // The hint and refusals do not take taps meant for the world.
        root.style.pointerEvents = view.kind === 'confirm' ? 'auto' : 'none';
        // A no is seen before it is read.
        root.style.borderLeft = view.kind === 'refusal' ? '5px solid #ff7a6a' : 'none';
        buttons.style.display = view.kind === 'confirm' ? 'flex' : 'none';
        if (view.kind !== 'none') text.textContent = view.text;
      }
      if (view.kind === 'none') return;
      // Above the held place if it would lie under the card.
      const up = heldY === null ? 0 : window.innerHeight - heldY + CLEAR_OF_MARK_PX;
      const covered =
        heldY !== null && up < CARD_BOTTOM_PX + root.offsetHeight + 2 * CLEAR_OF_MARK_PX;
      const bottom = covered ? Math.max(CARD_BOTTOM_PX, up) : CARD_BOTTOM_PX;
      const css = cardBottomCss(bottom, root.offsetHeight);
      if (css !== shownBottom) {
        shownBottom = css;
        root.style.bottom = css;
      }
    },
    setPress(press) {
      const on = press !== null && press.progress > RING_FROM;
      if (on !== ringOn) {
        ringOn = on;
        ring.style.display = on ? 'block' : 'none';
      }
      if (!on || !press) return;
      const turn = (press.progress - RING_FROM) / (1 - RING_FROM);
      ring.style.transform = `translate(${press.x}px, ${press.y}px)`;
      ring.style.background = `conic-gradient(#ffc35a ${turn}turn, rgba(255, 255, 255, 0.25) 0)`;
    },
    dispose() {
      root.remove();
      ring.remove();
    },
  };
}
