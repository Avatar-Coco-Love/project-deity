import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GestureIntent } from '../../src/render/gestures';
import { attachOrbitInput } from '../../src/render/orbitInput';
import type { OrbitState } from '../../src/render/orbitCamera';
import type { OrbitTarget } from '../../src/render/orbitController';

const STATE = {} as OrbitState;
const ORBIT: OrbitTarget = {
  state: STATE,
  home: STATE,
  rotate: () => undefined,
  zoom: () => undefined,
  altitudeRatio: () => 1,
};

afterEach(() => vi.unstubAllGlobals());

describe('attachOrbitInput', () => {
  it('counts a hold from when the page receives the press, not from its event time', () => {
    vi.stubGlobal('document', new EventTarget());
    let now = 5000;
    vi.stubGlobal('performance', { now: () => now });
    const element = Object.assign(new EventTarget(), {
      style: { setProperty: () => undefined },
      setPointerCapture: () => undefined,
    }) as unknown as HTMLElement;
    const intents: GestureIntent['type'][] = [];
    const input = attachOrbitInput(element, ORBIT, {
      onIntent: (i) => intents.push(i.type),
    });

    // Pressed at 3000, but a slow frame delivers it only at 5000.
    const down = Object.assign(new Event('pointerdown'), {
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      clientX: 10,
      clientY: 10,
    });
    Object.defineProperty(down, 'timeStamp', { value: 3000 });
    element.dispatchEvent(down);
    now = 5016;
    input.update(0.016, now);
    expect(intents).not.toContain('hold');
    now = 7000;
    input.update(0.016, now);
    expect(intents).toContain('hold');
  });
});
