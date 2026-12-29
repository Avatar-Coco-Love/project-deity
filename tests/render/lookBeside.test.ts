import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lookingAt } from '../../src/render/cameraFlight';
import { type LookFrom, depthAt, lookBeside } from '../../src/render/lookBeside';
import { OrbitCamera, autoTilt } from '../../src/render/orbitCamera';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../src/shared/scale';

/** Where `place` is seen by a camera that looks at `at`. */
function seen(place: THREE.Vector3Like, at: THREE.Vector3Like, from: LookFrom): THREE.Vector3 {
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan(from.tanY));
  const camera = new THREE.PerspectiveCamera(fov, from.tanX / from.tanY, 1e-9, 10);
  const { rangeM, heading } = from;
  const state = { yaw: 0, pitch: 0, distance: 1 + rangeM / PLANET_RADIUS_M, heading };
  const orbit = new OrbitCamera(camera, 1);
  orbit.state = lookingAt(state, at);
  camera.updateMatrixWorld();
  return new THREE.Vector3().copy(place).project(camera);
}

describe('looking beside a place (M5-09)', () => {
  const place = latLonToVec3(0.4, 2.1);
  const from = (rangeM: number, heading = 0): LookFrom => ({
    ...{ rangeM, heading, tilt: autoTilt(rangeM / PLANET_RADIUS_M), tanX: 0.466, tanY: 0.83 },
  });

  it('has it where it is wanted, from any side', () => {
    for (const spot of [
      { x: 0, y: 0.13 },
      { x: 0.35, y: 0 },
      { x: -0.4, y: -0.3 },
    ]) {
      for (const heading of [0, 1, -2.5]) {
        for (const rangeM of [15, 25, 60]) {
          const look = from(rangeM, heading);
          const at = seen(place, lookBeside(place, spot, look), look);
          // The camera may look a metre over the ground, which this one without a ground does not.
          expect(Math.abs(at.x - spot.x)).toBeLessThan(0.03);
          expect(Math.abs(at.y - spot.y)).toBeLessThan(0.12);
        }
      }
    }
  });

  it('looks at the place itself for the middle, and never far beyond it', () => {
    const { x, y, z } = lookBeside(place, { x: 0, y: 0 }, from(60));
    const off = Math.hypot(x - place.x, y - place.y, z - place.z) * PLANET_RADIUS_M;
    expect(off).toBeLessThan(4);
    expect(depthAt({ x: 0, y: 0.13 }, from(25))).toBeGreaterThan(1);
    // Over the horizon.
    expect(depthAt({ x: 0, y: 0.9 }, from(25))).toBe(3);
  });
});
