/**
 * Marker for the inspected surface point (M2-04): a small pin standing on the terrain along the
 * local up direction, scaled with the camera distance so it keeps a constant on-screen size.
 * Two draw calls, unlit, depth-tested (hidden behind the planet).
 */

import * as THREE from 'three';
import type { SurfaceHit } from '../world/surfaceRaycast';

/** Pin height as a fraction of the camera-to-marker distance (~constant screen size). */
export const MARKER_SCREEN_SCALE = 0.05;

export interface SurfaceMarker {
  readonly object: THREE.Object3D;
  /** Moves the marker to `hit`, or hides it. */
  set(hit: SurfaceHit | null): void;
  /** Rescales for the camera (call once per frame). */
  update(camera: THREE.Camera): void;
  dispose(): void;
}

const UP = new THREE.Vector3(0, 1, 0);
const DIR = new THREE.Vector3();

export function createSurfaceMarker(): SurfaceMarker {
  const group = new THREE.Group();
  group.name = 'inspector-marker';
  group.visible = false;
  const material = new THREE.MeshBasicMaterial({ color: 0xff4fd8 });
  // Unit pin: stem from the surface (y = 0) to y = 0.75, head centred at y = 0.85.
  const stemGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.75, 6);
  stemGeo.translate(0, 0.375, 0);
  const headGeo = new THREE.SphereGeometry(0.15, 12, 8);
  headGeo.translate(0, 0.85, 0);
  group.add(new THREE.Mesh(stemGeo, material), new THREE.Mesh(headGeo, material));

  return {
    object: group,
    set(hit) {
      if (!hit) {
        group.visible = false;
        return;
      }
      group.position.set(hit.x, hit.y, hit.z);
      DIR.set(hit.dirX, hit.dirY, hit.dirZ);
      group.quaternion.setFromUnitVectors(UP, DIR);
      group.visible = true;
    },
    update(camera) {
      if (!group.visible) return;
      const d = camera.position.distanceTo(group.position);
      group.scale.setScalar(d * MARKER_SCREEN_SCALE);
    },
    dispose() {
      stemGeo.dispose();
      headGeo.dispose();
      material.dispose();
    },
  };
}
