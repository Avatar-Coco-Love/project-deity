/**
 * The god's powers (M4-04), at the right edge in reach of the thumb: Raise and Lower, one of them
 * on at a time, a tap on the active one turns it off. Thin DOM; written only when something changed.
 */

import type { ShapeLandKind } from '../shared/commands';
import { formatFaith } from './faithFormat';
import { COMPASS_CLEARANCE_PX } from './compass';
import { TIME_CONTROL_CLEARANCE_PX } from './timeControl';

export interface PowerControl {
  /** `visible`: the god has powers; `active`: the one that is on. */
  update(visible: boolean, active: ShapeLandKind | null): void;
  dispose(): void;
}

export interface PowerControlOptions {
  readonly onToggle: (power: ShapeLandKind) => void;
  /** Whole faith per dab. */
  readonly cost: number;
}

/** From this width on the time widget, the inspector and the prompt leave the right edge free. */
const WIDE = '(min-width: 480px)';

const POWERS: readonly { kind: ShapeLandKind; label: string; color: string }[] = [
  { kind: 'raiseLand', label: '\u25b2 Raise', color: '#ffc35a' },
  { kind: 'lowerLand', label: '\u25bc Lower', color: '#6fc3ff' },
];

export function createPowerControl(
  options: PowerControlOptions,
  parent: HTMLElement = document.body,
): PowerControl {
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Powers');
  root.dataset['testid'] = 'powers';
  Object.assign(root.style, {
    position: 'fixed',
    right: 'calc(env(safe-area-inset-right, 0px) + 10px)',
    flexDirection: 'column',
    gap: '4px',
    padding: '4px',
    borderRadius: '12px',
    background: 'rgba(11, 13, 23, 0.78)',
    color: '#e8eaf6',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
    zIndex: '20',
    userSelect: 'none',
    touchAction: 'manipulation',
    display: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const buttons = POWERS.map(({ kind, label, color }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset['testid'] = `power-${kind}`;
    b.setAttribute('aria-pressed', 'false');
    Object.assign(b.style, {
      minWidth: '72px',
      minHeight: '48px',
      padding: '0 8px',
      border: 'none',
      borderRadius: '9px',
      background: 'transparent',
      color: 'inherit',
      font: '600 14px/1.3 system-ui, -apple-system, sans-serif',
      cursor: 'pointer',
      touchAction: 'manipulation',
    } satisfies Partial<CSSStyleDeclaration>);
    const cost = document.createElement('div');
    cost.textContent = `${formatFaith(options.cost)} faith`;
    Object.assign(cost.style, { fontWeight: '400', fontSize: '11px', opacity: '0.75' });
    b.append(label, cost);
    b.addEventListener('click', () => options.onToggle(kind));
    root.append(b);
    return { kind, color, b };
  });
  parent.append(root);

  const wide = window.matchMedia(WIDE);
  const place = (): void => {
    // Above the compass; on a phone held upright: above the inspector (at most 36vh) over the time widget.
    root.style.bottom = `calc(env(safe-area-inset-bottom, 0px) + ${
      wide.matches ? `${12 + COMPASS_CLEARANCE_PX}px` : `${20 + TIME_CONTROL_CLEARANCE_PX}px + 36vh`
    })`;
  };
  place();
  wide.addEventListener('change', place);

  let shownVisible = false;
  let shownActive: ShapeLandKind | null = null;
  return {
    update(visible, active) {
      if (visible !== shownVisible) {
        shownVisible = visible;
        root.style.display = visible ? 'flex' : 'none';
      }
      if (active === shownActive) return;
      shownActive = active;
      for (const { kind, color, b } of buttons) {
        const on = kind === active;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.style.background = on ? color : 'transparent';
        b.style.color = on ? '#10131f' : 'inherit';
      }
    },
    dispose() {
      wide.removeEventListener('change', place);
      root.remove();
    },
  };
}
