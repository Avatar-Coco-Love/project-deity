/**
 * DOM adapter for orbit-camera input (the `Input` module): forwards pointer and wheel events from
 * `element` to an {@link OrbitController} and blocks browser gestures (page scroll, pinch-zoom,
 * double-tap zoom, long-press menu, text selection). All gesture logic is in the pure
 * `gestures.ts` / `orbitController.ts`; this file only translates events.
 */

import { OrbitController, type OrbitControllerOptions, type OrbitTarget } from './orbitController';

export type OrbitInputOptions = Omit<OrbitControllerOptions, 'screen'>;

export interface OrbitInput {
  readonly controller: OrbitController;
  /** Call once per frame: `dt` seconds since the last frame, `now` = performance.now(). */
  update(dt: number, now: number): void;
  /** Removes all listeners. */
  detach(): void;
}

/** Attaches touch/mouse/wheel listeners to `element` driving `orbit`. */
export function attachOrbitInput(
  element: HTMLElement,
  orbit: OrbitTarget,
  options: OrbitInputOptions = {},
): OrbitInput {
  const controller = new OrbitController(orbit, {
    ...options,
    screen: () => element.getBoundingClientRect(),
  });

  // Belt and braces with the page CSS: the element owns every touch gesture.
  const style = element.style;
  style.touchAction = 'none';
  style.userSelect = 'none';
  style.setProperty('-webkit-user-select', 'none');
  style.setProperty('-webkit-touch-callout', 'none');
  style.setProperty('-webkit-tap-highlight-color', 'transparent');

  /**
   * Another mouse button is down, and where it was last: the right one turns and tilts the view, the
   * middle one moves the ground.
   */
  let looking: { x: number; y: number; readonly button: number } | null = null;
  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) {
      if (e.button !== 2 && e.button !== 1) return;
      e.preventDefault();
      looking = { x: e.clientX, y: e.clientY, button: e.button };
      element.setPointerCapture(e.pointerId);
      return;
    }
    e.preventDefault();
    controller.pointerDown(e.pointerId, e.clientX, e.clientY, e.timeStamp, performance.now());
    if (controller.tracker.pointerCount > 0) {
      try {
        element.setPointerCapture(e.pointerId);
      } catch {
        // Pointer already gone (or synthetic); events still arrive while over the element.
      }
    }
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (looking && e.pointerType === 'mouse') {
      const [dx, dy] = [e.clientX - looking.x, e.clientY - looking.y];
      if (looking.button === 2) controller.look(dx, dy);
      else controller.pan(e.clientX, e.clientY, dx, dy);
      looking = { ...looking, x: e.clientX, y: e.clientY };
      return;
    }
    controller.pointerMove(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onPointerUp = (e: PointerEvent): void => {
    looking = null;
    controller.pointerUp(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onPointerCancel = (e: PointerEvent): void => {
    looking = null;
    controller.pointerCancel(e.pointerId, e.timeStamp);
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // deltaMode 1 = lines; normalize roughly to pixels.
    controller.wheel(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY);
  };
  const prevent = (e: Event): void => {
    if (e.cancelable) e.preventDefault();
  };

  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions?][] = [
    [element, 'pointerdown', onPointerDown as EventListener],
    [element, 'pointermove', onPointerMove as EventListener],
    [element, 'pointerup', onPointerUp as EventListener],
    [element, 'pointercancel', onPointerCancel as EventListener],
    [element, 'lostpointercapture', onPointerCancel as EventListener],
    // No `click` after a touch: a tap may open a card, and the click would land on its button.
    [element, 'touchend', prevent, { passive: false }],
    [element, 'wheel', onWheel as EventListener, { passive: false }],
    [element, 'contextmenu', prevent],
    [element, 'dblclick', prevent],
    [element, 'selectstart', prevent],
    // iOS Safari pinch-zoom / rotate gestures (non-standard events).
    [document, 'gesturestart', prevent, { passive: false }],
    [document, 'gesturechange', prevent, { passive: false }],
    [document, 'gestureend', prevent, { passive: false }],
  ];
  for (const [target, type, fn, opts] of listeners) target.addEventListener(type, fn, opts);

  return {
    controller,
    update: (dt, now) => controller.update(dt, now),
    detach: () => {
      for (const [target, type, fn] of listeners) target.removeEventListener(type, fn);
      controller.tracker.reset();
      controller.inertia.stop();
    },
  };
}
