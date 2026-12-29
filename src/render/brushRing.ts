/**
 * The footprint of the land-shaping brush, so the player sees what a dab will change under the
 * finger, in two parts:
 * - a ring draped over the ground at its true size (M4-04), one draw call while shown;
 * - a tint on the ground itself (M4-08), painted by the terrain shader ({@link BRUSH_GLSL}): close
 *   up the ring is wider than the view. It is strongest where the ground moves most, and thin
 *   circles every quarter of the radius curve around the middle, which tells where that is and how
 *   far off the edge lies. Just outside the edge the ground is darkened, so that it shows on ground
 *   of any colour. No draw call, no triangle.
 */

import * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { glslFloat as f } from './atmosphere';

export interface BrushMark {
  /** Unit direction of the centre. */
  readonly at: Vec3;
  /** Radius of the brush (metres). */
  readonly radiusM: number;
  readonly kind: 'raiseLand' | 'lowerLand';
  readonly refused: boolean;
}

/** Tint of the whole footprint, added at its middle, and of the circles. */
const TINT_FLAT = 0.26;
const TINT_MIDDLE = 0.18;
const TINT_CIRCLES = 0.45;
/** Circles from the middle to the edge, the edge included. */
export const BRUSH_CIRCLES = 4;
/** Darkening at the edge, and where it has worn off (share of the radius). */
const SHADE = 0.45;
const SHADE_END = 1.4;
/** Half width of a circle (metres), at least. */
const CIRCLE_M = 0.35;

/** Uniforms of the tint; `uBrush` = unit direction of the middle and radius (m), 0 = no brush. */
export interface BrushUniforms {
  readonly uBrush: THREE.IUniform<THREE.Vector4>;
  readonly uBrushColor: THREE.IUniform<THREE.Color>;
}

export function createBrushUniforms(): BrushUniforms {
  return {
    uBrush: { value: new THREE.Vector4(0, 0, 0, 0) },
    uBrushColor: { value: new THREE.Color() },
  };
}

/**
 * Opacity of the tint `d` metres from the middle of a brush of `radius` metres, for pixels `pxM`
 * metres wide. GLSL mirror: `brushTint` in {@link BRUSH_GLSL}.
 */
export function brushTint(d: number, radius: number, pxM: number): number {
  if (d >= radius) return 0;
  const s = d / radius;
  const rise = (1 - s * s) ** 2;
  const gap = radius / BRUSH_CIRCLES;
  const off = Math.abs((d / gap - Math.floor(d / gap + 0.5)) * gap);
  // No circle at the middle, and none where they would run together.
  const width = Math.max(CIRCLE_M, pxM);
  const line =
    (d > gap / 2 ? 1 : 0) *
    (1 - THREE.MathUtils.smoothstep(off, width, 2 * width)) *
    (1 - THREE.MathUtils.smoothstep(pxM, gap / 12, gap / 5));
  return TINT_FLAT + TINT_MIDDLE * rise + TINT_CIRCLES * line;
}

/** Darkening of the ground around the brush. GLSL mirror: `brushShade` in {@link BRUSH_GLSL}. */
export function brushShade(d: number, radius: number): number {
  return d < radius ? 0 : SHADE * (1 - THREE.MathUtils.smoothstep(d, radius, SHADE_END * radius));
}

export const BRUSH_GLSL = /* glsl */ `
uniform highp vec4 uBrush;
uniform mediump vec3 uBrushColor;
mediump float brushTint(highp float d, highp float radius, highp float pxM) {
  if (d >= radius) return 0.0;
  highp float s = d / radius;
  highp float rise = (1.0 - s * s) * (1.0 - s * s);
  highp float gap = radius / ${f(BRUSH_CIRCLES)};
  highp float off = abs((d / gap - floor(d / gap + 0.5)) * gap);
  highp float width = max(${f(CIRCLE_M)}, pxM);
  highp float line = step(gap * 0.5, d) * (1.0 - smoothstep(width, 2.0 * width, off)) *
    (1.0 - smoothstep(gap / 12.0, gap / 5.0, pxM));
  return ${f(TINT_FLAT)} + ${f(TINT_MIDDLE)} * rise + ${f(TINT_CIRCLES)} * line;
}
mediump float brushShade(highp float d, highp float radius) {
  return d < radius ? 0.0 : ${f(SHADE)} * (1.0 - smoothstep(radius, ${f(SHADE_END)} * radius, d));
}
`;

export interface BrushRing {
  readonly object: THREE.Mesh;
  /** Shows the ring, on the ground as it is now, and the tint, or hides them. */
  set(mark: BrushMark | null): void;
  dispose(): void;
}

const SEGMENTS = 48;
/** Inner edge of the ring, as a share of the radius. */
const INNER = 0.92;
/** Height over the ground (metres), and of a small ring as a share of its radius: it would hover. */
const LIFT_M = 1.5;
const LIFT_SHARE = 0.1;
const COLORS = { raiseLand: 0xffc35a, lowerLand: 0x6fc3ff, refused: 0xff3a2a } as const;
/** Deeper than the ring: the gold of the ring would be lost on dry grass and sand. */
const TINTS = { raiseLand: 0xff8c1a, lowerLand: 0x2f8dff, refused: 0xff2a1a } as const;

/** `surfaceHeight`: height of the drawn ground above `radius` (world units) at a unit direction. */
export function createBrushRing(
  radius: number,
  surfaceHeight: (x: number, y: number, z: number) => number,
  { uBrush, uBrushColor }: BrushUniforms = createBrushUniforms(),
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
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const up = new THREE.Vector3();
  const p = new THREE.Vector3();

  return {
    object,
    set(mark) {
      object.visible = mark !== null;
      uBrush.value.w = 0;
      if (!mark) return;
      const look = mark.refused ? 'refused' : mark.kind;
      material.color.setHex(COLORS[look]);
      uBrushColor.value.setHex(TINTS[look]);
      uBrush.value.set(mark.at.x, mark.at.y, mark.at.z, mark.radiusM);
      up.set(mark.at.x, mark.at.y, mark.at.z);
      e1.set(0, Math.abs(up.y) < 0.9 ? 1 : 0, Math.abs(up.y) < 0.9 ? 0 : 1)
        .cross(up)
        .normalize();
      e2.crossVectors(up, e1);
      // Vertices relative to the centre: exact in single precision however close the camera is.
      object.position.copy(up).multiplyScalar(radius);
      const lift = (Math.min(LIFT_M, LIFT_SHARE * mark.radiusM) / PLANET_RADIUS_M) * radius;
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
