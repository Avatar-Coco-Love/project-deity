/** Shader of the people (M5-04): the wildlife's light and fog, with the motion of people. */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { PERSON_PART as PART } from '../../shared/models/settlement';
import { hexToLinearRgb } from '../../world/biomes';
import { ATMOSPHERE_GLSL, glslFloat as f } from '../atmosphere';
import { CLOUD_SHADOW_GLSL } from '../cloudField';
import { FOG_GLSL } from '../fog';
import type { InstanceAttributeSpec } from '../instancing';
import { type PlanetUniforms, cloudFieldUniforms } from '../planetMaterials';
import { QUALITY_DEFINE } from '../quality';
import { SHADOW_DEFINE, SHADOW_GLSL, SHADOW_PLACE_GLSL } from '../shadowFormulas';
import { shadowUniforms } from '../shadows';
import { CLOTH_DYES, HAIR_COLORS, SKIN_TONES } from './looks';
import { PAINT, PART_COUNT, type PeopleMeshes } from './meshes';

/**
 * Per person: camera-relative place of the feet (m) and size (1 = as the model); facing and
 * opacity; motion (phase of the step, how much they walk 0..1, slope of the ground ahead and to the
 * right); look (row, skin, cloth, hair); luck and brightness of the clothes.
 */
export const PERSON_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iFacing', itemSize: 4, type: 'float32' },
  { name: 'iMotion', itemSize: 4, type: 'float32' },
  { name: 'iLook', itemSize: 4, type: 'float32' },
  { name: 'iOwn', itemSize: 2, type: 'float32' },
];

/** How far a leg swings from upright (radians). */
export const LEG_SWING = 0.46;

/**
 * Ground covered in one cycle (two steps), in lengths of a leg: the foot on the ground goes back
 * under the body as fast as the body goes ahead.
 */
export const CYCLE_LEGS = 4 * Math.sin(LEG_SWING);

const VERTEX = /* glsl */ `
uniform highp sampler2D uMesh;
uniform vec3 uPivot[ROWS * ${PART_COUNT}];
uniform vec3 uSwing[ROWS];
uniform float uLegs[ROWS];
uniform vec3 uSkin[${SKIN_TONES.length}];
uniform vec3 uCloth[${CLOTH_DYES.length}];
uniform vec3 uHair[${HAIR_COLORS.length}];
uniform float uPlanetRadius;
uniform float uTime;
attribute float vertexId;
attribute vec4 iPos;
attribute vec4 iFacing;
attribute vec4 iMotion;
attribute vec4 iLook;
attribute vec2 iOwn;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vFade;
varying highp vec3 vWorld;
${FOG_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${CLOUD_SHADOW_GLSL}
#endif
#ifdef ${SHADOW_DEFINE}
${SHADOW_PLACE_GLSL}
#endif
// Swing of a leg, -1..1: the foot on the ground goes back evenly.
float gait(float phase) {
  return asin(0.96 * sin(phase)) * ${f(1 / Math.asin(0.96))};
}
void main() {
  int row = int(iLook.x + 0.5);
  int column = int(vertexId + 0.5);
  vec4 a = texelFetch(uMesh, ivec2(column, 2 * row), 0);
  vec4 b = texelFetch(uMesh, ivec2(column, 2 * row + 1), 0);
  vec3 p = a.xyz;
  int part = int(a.w + 0.5);
  float phase = iMotion.x;
  float walk = iMotion.y;
  float idle = 1.0 - walk;
  float own = iOwn.x * 60.0;
  vec3 pivot = uPivot[row * ${PART_COUNT} + part];
  // Left leg and right arm go together.
  float leg = gait(phase) * ${f(LEG_SWING)} * walk;
  float turn = 0.0;
  float lift = 0.0;
  if (part == ${PART.LegLeft} || part == ${PART.LegRight}) {
    float side = part == ${PART.LegLeft} ? 1.0 : -1.0;
    turn = side * leg;
    // The foot that goes forward leaves the ground.
    lift = max(side * cos(phase), 0.0) * 0.09 * walk * uLegs[row] * (1.0 - p.y / pivot.y);
  } else if (part == ${PART.ArmLeft} || part == ${PART.ArmRight} || part == ${PART.Carried}) {
    vec3 far = uSwing[row];
    float reach = part == ${PART.ArmLeft} ? -far.x : part == ${PART.ArmRight} ? far.y : far.z;
    turn = reach * (sin(phase) * walk + 0.12 * sin(uTime * 0.9 + own) * idle);
  } else if (part == ${PART.Head}) {
    // They look around while they stand, now and then.
    float look = sin(uTime * 0.31 + own) + sin(uTime * 0.53 + own * 1.7);
    float yaw = 0.55 * clamp(look, -1.0, 1.0) * idle;
    // Whoever carries a basket on the head keeps it still.
    yaw *= uSwing[row].y == 0.0 ? 0.0 : 1.0;
    vec2 d = p.xz - pivot.xz;
    p.xz = pivot.xz + vec2(cos(yaw) * d.x - sin(yaw) * d.y, sin(yaw) * d.x + cos(yaw) * d.y);
  }
  vec2 d = p.xy - pivot.xy;
  p.xy = pivot.xy + vec2(cos(turn) * d.x - sin(turn) * d.y, sin(turn) * d.x + cos(turn) * d.y);
  p.y += lift;
  // Hips sink as the legs open, so that the foot stays on the ground.
  p.y -= uLegs[row] * (1.0 - cos(leg));
  // Breath, and the weight from one foot to the other.
  float up01 = clamp(p.y / (2.2 * uLegs[row]), 0.0, 1.0);
  p.y += 0.008 * sin(uTime * 1.9 + own) * up01 * idle;
  p.z += (0.03 * sin(uTime * 0.6 + own * 1.3) * idle + 0.018 * cos(phase) * walk) * up01;
  p.x += 0.04 * up01 * walk;
  // Feet on the slope, legs upright.
  p.y += p.x * iMotion.z + p.z * iMotion.w;
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec3 center = cameraPosition + iPos.xyz * toWorld;
  vec3 up = normalize(center);
  vec3 right = cross(iFacing.xyz, up);
  vec3 off = (iFacing.xyz * p.x + up * p.y + right * p.z) * iPos.w;
  vOffset = off;
  vUp = up;
  int paint = int(b.w + 0.5);
  vAlbedo = paint == ${PAINT.Skin} ? uSkin[int(iLook.y + 0.5)]
    : paint == ${PAINT.Cloth} ? uCloth[int(iLook.z + 0.5)] * iOwn.y
    : paint == ${PAINT.Hair} ? uHair[int(iLook.w + 0.5)] : b.rgb;
  // Under the fog of war (M4-01) nobody is seen.
  vFade = iFacing.w * fogLife(fogValue(up));
  vWorld = center + off * toWorld;
#ifdef ${QUALITY_DEFINE}
  vCloudShade = cloudShade(center);
#endif
#ifdef ${SHADOW_DEFINE}
  castShadow(vWorld, vFade);
#else
  // Camera-relative: no float jitter however close.
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * (iPos.xyz + off) * toWorld, 1.0);
#endif
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vFade;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${SHADOW_GLSL}
#endif
void main() {
  // Fades are a fine dither, as the animals'.
  highp float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (vFade < 0.995 && vFade <= grain) discard;
  highp vec3 facet = cross(dFdx(vOffset), dFdy(vOffset));
  highp float area = length(facet);
  mediump vec3 up = normalize(vUp);
  mediump vec3 n = area > 0.0 ? facet / area : up;
  mediump vec3 V = normalize(cameraPosition - vWorld);
  if (dot(n, V) < 0.0) n = -n;
  mediump float cosSun = dot(up, uSunDir);
  mediump vec3 sun = sunlightColor(cosSun);
#ifdef ${QUALITY_DEFINE}
  sun *= 1.0 - vCloudShade;
  sun = sun * (1.0 - modelShadow(vWorld, n));
#endif
  mediump vec3 col = vAlbedo *
    (sun * max(dot(n, uSunDir), 0.0) + ambientColor(cosSun) * (0.75 + 0.25 * dot(n, up)));
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius,
    skyColor(cosSun), hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const colors = (list: readonly number[]): THREE.Vector3[] =>
  list.map((c) => new THREE.Vector3(...hexToLinearRgb(c)));

export function createPeopleMaterial(
  name: string,
  meshes: PeopleMeshes,
  uniforms: PlanetUniforms,
  time: THREE.IUniform<number>,
): THREE.ShaderMaterial {
  const texture = new THREE.DataTexture(
    meshes.texels,
    meshes.vertexCount,
    2 * meshes.rows,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.needsUpdate = true;
  const shared = uniforms.values;
  return uniforms.quality.add(
    new THREE.ShaderMaterial({
      name,
      defines: { ROWS: meshes.rows },
      uniforms: {
        uMesh: { value: texture },
        uPivot: { value: meshes.pivots },
        uSwing: { value: meshes.swing },
        uLegs: { value: meshes.legs },
        uSkin: { value: colors(SKIN_TONES) },
        uCloth: { value: colors(CLOTH_DYES) },
        uHair: { value: colors(HAIR_COLORS) },
        uSunDir: shared.uSunDir,
        uFlash: shared.uFlash,
        uGround: shared.uGround,
        uPlanetRadius: shared.uPlanetRadius,
        uFogMap: shared.uFogMap,
        uFogOn: shared.uFogOn,
        uFogMix: shared.uFogMix,
        ...cloudFieldUniforms(uniforms),
        ...shadowUniforms(uniforms),
        uTime: time,
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.DoubleSide,
    }),
  );
}
