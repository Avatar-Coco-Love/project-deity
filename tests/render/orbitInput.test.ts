import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GestureIntent } from '../../src/render/gestures';
import { attachOrbitInput } from '../../src/render/orbitInput';
import { OrbitCamera } from '../../src/render/orbitCamera';

const ORBIT = new OrbitCamera(new THREE.PerspectiveCamera(), 1);
const RECT = { left: 0, top: 0, width: 400, height: 800 };

afterEach(() => vi.unstubAllGlobals());

describe('attachOrbitInput', () => {
  it('counts a hold from when the page receives the press, not from its event time', () => {
    vi.stubGlobal('document', new EventTarget());
    let now = 5000;
    vi.stubGlobal('performance', { now: () => now });
    const element = Object.assign(new EventTarget(), {
      style: { setProperty: () => undefined },
      setPointerCapture: () => undefined,
      getBoundingClientRect: () => RECT,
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

  it('lets no click follow a touch, and still tells of the tap', () => {
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('performance', { now: () => 1000 });
    const element = Object.assign(new EventTarget(), {
      style: { setProperty: () => undefined },
      setPointerCapture: () => undefined,
      getBoundingClientRect: () => RECT,
    }) as unknown as HTMLElement;
    const intents: GestureIntent['type'][] = [];
    const input = attachOrbitInput(element, ORBIT, { onIntent: (i) => intents.push(i.type) });
    const at = { pointerId: 1, pointerType: 'touch', button: 0, clientX: 10, clientY: 10 };
    element.dispatchEvent(Object.assign(new Event('pointerdown'), at));
    element.dispatchEvent(Object.assign(new Event('pointerup'), at));
    // The browser makes a `click` of a touch unless its end is prevented; the card that the tap
    // opened would get it.
    const touchEnd = (): Event => {
      const end = new Event('touchend', { cancelable: true });
      element.dispatchEvent(end);
      return end;
    };
    expect(touchEnd().defaultPrevented).toBe(true);
    expect(intents).toContain('tap');
    input.detach();
    expect(touchEnd().defaultPrevented).toBe(false);
  });

  it('the right mouse button turns and tilts the view, the left one moves the ground', () => {
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('performance', { now: () => 1000 });
    const element = Object.assign(new EventTarget(), {
      style: { setProperty: () => undefined },
      setPointerCapture: () => undefined,
      getBoundingClientRect: () => RECT,
    }) as unknown as HTMLElement;
    const orbit = new OrbitCamera(new THREE.PerspectiveCamera(), 1, { distance: 1.05 });
    attachOrbitInput(element, orbit);
    const send = (type: string, button: number, clientX: number, clientY: number): void => {
      const at = { pointerId: 1, pointerType: 'mouse', button, clientX, clientY };
      element.dispatchEvent(Object.assign(new Event(type), at));
    };
    const { pitch, yaw } = orbit.state;
    const tilt = orbit.pose.tilt;
    send('pointerdown', 2, 200, 400);
    send('pointermove', -1, 200, 360);
    send('pointerup', 2, 200, 360);
    expect(orbit.pose.tilt).toBeGreaterThan(tilt);
    expect([orbit.state.pitch, orbit.state.yaw]).toEqual([pitch, yaw]);
    send('pointerdown', 2, 200, 400);
    send('pointermove', -1, 260, 400);
    send('pointerup', 2, 260, 400);
    expect(orbit.state.heading).toBeLessThan(-0.1);
    const { heading } = orbit.state;
    send('pointerdown', 0, 200, 400);
    send('pointermove', -1, 200, 460);
    send('pointerup', 0, 200, 460);
    expect(orbit.state.heading).toBe(heading);
    expect(orbit.state.pitch).not.toBe(pitch);
  });
});
