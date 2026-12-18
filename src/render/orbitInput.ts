/**
 * Minimal desktop input for the orbit camera: pointer drag rotates, wheel zooms.
 * Touch gestures (pinch, inertia, double-tap) are M1-05; they should plug into the same
 * `OrbitCamera.rotate` / `zoom` calls.
 */

import { clamp } from '../shared/math';
import type { OrbitCamera } from './orbitCamera';

/** Radians of rotation per dragged pixel at altitude = 1 radius. */
const ROTATE_PER_PIXEL = 0.005;
/** Wheel zoom sensitivity: factor = exp(deltaY * WHEEL_ZOOM). */
const WHEEL_ZOOM = 0.001;

/**
 * Rotation (dYaw, dPitch) for a drag of (dx, dy) pixels. Dragging moves the planet with the
 * pointer; slower when close to the surface so the ground tracks the pointer more closely.
 */
export function dragToRotation(
  dx: number,
  dy: number,
  altitudeRatio: number,
): { dYaw: number; dPitch: number } {
  const k = ROTATE_PER_PIXEL * clamp(altitudeRatio, 0.1, 1);
  return { dYaw: -dx * k, dPitch: dy * k };
}

/** Zoom factor for a wheel event's `deltaY` (positive = zoom out). */
export function wheelToZoomFactor(deltaY: number): number {
  return Math.exp(clamp(deltaY, -500, 500) * WHEEL_ZOOM);
}

/** Attaches drag + wheel listeners to `element`. Returns a function that removes them. */
export function attachOrbitInput(element: HTMLElement, orbit: OrbitCamera): () => void {
  let activePointer: number | null = null;
  let lastX = 0;
  let lastY = 0;

  const onPointerDown = (e: PointerEvent): void => {
    if (activePointer !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    activePointer = e.pointerId;
    lastX = e.clientX;
    lastY = e.clientY;
    element.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== activePointer) return;
    const { dYaw, dPitch } = dragToRotation(
      e.clientX - lastX,
      e.clientY - lastY,
      orbit.altitudeRatio(),
    );
    lastX = e.clientX;
    lastY = e.clientY;
    orbit.rotate(dYaw, dPitch);
  };
  const onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId);
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // deltaMode 1 = lines; normalize roughly to pixels.
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    orbit.zoom(wheelToZoomFactor(dy));
  };
  const onContextMenu = (e: Event): void => e.preventDefault();

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerUp);
  element.addEventListener('wheel', onWheel, { passive: false });
  element.addEventListener('contextmenu', onContextMenu);

  return () => {
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onPointerUp);
    element.removeEventListener('pointercancel', onPointerUp);
    element.removeEventListener('wheel', onWheel);
    element.removeEventListener('contextmenu', onContextMenu);
  };
}
