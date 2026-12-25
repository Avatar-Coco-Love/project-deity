import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { addPickPoint, createPickPoints, pickNearest } from '../../../src/render/wildlife/pick';

const camera = new THREE.PerspectiveCamera(60, 0.5, 0.1, 1000);
camera.updateMatrixWorld();
const view = {
  view: camera.matrixWorldInverse.elements,
  scaleX: camera.projectionMatrix.elements[0] as number,
  scaleY: camera.projectionMatrix.elements[5] as number,
  width: 400,
  height: 800,
};

describe('pickNearest', () => {
  it('takes the nearest point on screen within the tolerance', () => {
    const p = createPickPoints();
    const at = new THREE.Vector3(1, 2, -20).project(camera);
    const [sx, sy] = [200 + 200 * at.x, 400 - 400 * at.y];
    addPickPoint(p, 1, 2, -20, 0, 5);
    addPickPoint(p, 1.4, 2, -20, 0, 6);
    expect(pickNearest(p, view, sx, sy, 24)?.id).toBe(5);
    expect(pickNearest(p, view, sx - 23, sy, 24)?.id).toBe(5);
    expect(pickNearest(p, view, sx - 25, sy, 24)).toBeNull();
    expect(pickNearest(p, view, sx - 23, sy, 24)?.px).toBeCloseTo(23, 3);
    // A large animal is hit anywhere on its body.
    addPickPoint(p, 1, 2, -20, 2, 7);
    expect(pickNearest(p, view, sx - 40, sy, 24)?.id).toBe(7);
  });

  it('ignores what is behind the camera or behind the ground, and grows', () => {
    const p = createPickPoints();
    addPickPoint(p, 0, 0, 20, 0, 1);
    expect(pickNearest(p, view, 200, 400, 24)).toBeNull();
    for (let i = 0; i < 200; i++) addPickPoint(p, 0, 0, -50, 0, i);
    expect(p.count).toBe(201);
    expect(pickNearest(p, view, 200, 400, 24, 40)).toBeNull();
    expect(pickNearest(p, view, 200, 400, 24, 60)?.id).toBe(0);
  });

  it('passes over refused groups (under the fog of war) to the next one', () => {
    const p = createPickPoints();
    const at = new THREE.Vector3(1, 2, -20).project(camera);
    const [sx, sy] = [200 + 200 * at.x, 400 - 400 * at.y];
    addPickPoint(p, 1, 2, -20, 0, 5);
    addPickPoint(p, 1.4, 2, -20, 0, 6);
    expect(pickNearest(p, view, sx, sy, 24, Infinity, (id) => id !== 5)?.id).toBe(6);
    expect(pickNearest(p, view, sx, sy, 24, Infinity, () => false)).toBeNull();
  });
});
