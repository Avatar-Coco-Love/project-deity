/**
 * A dot over everybody who is too far away to be made out (M5-65): people are drawn at one size
 * against huts and trees, so from afar a sign stands for them, as large on the screen at any height.
 * One draw call, none while nobody needs one. See docs/systems/movement.md, "Drawing people".
 */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { glslFloat as f } from '../atmosphere';
import { InstancePool } from '../instancing';
import type { PlanetUniforms } from '../planetMaterials';

/** Height of a person (CSS px) at which their dot begins, and is there in full: ~95 and ~120 m. */
const FROM_PX = 7.6;
const FULL_PX = 6;
/** It goes with them, where the sign of their settlement stands for all: ~250 to ~350 m. */
const LEAVES_PX = 2.9;
const GONE_PX = 2.1;
/** Radius with the dark rim, and how far its middle is over the head (CSS px). */
const RADIUS_PX = 3.4;
const RISE_PX = 5.5;
/** Drawn as if so much nearer (m): the crowns around a village do not hide it, a hill does. */
const LIFT_M = 30;
export const MARK_TRIANGLES = 2;
/** Opacity in full. */
const STRENGTH = 0.9;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How strong the dot over a person is who is `px` high on the screen (0..1). */
export const markStrength = (px: number): number =>
  STRENGTH * smooth(FROM_PX, FULL_PX, px) * smooth(GONE_PX, LEAVES_PX, px);

const VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec2 uHalfViewport;
attribute vec4 iAt;
varying mediump vec2 vAt;
varying mediump float vStrength;
void main() {
  vec3 at = mat3(viewMatrix) * iAt.xyz;
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec4 c = projectionMatrix * vec4(at * toWorld, 1.0);
  float nearer = max(0.5, 1.0 - ${f(LIFT_M)} / max(length(at), 1.0));
  vec4 near = projectionMatrix * vec4(at * (nearer * toWorld), 1.0);
  vAt = position.xy;
  vStrength = iAt.w;
  vec2 px = position.xy * ${f(RADIUS_PX)} + vec2(0.0, ${f(RISE_PX)});
  gl_Position = vec4(c.xy / c.w + px / uHalfViewport, near.z / near.w, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
varying mediump vec2 vAt;
varying mediump float vStrength;
void main() {
  mediump float d = length(vAt);
  mediump float a = (1.0 - smoothstep(0.75, 1.0, d)) * vStrength;
  if (a <= 0.004) discard;
  gl_FragColor = vec4(mix(vec3(0.95, 0.88, 0.7), vec3(0.03, 0.03, 0.05), smoothstep(0.5, 0.7, d)), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface PersonMarks {
  readonly mesh: THREE.Mesh;
  readonly count: number;
  readonly triangles: number;
  begin(): void;
  /** The top of a head from the camera (metres), and {@link markStrength}. */
  add(x: number, y: number, z: number, strength: number): void;
  /** Canvas size, CSS px. */
  end(width: number, height: number): void;
  dispose(): void;
}

export function createPersonMarks(uniforms: PlanetUniforms): PersonMarks {
  const halfViewport = { value: new THREE.Vector2(1, 1) };
  const quad = new THREE.BufferGeometry();
  const corners = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  quad.setAttribute('position', new THREE.BufferAttribute(corners, 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.ShaderMaterial({
    name: 'person-marks',
    uniforms: { uPlanetRadius: uniforms.values.uPlanetRadius, uHalfViewport: halfViewport },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const pool = new InstancePool({
    name: 'person-marks',
    geometry: quad,
    material,
    attributes: [{ name: 'iAt', itemSize: 4, type: 'float32' }],
    capacity: 160,
  });
  // Under the signs of talk and of the settlements.
  pool.mesh.renderOrder = 19;
  pool.mesh.visible = false;
  return {
    mesh: pool.mesh,
    get count() {
      return pool.count;
    },
    get triangles() {
      return pool.triangles;
    },
    begin: () => pool.begin(),
    add(x, y, z, strength) {
      const i = 4 * pool.reserve(1);
      const at = pool.array('iAt');
      at[i] = x;
      at[i + 1] = y;
      at[i + 2] = z;
      at[i + 3] = strength;
    },
    end(width, height) {
      halfViewport.value.set(width / 2, height / 2);
      pool.end();
    },
    dispose() {
      pool.dispose();
      quad.dispose();
      material.dispose();
    },
  };
}
