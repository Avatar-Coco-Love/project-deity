/**
 * The one shader of the ambient life (M3-16). Everything moves here, from the seeds of each
 * individual and two clocks that run from 0 to 1 over `AMBIENT_WRAP_S`: every motion repeats a
 * whole number of times in that span, so the clocks wrap without a jump and never lose precision.
 * Premultiplied alpha: opaque things blend, fireflies (alpha 0) add light, in the same draw call.
 */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { ATMOSPHERE_GLSL, glslFloat as f } from '../atmosphere';
import { FOG_GLSL } from '../fog';
import type { InstanceAttributeSpec } from '../instancing';
import type { PlanetUniforms } from '../planetMaterials';
import { WATER_GLSL } from '../water';
import { AMBIENT_MOTIONS, AMBIENT_WRAP_S, type AmbientKind, BOB_M } from './kinds';
import { AMBIENT_PART, AMBIENT_VERTICES_EACH, shapeTexels } from './shapes';

/** The floats of `population.ts` (`STRIDE`), in order. */
export const AMBIENT_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iSeed', itemSize: 4, type: 'float32' },
  { name: 'iState', itemSize: 4, type: 'float32' },
  { name: 'iVector', itemSize: 4, type: 'float32' },
  { name: 'iColor', itemSize: 3, type: 'float32' },
  { name: 'iMember', itemSize: 2, type: 'float32' },
];

/** Camera distance (m) over which ground life and birds fade out. */
const GROUND_FADE_M: readonly [number, number] = [75, 125];
const SKY_FADE_M: readonly [number, number] = [330, 470];
/** Individuals come and go one by one: each over this share of its kind's activity. */
const SPREAD = 0.3;

const motion = (name: (typeof AMBIENT_MOTIONS)[number]): number => AMBIENT_MOTIONS.indexOf(name);

const VERTEX = /* glsl */ `
uniform highp sampler2D uShapes;
uniform vec4 uKind[KINDS];
uniform vec4 uKind2[KINDS];
uniform float uActivity[KINDS];
uniform vec2 uClock;
uniform vec3 uAnchor;
uniform vec3 uDrift;
uniform float uFocal;
uniform float uPlanetRadius;
attribute float vertexId;
attribute vec4 iPos;
attribute vec4 iSeed;
attribute vec4 iState;
attribute vec4 iVector;
attribute vec3 iColor;
attribute vec2 iMember;
varying highp vec3 vOffset;
varying highp vec3 vWorld;
varying mediump vec3 vUp;
varying mediump vec4 vAlbedo;
varying mediump float vDepthM;
varying mediump float vFlash;
varying mediump vec2 vGlow;
const float TAU = 6.28318530718;
${FOG_GLSL}

vec3 luckOf(float seed, float n) {
  uvec3 v = uvec3(floatBitsToUint(seed), uint(int(n)), 0x9e3779b9u);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777216.0;
}
/** A turn (radians) that repeats "times" (rounded) per round of the clock. */
float turn(float times, float t, float phase) {
  return TAU * fract(floor(times + 0.5) * t + phase);
}
/** Wandering round home, metres east (x) and north (z). */
vec2 wander(float t, float range, float cycles) {
  float a = turn(cycles * (0.75 + 0.5 * iSeed.x), t, iSeed.y);
  float b = turn(cycles * (1.6 + 0.8 * iSeed.z), t, iSeed.x);
  float s = iSeed.z < 0.5 ? 1.0 : -1.0;
  return range * vec2(0.7 * sin(a) + 0.3 * sin(b), s * (0.65 * cos(a) + 0.35 * cos(b + 1.3)));
}
vec3 waypoint(float n, float cycles) {
  vec3 l = luckOf(iSeed.x, mod(n, cycles));
  return vec3(2.0 * l.x - 1.0, l.y - 0.5, 2.0 * l.z - 1.0);
}

void main() {
  int row = int(iState.x + 0.5);
  vec4 k = uKind[row];
  vec4 k2 = uKind2[row];
  int way = int(k.x + 0.5);
  float range = k.y;
  float cycles = k.z;
  vec4 a = texelFetch(uShapes, ivec2(int(vertexId + 0.5), 2 * row), 0);
  vec4 b = texelFetch(uShapes, ivec2(int(vertexId + 0.5), 2 * row + 1), 0);
  vec3 p = a.xyz;
  int part = int(a.w + 0.1);
  bool tinted = fract(a.w + 0.1) > 0.3;
  float t = uClock.x;
  float own = iSeed.w;

  vec3 up = normalize(iPos.xyz + uAnchor + cameraPosition * (${f(PLANET_RADIUS_M)} / uPlanetRadius));
  vec3 east = normalize(abs(up.y) < 0.99 ? vec3(up.z, 0.0, -up.x) : vec3(0.0, up.z, -up.y));
  vec3 north = cross(up, east);

  // Where it is (from home, m) and where it is heading.
  vec3 at = vec3(0.0);
  vec3 ahead = east;
  float fade = 1.0;
  float roll = 0.0;
  float flap = turn(k.w * ${f(AMBIENT_WRAP_S)} * (0.88 + 0.24 * own), uClock.y, own * 7.0);
  float spread = 0.0;
  vFlash = 0.0;
  if (way == ${motion('flutter')} || way == ${motion('glow')}) {
    vec2 w = wander(t, range, cycles);
    vec2 w1 = wander(t + 0.25 / ${f(AMBIENT_WRAP_S)}, range, cycles) - w;
    float bob = turn(1.1 * ${f(AMBIENT_WRAP_S)} * (0.8 + 0.4 * own), t, own);
    at = east * w.x + north * w.y;
    at += up * (dot(at, iVector.xyz) + ${f(BOB_M.flutter[0])} * sin(bob) + ${f(BOB_M.flutter[1])} * sin(turn(cycles * 3.0, t, iSeed.z)));
    ahead = normalize(east * w1.x + north * w1.y + 0.0001 * east);
    roll = 0.25 * sin(bob + 1.0);
    // Wings up and down, now and then a glide.
    float glide = smoothstep(0.75, 0.95, sin(turn(40.0 + 20.0 * own, t, iSeed.x)));
    spread = mix(0.45 + 0.85 * sin(flap), 0.3, glide);
  } else if (way == ${motion('dart')}) {
    float s = cycles * t + iSeed.y * cycles;
    float n = floor(s);
    vec3 w0 = waypoint(n - 1.0, cycles);
    vec3 w1 = waypoint(n, cycles);
    vec3 w2 = waypoint(n + 1.0, cycles);
    // A quick dash, then hovering; it turns to the next place before it goes.
    float g = smoothstep(0.0, 0.42, fract(s));
    vec3 w = mix(w0, w1, g);
    at = (east * w.x + north * w.z) * range;
    // Level: its home is as high as the highest ground or water of its beat asks for.
    at += up * (w.y * ${f(2 * BOB_M.dart[0])} + ${f(BOB_M.dart[1])} * sin(turn(400.0, t, own)));
    vec2 d1 = normalize((w1 - w0).xz + 0.0001);
    vec2 d2 = normalize((w2 - w1).xz + 0.0001);
    vec2 d = mix(d1, d2, smoothstep(0.75, 1.0, fract(s)));
    ahead = normalize(east * d.x + north * d.y + 0.0001 * up);
    ahead = normalize(ahead - up * dot(ahead, up));
    spread = 0.12 + 0.28 * sin(flap);
  } else if (way == ${motion('swim')}) {
    float tt = t - iMember.x;
    vec2 w = wander(tt, range, cycles);
    vec2 w1 = wander(tt + 0.4 / ${f(AMBIENT_WRAP_S)}, range, cycles) - w;
    ahead = normalize(east * w1.x + north * w1.y + 0.0001 * east);
    at = east * w.x + north * w.y + cross(ahead, up) * iMember.y;
    p.z += sin(flap - (0.5 - p.x) * 3.6) * 0.2 * (0.55 - p.x) * (0.55 - p.x);
    // A turning flank catches the sun.
    float r = sin(turn(38.0 + 30.0 * own, t, own * 5.0));
    roll = 0.8 * smoothstep(0.93, 1.0, r);
    vFlash = smoothstep(0.965, 1.0, r);
  } else if (way == ${motion('fall')}) {
    float s = cycles * t + iSeed.x;
    vec3 l = luckOf(iSeed.y, mod(floor(s), cycles));
    float u = fract(s);
    // Down in four fifths of the time, then it lies on the ground.
    float left = 1.0 - min(u / 0.8, 1.0);
    float seconds = 0.8 * ${f(AMBIENT_WRAP_S)} / cycles;
    vec2 home = range * (2.0 * l.xy - 1.0);
    float swing = TAU * (l.z + u * 5.0);
    at = east * (home.x + left * 0.9 * sin(swing)) + north * (home.y + left * 0.9 * cos(swing * 0.8));
    at += up * (dot(at, iVector.xyz) + 0.06 + left * iState.z) - uDrift * (left * seconds);
    ahead = normalize(east * cos(swing * 0.6) + north * sin(swing * 0.6));
    // It rocks and turns over on the way.
    roll = min(left * 6.0, 1.0) * (1.1 * sin(swing * 1.7) + TAU * l.x * left * 2.0);
    fade = smoothstep(0.0, 0.07, u) * (1.0 - smoothstep(0.93, 1.0, u));
  } else {
    float s = fract(cycles * t + iSeed.x);
    vec3 along = normalize(iVector.xyz);
    vec3 side = cross(along, up);
    float bend = (iSeed.y - 0.5) * 90.0;
    float slope = 4.0 * iVector.w * (1.0 - 2.0 * s);
    at = iVector.xyz * s + up * (iVector.w * 4.0 * s * (1.0 - s)) + side * (bend * sin(3.14159 * s));
    at += side * iMember.y - along * iMember.x + up * 0.7 * sin(turn(50.0, t, own));
    ahead = normalize(iVector.xyz + up * slope + side * (bend * 3.14159 * cos(3.14159 * s)));
    roll = clamp(-bend / 60.0, -0.5, 0.5) * sin(3.14159 * s);
    fade = smoothstep(0.0, 0.07, s) * (1.0 - smoothstep(0.93, 1.0, s));
    // Beats in bursts, glides between them.
    float beat = smoothstep(-0.3, 0.3, sin(turn(45.0 + 15.0 * iSeed.z, t, iSeed.z + 0.08 * own)));
    spread = 0.22 + 0.72 * beat * sin(flap);
  }

  vec3 center = iPos.xyz + uAnchor + at;
  float dist = length(center);
  float size = iPos.w * clamp(k2.x * dist / (uFocal * iPos.w), 1.0, k2.y);
  // Out one by one as the kind's activity rises; gone with distance and right at the eye.
  float out1 = clamp((uActivity[row] * (1.0 + ${f(SPREAD)}) - own) / ${f(SPREAD)}, 0.0, 1.0);
  bool sky = way == ${motion('fly')};
  vec2 far = sky ? vec2(${f(SKY_FADE_M[0])}, ${f(SKY_FADE_M[1])}) : vec2(${f(GROUND_FADE_M[0])}, ${f(GROUND_FADE_M[1])});
  fade *= iState.y * out1 * (1.0 - smoothstep(far.x, far.y, dist)) *
    smoothstep(1.5 * size, 5.0 * size, dist);

  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  // Nothing lives in sight under the fog of war (M4-01), passing birds included.
  fade *= fogLife(fogValue(normalize(cameraPosition + center * toWorld)));
  if (fade <= 0.004) {
    // Nothing to rasterize.
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vGlow = vec2(9.0);
  if (way == ${motion('glow')}) {
    // Slow pulses, dark in between.
    float pulse = sin(turn(${f(AMBIENT_WRAP_S)} * k.w * (0.8 + 0.4 * own), t, own * 3.0));
    fade *= 0.06 + 0.94 * smoothstep(0.0, 0.7, pulse);
    vGlow = p.xy;
    vOffset = vec3(p.xy * size, 0.0);
    gl_Position = projectionMatrix * vec4((mat3(viewMatrix) * center + vOffset) * toWorld, 1.0);
  } else {
    if (part != ${AMBIENT_PART.Body}) {
      float ang = spread;
      float reach = abs(p.z);
      float inner = part == ${AMBIENT_PART.OuterWing} ? 0.24 : 0.0;
      // The outer wing trails the inner one.
      float outer = reach - inner;
      float ang2 = inner > 0.0 ? spread * 0.4 + 0.45 * sin(flap - 1.2) * step(0.12, abs(spread - 0.1)) : ang;
      p.y += sin(ang) * (inner > 0.0 ? inner : reach) + (inner > 0.0 ? sin(ang2) * outer : 0.0);
      p.z = sign(p.z) * (cos(ang) * (inner > 0.0 ? inner : reach) + (inner > 0.0 ? cos(ang2) * outer : 0.0));
    }
    float cr = cos(roll);
    float sr = sin(roll);
    p.yz = vec2(cr * p.y - sr * p.z, sr * p.y + cr * p.z);
    vec3 right = normalize(cross(ahead, up));
    vec3 top = cross(right, ahead);
    vOffset = (ahead * p.x + top * p.y + right * p.z) * size;
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * (center + vOffset) * toWorld, 1.0);
  }
  vUp = up;
  vAlbedo = vec4(tinted ? iColor * b.rgb : b.rgb, b.a * fade);
  vDepthM = iState.w;
  vWorld = cameraPosition + (center + vOffset) * toWorld;
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
varying highp vec3 vOffset;
varying highp vec3 vWorld;
varying mediump vec3 vUp;
varying mediump vec4 vAlbedo;
varying mediump float vDepthM;
varying mediump float vFlash;
varying mediump vec2 vGlow;
${ATMOSPHERE_GLSL}
${WATER_GLSL}
void main() {
  if (vGlow.x < 5.0) {
    // A firefly: a bright core in a soft halo, added to what is behind it.
    mediump float d = length(vGlow);
    if (d >= 1.0) discard;
    mediump float halo = (1.0 - d) * (1.0 - d);
    mediump float core = 1.0 - smoothstep(0.1, 0.24, d);
    gl_FragColor = vec4((vAlbedo.rgb * halo * 0.5 + mix(vAlbedo.rgb, vec3(1.0), 0.5) * core) * vAlbedo.a, 0.0);
    return;
  }
  // highp: a pixel spans millimetres close up, and the product of two is 0 in 16 bits.
  highp vec3 facet = cross(dFdx(vOffset), dFdy(vOffset));
  highp float area = length(facet);
  mediump vec3 up = normalize(vUp);
  mediump vec3 n = area > 0.0 ? facet / area : up;
  mediump vec3 V = normalize(cameraPosition - vWorld);
  if (dot(n, V) < 0.0) n = -n;
  mediump float cosSun = dot(up, uSunDir);
  mediump vec3 sun = sunlightColor(cosSun);
  mediump vec3 ambient = ambientColor(cosSun);
  mediump vec3 sky = skyColor(cosSun);
  // Wings and leaves are thin: light comes through them.
  mediump vec3 light = sun * (0.3 + 0.7 * abs(dot(n, uSunDir))) + ambient * (0.8 + 0.2 * dot(n, up));
  mediump vec3 col = mix(vAlbedo.rgb, vec3(0.9), 0.85 * vFlash) * light;
  if (vDepthM > 0.0) {
    col = waterShade(col, vDepthM / max(dot(up, V), 0.05), up, V, sun, ambient, sky);
    col += sun * vFlash * 0.2;
  }
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius, sky,
    hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * vAlbedo.a, vAlbedo.a);
}
`;

/** Uniforms the layer writes every frame. */
export interface AmbientUniforms {
  /** Motion and wing-beat clocks, each a share of `AMBIENT_WRAP_S` in [0, 1). */
  readonly uClock: THREE.IUniform<THREE.Vector2>;
  /** The anchor of the positions relative to the camera, m. */
  readonly uAnchor: THREE.IUniform<THREE.Vector3>;
  /** Wind that carries the leaves, m/s, world axes. */
  readonly uDrift: THREE.IUniform<THREE.Vector3>;
  /** CSS pixels per unit of size over distance. */
  readonly uFocal: THREE.IUniform<number>;
  /** Share of each kind that is out. */
  readonly uActivity: THREE.IUniform<Float32Array>;
}

export function createAmbientMaterial(
  kinds: readonly AmbientKind[],
  planet: PlanetUniforms,
): { material: THREE.ShaderMaterial; uniforms: AmbientUniforms; shapes: THREE.DataTexture } {
  const texels = new Float32Array(2 * 4 * AMBIENT_VERTICES_EACH * kinds.length);
  kinds.forEach((kind, i) =>
    texels.set(shapeTexels(kind.shape), i * 2 * 4 * AMBIENT_VERTICES_EACH),
  );
  const shapes = new THREE.DataTexture(
    texels,
    AMBIENT_VERTICES_EACH,
    2 * kinds.length,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  shapes.needsUpdate = true;
  const uniforms: AmbientUniforms = {
    uClock: { value: new THREE.Vector2() },
    uAnchor: { value: new THREE.Vector3() },
    uDrift: { value: new THREE.Vector3() },
    uFocal: { value: 1 },
    uActivity: { value: new Float32Array(kinds.length) },
  };
  const material = new THREE.ShaderMaterial({
    name: 'ambient',
    defines: { KINDS: kinds.length },
    uniforms: {
      ...uniforms,
      uShapes: { value: shapes },
      uKind: {
        value: kinds.map(
          (k) => new THREE.Vector4(AMBIENT_MOTIONS.indexOf(k.motion), k.rangeM, k.cycles, k.beatHz),
        ),
      },
      uKind2: { value: kinds.map((k) => new THREE.Vector4(k.minPx, k.maxBoost, 0, 0)) },
      uSunDir: planet.values.uSunDir,
      uFlash: planet.values.uFlash,
      uGround: planet.values.uGround,
      uPlanetRadius: planet.values.uPlanetRadius,
      uFogMap: planet.values.uFogMap,
      uFogOn: planet.values.uFogOn,
      uFogMix: planet.values.uFogMix,
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  return { material, uniforms, shapes };
}
