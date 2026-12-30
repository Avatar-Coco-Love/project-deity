/** Shaders of the wildlife (M3-08): animals and the markers that stand for a group from afar. */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { ATMOSPHERE_GLSL, glslFloat as f } from '../atmosphere';
import { CLOUD_SHADOW_GLSL } from '../cloudField';
import { FOG_GLSL } from '../fog';
import { type PlanetUniforms, cloudFieldUniforms } from '../planetMaterials';
import { QUALITY_DEFINE } from '../quality';
import { SHADOW_DEFINE, SHADOW_GLSL, SHADOW_PLACE_GLSL } from '../shadowFormulas';
import { shadowUniforms } from '../shadows';
import { WATER_GLSL } from '../water';
import type { InstanceAttributeSpec } from '../instancing';
import { type MeshTable, PART } from './meshes';

/**
 * Per animal: camera-relative position (m) and size (m per body length); facing and opacity;
 * animation (phase, stride, head down, water over a fish in m); coat colour (relative) and mesh row; ground slope
 * ahead and to the right, bank, luck.
 */
export const ANIMAL_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iFacing', itemSize: 4, type: 'float32' },
  { name: 'iAnim', itemSize: 4, type: 'float32' },
  { name: 'iTint', itemSize: 4, type: 'float32' },
  { name: 'iTilt', itemSize: 4, type: 'float32' },
];

const LEG_PHASES = `float[5](0.0, 0.0, ${f(Math.PI)}, ${f(1.15 * Math.PI)}, ${f(0.15 * Math.PI)})`;

const VERTEX = /* glsl */ `
uniform highp sampler2D uMesh;
uniform vec3 uPivot[ROWS];
uniform float uPlanetRadius;
uniform float uTime;
attribute float vertexId;
attribute vec4 iPos;
attribute vec4 iFacing;
attribute vec4 iAnim;
attribute vec4 iTint;
attribute vec4 iTilt;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vFade;
varying mediump float vDepthM;
varying highp vec3 vWorld;
${FOG_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${CLOUD_SHADOW_GLSL}
#endif
#ifdef ${SHADOW_DEFINE}
${SHADOW_PLACE_GLSL}
#endif
void main() {
  int row = int(iTint.w + 0.5);
  int column = int(vertexId + 0.5);
  vec4 a = texelFetch(uMesh, ivec2(column, 2 * row), 0);
  vec4 b = texelFetch(uMesh, ivec2(column, 2 * row + 1), 0);
  vec3 p = a.xyz;
  int part = int(a.w + 0.1);
  bool coat = fract(a.w + 0.1) > 0.3;
  float w = b.w;
  float phase = iAnim.x;
  float stride = iAnim.y;
#if PLAN == 0
  if (part >= ${PART.LegFrontLeft} && part <= ${PART.LegBackRight}) {
    // Walk: diagonal pairs swing together; a foot lifts while it goes forward.
    float s = phase + ${LEG_PHASES}[part];
    p.x += sin(s) * stride * 0.2 * w;
    p.y += max(cos(s), 0.0) * stride * 0.1 * w;
  } else {
    p.y += abs(sin(phase)) * stride * 0.025;
    if (part == ${PART.Head}) {
      vec3 pivot = uPivot[row];
      float nibble = 0.05 * sin(uTime * 3.1 + iTilt.w * 40.0) * iAnim.z;
      float down = -pivot.z * iAnim.z + nibble + 0.07 * sin(phase * 2.0) * stride +
        0.05 * sin(uTime * 0.7 + iTilt.w * 50.0) * (1.0 - iAnim.z);
      vec2 d = p.xy - pivot.xy;
      float c = cos(down);
      float s = sin(down);
      p.xy = pivot.xy + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
    } else if (part == ${PART.Tail}) {
      p.z += sin(uTime * 2.3 + iTilt.w * 60.0) * 0.07 * w;
    }
  }
  // Feet on the slope, legs upright.
  p.y += p.x * iTilt.x + p.z * iTilt.y;
#elif PLAN == 1
  if (part == ${PART.Wing}) {
    // The outer wing follows the inner one a little late.
    float reach = abs(p.z);
    float beat = sin(phase) * w + 0.45 * sin(phase - 1.1) * w * w;
    p.y += (beat * stride + 0.12 * w) * reach * 0.75;
    p.z *= 1.0 - 0.18 * abs(beat) * stride;
  } else {
    p.y -= sin(phase) * stride * 0.04;
  }
  float cb = cos(iTilt.z);
  float sb = sin(iTilt.z);
  p.yz = vec2(cb * p.y - sb * p.z, sb * p.y + cb * p.z);
#else
  p.z += sin(phase - (0.5 - p.x) * 4.5) * 0.13 * w * stride;
#endif
  vec3 center = cameraPosition + iPos.xyz * (uPlanetRadius / ${f(PLANET_RADIUS_M)});
  vec3 up = normalize(center);
  vec3 right = cross(iFacing.xyz, up);
  vec3 off = (iFacing.xyz * p.x + up * p.y + right * p.z) * iPos.w;
  vOffset = off;
  vUp = up;
  vAlbedo = b.rgb * (coat ? iTint.rgb : vec3(1.0)) * (0.86 + 0.28 * iTilt.w);
  // Under the fog of war (M4-01) there are no animals.
  vFade = iFacing.w * fogLife(fogValue(up));
  vDepthM = iAnim.w;
  vWorld = center + off * (uPlanetRadius / ${f(PLANET_RADIUS_M)});
#ifdef ${QUALITY_DEFINE}
  vCloudShade = cloudShade(center);
#endif
#ifdef ${SHADOW_DEFINE}
  castShadow(vWorld, vFade);
#else
  // Camera-relative: no float jitter however close.
  gl_Position = projectionMatrix *
    vec4(mat3(viewMatrix) * (iPos.xyz + off) * (uPlanetRadius / ${f(PLANET_RADIUS_M)}), 1.0);
#endif
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vFade;
varying mediump float vDepthM;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
${WATER_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${SHADOW_GLSL}
#endif
void main() {
  // Fades are a fine dither, so animals stay opaque (depth, one draw call).
  highp float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (vFade < 0.995 && vFade <= grain) discard;
  // highp: close up a pixel spans millimetres, and the product of two such steps is 0 in 16 bits.
  highp vec3 facet = cross(dFdx(vOffset), dFdy(vOffset));
  highp float area = length(facet);
  mediump vec3 up = normalize(vUp);
  mediump vec3 n = area > 0.0 ? facet / area : up;
  mediump vec3 V = normalize(cameraPosition - vWorld);
  if (dot(n, V) < 0.0) n = -n;
  mediump float nUp = dot(n, up);
  mediump float cosSun = dot(up, uSunDir);
  mediump vec3 sun = sunlightColor(cosSun);
#ifdef ${QUALITY_DEFINE}
  sun *= 1.0 - vCloudShade;
  sun = sun * (1.0 - modelShadow(vWorld, n));
#endif
  mediump vec3 ambient = ambientColor(cosSun);
  mediump vec3 sky = skyColor(cosSun);
  mediump vec3 col = vAlbedo * (sun * max(dot(n, uSunDir), 0.0) + ambient * (0.75 + 0.25 * nUp));
#if PLAN == 2
  // Seen through the water over it, like the sea floor.
  col = waterShade(col, vDepthM / max(dot(up, V), 0.05), up, V, sun, ambient, sky);
#endif
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius, sky,
    hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Material of one body plan's pool; its base geometry carries only a `vertexId`. */
export function createAnimalMaterial(
  table: MeshTable,
  uniforms: PlanetUniforms,
  time: THREE.IUniform<number>,
): THREE.ShaderMaterial {
  const texture = new THREE.DataTexture(
    table.texels,
    table.vertexCount,
    2 * table.rows,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.needsUpdate = true;
  const shared = uniforms.values;
  return uniforms.quality.add(
    new THREE.ShaderMaterial({
      name: `wildlife-${table.plan}`,
      defines: {
        PLAN: table.plan === 'quadruped' ? 0 : table.plan === 'bird' ? 1 : 2,
        ROWS: table.rows,
      },
      uniforms: {
        uMesh: { value: texture },
        uPivot: {
          value: Array.from(
            { length: table.rows },
            (_, i) => new THREE.Vector3(...(table.pivots[i] ?? [0, 0, 0])),
          ),
        },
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

/** Base geometry of a pool: vertex numbers only (the vertices are in the mesh table). */
export function animalGeometry(vertexCount: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  // `position` is required by three.js; the shader ignores it.
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * vertexCount), 3));
  g.setAttribute(
    'vertexId',
    new THREE.BufferAttribute(
      Float32Array.from({ length: vertexCount }, (_, i) => i),
      1,
    ),
  );
  return g;
}

/** Per marker: camera-relative position (m) and radius (px); trail end (m); colour and opacity. */
export const MARKER_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iTrail', itemSize: 3, type: 'float32' },
  { name: 'iColor', itemSize: 4, type: 'float32' },
];

/** Longest trail on screen, CSS px. */
const TRAIL_MAX_PX = 16;
/** Markers are drawn as if this much (m) nearer, so the ground they stand on does not hide them. */
const MARKER_LIFT_M = 90;

const MARKER_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec2 uHalfViewport;
attribute vec4 iPos;
attribute vec3 iTrail;
attribute vec4 iColor;
varying highp vec2 vPx;
varying mediump float vLength;
varying mediump float vRadius;
varying mediump vec4 vColor;
${FOG_GLSL}
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  float seen = fogLife(fogValue(normalize(cameraPosition + iPos.xyz * toWorld)));
  if (seen <= 0.0) {
    // Under the fog of war (M4-01): nothing to rasterize.
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  mat4 P = projectionMatrix;
  mat3 V = mat3(viewMatrix);
  vec4 head = P * vec4(V * iPos.xyz * toWorld, 1.0);
  vec4 tail = P * vec4(V * (iPos.xyz + iTrail) * toWorld, 1.0);
  vec2 h = head.xy / head.w * uHalfViewport;
  vec2 d = tail.w > 0.0 ? tail.xy / tail.w * uHalfViewport - h : vec2(0.0);
  float len = length(d);
  vec2 along = len > 0.01 ? d / len : vec2(1.0, 0.0);
  len = min(len, ${f(TRAIL_MAX_PX)});
  float m = iPos.w + 2.0;
  vPx = vec2(mix(-m, len + m, position.x), mix(-m, m, position.y));
  vLength = len;
  vRadius = iPos.w;
  vColor = vec4(iColor.rgb, iColor.a * seen);
  vec2 at = h + along * vPx.x + vec2(-along.y, along.x) * vPx.y;
  float dist = length(iPos.xyz);
  vec4 near = P * vec4(V * iPos.xyz * toWorld * max(0.5, 1.0 - ${f(MARKER_LIFT_M)} / dist), 1.0);
  gl_Position = vec4(at / uHalfViewport, near.z / near.w, 1.0);
}
`;

const MARKER_FRAGMENT = /* glsl */ `
varying highp vec2 vPx;
varying mediump float vLength;
varying mediump float vRadius;
varying mediump vec4 vColor;
void main() {
  // A dot with a dark rim and a tapering trail.
  mediump float d = length(vPx);
  mediump float dot0 = 1.0 - smoothstep(vRadius - 0.6, vRadius + 0.4, d);
  mediump float rim = 1.0 - smoothstep(vRadius + 0.2, vRadius + 1.8, d);
  mediump float t = clamp(vPx.x / max(vLength, 0.01), 0.0, 1.0);
  mediump float half0 = vRadius * 0.75 * (1.0 - t);
  mediump float trail = vLength > 0.5 && vPx.x > 0.0 && vPx.x < vLength
    ? (1.0 - smoothstep(half0 - 0.4, half0 + 0.6, abs(vPx.y))) * (1.0 - t) * 0.55 : 0.0;
  mediump float light = max(dot0, trail);
  mediump float alpha = max(light, rim * 0.45);
  if (alpha <= 0.004) discard;
  gl_FragColor = vec4(vColor.rgb * light / max(alpha, 0.001), alpha * vColor.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createMarkerMaterial(
  uniforms: PlanetUniforms,
  halfViewport: THREE.IUniform<THREE.Vector2>,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'wildlife-markers',
    uniforms: {
      uPlanetRadius: uniforms.values.uPlanetRadius,
      uFogMap: uniforms.values.uFogMap,
      uFogOn: uniforms.values.uFogOn,
      uFogMix: uniforms.values.uFogMix,
      uHalfViewport: halfViewport,
    },
    vertexShader: MARKER_VERTEX,
    fragmentShader: MARKER_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/** A unit square: two triangles. */
export function markerGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3),
  );
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}
