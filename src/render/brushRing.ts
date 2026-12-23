/**
 * The footprint of the land-shaping brush (M4-04): a ring draped over the ground at its true size,
 * so the player sees what a dab will change under the finger. One draw call while shown.
 */

import * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';

export interface BrushMark {
  /** Unit direction of the centre. */
  readonly at: Vec3;
  /** Radius of the brush (metres). */
  readonly radiusM: number;
  readonly kind: 'raiseLand' | 'lowerLand';
  readonly refused: boolean;
}

export interface BrushRing {
  readonly object: THREE.Mesh;
  /** Shows the ring, on the ground as it is now, or hides it. */
  set(mark: BrushMark | null): void;
  dispose(): void;
}

const SEGMENTS = 48;
/** Inner edge of the ring, as a share of the radius. */
const INNER = 0.92;
/** Height over the ground (metres). */
const LIFT_M = 1.5;
const COLORS = { raiseLand: 0xffc35a, lowerLand: 0x6fc3ff, refused: 0xff3a2a } as const;

/** `surfaceHeight`: height of the drawn ground above `radius` (world units) at a unit direction. */
export function createBrushRing(
  radius: number,
  surfaceHeight: (x: number, y: number, z: number) => number,
): BrushRing {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(6 * SEGMENTS), 3);
  geometry.setAttribute('position', position);
  const index: number[] = [];
  for (let i = 0; i < SEGMENTS; i++) {
    const [a, b] = [2 * i, 2 * ((i + 1) % SEGMENTS)];
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  geometry.setIndex(index);
  // Seen through hills and trees: where the brush ends matters more than what stands before it.
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.85,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const object = new THREE.Mesh(geometry, material);
  object.name = 'brush-ring';
  object.renderOrder = 19;
  object.frustumCulled = false;
  object.visible = false;
  const lift = (LIFT_M / PLANET_RADIUS_M) * radius;
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const up = new THREE.Vector3();
  const p = new THREE.Vector3();

  return {
    object,
    set(mark) {
      object.visible = mark !== null;
      if (!mark) return;
      material.color.setHex(COLORS[mark.refused ? 'refused' : mark.kind]);
      up.set(mark.at.x, mark.at.y, mark.at.z);
      e1.set(0, Math.abs(up.y) < 0.9 ? 1 : 0, Math.abs(up.y) < 0.9 ? 0 : 1)
        .cross(up)
        .normalize();
      e2.crossVectors(up, e1);
      // Vertices relative to the centre: exact in single precision however close the camera is.
      object.position.copy(up).multiplyScalar(radius);
      const reach = Math.tan(mark.radiusM / PLANET_RADIUS_M);
      for (let i = 0; i < SEGMENTS; i++) {
        const a = (2 * Math.PI * i) / SEGMENTS;
        for (let k = 0; k < 2; k++) {
          const r = reach * (k === 0 ? INNER : 1);
          p.copy(up)
            .addScaledVector(e1, r * Math.cos(a))
            .addScaledVector(e2, r * Math.sin(a))
            .normalize();
          p.multiplyScalar(radius + surfaceHeight(p.x, p.y, p.z) + lift).sub(object.position);
          position.setXYZ(2 * i + k, p.x, p.y, p.z);
        }
      }
      position.needsUpdate = true;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
