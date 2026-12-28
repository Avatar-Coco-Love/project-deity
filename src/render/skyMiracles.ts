/**
 * What comes down from the sky at one place (M5-37): showers with their cloud, bolts of lightning
 * with the light they throw, and the black ground they leave. One draw call: soft quads of a few
 * kinds, blended with premultiplied colour, so that light and dark ones can share it. Render only.
 * See docs/systems/god-powers.md, "Rain and lightning".
 */

import * as THREE from 'three';
import { localPlane } from '../shared/localPlane';
import type { Vec3 } from '../shared/math';
import { hashToUnit } from '../shared/rng';
import { PLANET_RADIUS_M } from '../shared/scale';
import type { Tick } from '../shared/types';
import type { Scorch, Shower } from '../sim/miracles';
import { type SeasonWeights, type SurfaceSample, createSurfaceSample } from '../world/chunkSurface';
import { ATMOSPHERE_GLSL, glslFloat as f } from './atmosphere';
import { FOG_GLSL } from './fog';
import { InstancePool } from './instancing';
import type { PlanetUniforms } from './planetMaterials';

/** The most triangles of all of it, out of the reserve of 2k. */
export const SKY_MIRACLE_TRIANGLES = 1000;
/** Quads of a shower: veils of rain, and puffs of its cloud. */
const VEILS = 9;
const PUFFS = 18;
const SHOWER_QUADS = VEILS + PUFFS;
/** Pieces of the main stroke of a bolt, and of its branches together. */
const STROKE = 13;
const BRANCHES = 4;
const BRANCH = 4;
const BOLT_PUFFS = 6;
const BOLT_QUADS = STROKE + BRANCHES * BRANCH + BOLT_PUFFS + 3;
/** Bolts drawn at a time; the oldest gives way. */
const MOST_BOLTS = 3;
/** The rest is for the nearest showers. */
const MOST_QUADS = SKY_MIRACLE_TRIANGLES / 2;

/** Height of the foot and the middle of the cloud over the ground (metres). */
const RAIN_FROM_M = 185;
const CLOUD_M = 205;
/** Where a bolt starts. */
const BOLT_FROM_M = 230;
/** A shower appears in so many seconds, and ends within its last ticks. */
const APPEARS_S = 2.5;
const ENDS_TICKS = 100;
/** Seconds that a bolt, its cloud and the glow of the struck ground last. */
const BOLT_S = 0.75;
const BOLT_CLOUD_S = 3;
const EMBER_S = 5;
/** No more flashes over the whole picture than two a second, whatever strikes: some cannot bear it. */
const FLASH_APART_S = 0.5;
/** A flash lights the picture fully within the first, not at all beyond the second (metres). */
const FLASH_M = [400, 3000] as const;
/** Radius of a black place, and how far the light of a bolt falls on the ground (metres). */
export const SCORCH_M = 7;
const POOL_M = 90;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How strong a shower is at a tick: it thins out before it ends. */
export const showerShare = ({ until }: Pick<Shower, 'until'>, tick: number): number =>
  Math.min(1, Math.max(0, (until - tick) / ENDS_TICKS));

/** How much it rains on a camera `awayM` from the middle of a shower and `heightM` over its ground. */
export const rainOnCamera = (awayM: number, heightM: number, radiusM: number): number =>
  (1 - smooth(0.7 * radiusM, 1.05 * radiusM, awayM)) *
  (1 - smooth(RAIN_FROM_M * 1.2, RAIN_FROM_M * 2.4, heightM));

/** Light of a flash `ageS` after it began, 0-1: up at once, then gone in one breath. */
export const flashAt = (ageS: number): number =>
  ageS < 0 || ageS > BOLT_S ? 0 : (1 - ageS / BOLT_S) ** 2.5;

/** How bright the stroke itself is: it flares up once more on the way out. */
const strokeAt = (ageS: number): number =>
  ageS < 0 || ageS > BOLT_S ? 0 : Math.max(flashAt(ageS), 0.75 * flashAt(3 * (ageS - 0.2)));

/** Kinds of quads; the fraction of the number in the shader is its strength. */
const [SCORCH, POOL, VEIL, PUFF, LINE, GLOW, EMBER] = [0, 1, 2, 3, 4, 5, 6] as const;

const VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform float uPxM;
// Camera-relative place (m) and half width; second end, or an axis on the ground, and kind +
// strength; the other axis, or two numbers of chance and the half width there.
attribute vec4 iFrom;
attribute vec4 iTo;
attribute vec3 iMore;
varying mediump vec2 vAt;
varying mediump float vStrength;
varying mediump float vKind;
varying highp vec3 vMore;
varying highp vec3 vWorld;
varying mediump vec3 vUp;
varying highp vec2 vMetres;
varying mediump float vNear;
${FOG_GLSL}
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  float kind = floor(iTo.w);
  vKind = kind;
  vStrength = fract(iTo.w) / 0.98;
  vMore = iMore;
  vAt = position.xy;
  vec3 up = normalize(cameraPosition + iFrom.xyz * toWorld);
  vUp = up;
  vStrength *= fogLife(fogValue(up));
  vec3 at;
  float pull = 0.0;
  vMetres = vec2(0.0);
  if (kind < 1.5) {
    // On the ground, a little towards the camera.
    at = iFrom.xyz + iTo.xyz * position.x + iMore * position.y;
    pull = kind < 0.5 ? 0.9 + 0.004 * length(at) : 9.0;
  } else if (kind < 2.5 || (kind > 3.5 && kind < 4.5)) {
    // Between two ends, its side to the camera.
    vec3 along = iTo.xyz - iFrom.xyz;
    float t = position.y * 0.5 + 0.5;
    // Pieces of a bolt reach into each other, or the corners would gape.
    float join = kind > 3.5 ? 0.35 * iFrom.w / max(1.0, length(along)) : 0.0;
    at = iFrom.xyz + along * (t + position.y * join);
    float far = max(1.0, length(at));
    float wide = kind > 3.5 ? max(mix(iFrom.w, iMore.z, t), 1.3 * far * uPxM) : iFrom.w;
    vec3 side = cross(along, at);
    side = normalize(length(side) > 1e-3 ? side : vec3(1.0, 0.0, 0.0));
    at += side * position.x * wide;
    vMetres = vec2(position.x * wide, t * length(along));
  } else {
    mat3 toView = mat3(viewMatrix);
    vec3 right = vec3(toView[0][0], toView[1][0], toView[2][0]);
    vec3 top = vec3(toView[0][1], toView[1][1], toView[2][1]);
    float wide = kind > 3.5 ? max(iFrom.w, 2.0 * length(iFrom.xyz) * uPxM) : iFrom.w;
    at = iFrom.xyz + (right * position.x + top * position.y) * wide;
    vMetres = vec2(dot(right, up), dot(top, up));
    pull = kind > 5.5 ? 3.0 : kind > 4.5 ? 14.0 : 0.0;
  }
  float d = length(at);
  vNear = d;
  if (vStrength <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vWorld = cameraPosition + at * toWorld;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * at * toWorld, 1.0);
  if (pull > 0.0) {
    vec4 c = projectionMatrix * vec4(mat3(viewMatrix) * at * max(0.4, 1.0 - pull / d) * toWorld, 1.0);
    if (c.w > 0.0) gl_Position.z = c.z / c.w * gl_Position.w;
  }
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
uniform float uTime;
uniform float uSnow;
uniform float uPxM;
varying mediump vec2 vAt;
varying mediump float vStrength;
varying mediump float vKind;
varying highp vec3 vMore;
varying highp vec3 vWorld;
varying mediump vec3 vUp;
varying highp vec2 vMetres;
varying mediump float vNear;
${ATMOSPHERE_GLSL}
highp float hash2(highp vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
mediump float noise2(highp vec2 p) {
  highp vec2 i = floor(p);
  mediump vec2 t = fract(p);
  t = t * t * (3.0 - 2.0 * t);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), t.x),
    mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), t.x), t.y);
}
mediump float rainLines(highp vec2 m, highp float wide, highp float tall, highp float speed) {
  highp vec2 s = vec2(m.x / wide, m.y / tall + uTime * speed / tall);
  s.y += hash2(vec2(floor(s.x), vMore.x * 91.0)) * 7.0;
  highp vec2 cell = floor(s);
  mediump vec2 t = fract(s);
  mediump float on = step(0.45, hash2(cell + vMore.x * 17.0));
  mediump float thin = 1.0 - smoothstep(0.02, 0.16, abs(t.x - 0.5));
  return on * thin * smoothstep(0.0, 0.3, t.y) * (1.0 - smoothstep(0.6, 1.0, t.y));
}
void main() {
  mediump float cosSun = dot(vUp, uSunDir);
  mediump vec3 col = vec3(0.0);
  mediump float a = 0.0;
  // Light is added, whatever lies behind it.
  bool isLight = vKind > 3.5 || (vKind > 0.5 && vKind < 1.5);
  mediump float d = length(vAt);
  if (vKind < 0.5) {
    // Charred in the middle, with rays of ash.
    mediump float turn = atan(vAt.y, vAt.x);
    mediump float rays = noise2(vec2(turn * 3.5 + vMore.x * 40.0, d * 2.0)) * 0.55 +
      noise2(vAt * 5.0 + 9.0) * 0.35;
    a = (1.0 - smoothstep(0.42, 0.82, d + rays * 0.75 - 0.3)) * 0.9 * vStrength;
    mediump vec3 light = sunlightColor(cosSun) * max(cosSun, 0.0) + ambientColor(cosSun);
    col = mix(vec3(0.012, 0.011, 0.012), vec3(0.09, 0.085, 0.08), smoothstep(0.3, 0.9, d)) * light;
  } else if (vKind < 1.5) {
    mediump float g = max(0.0, 1.0 - d);
    col = vec3(0.62, 0.72, 1.0) * g * g * g * g * vStrength * 0.7;
  } else if (vKind < 2.5) {
    mediump float edge = 1.0 - vAt.x * vAt.x;
    mediump float high = vAt.y * 0.5 + 0.5;
    // Lines where they are wide enough to be seen, a veil of slanted shafts beyond.
    mediump float shafts = noise2(vec2(vMetres.x * 0.045 + vMetres.y * 0.012, vMore.x * 50.0));
    mediump float lines = max(rainLines(vMetres, 1.6, 26.0, 105.0), 0.7 * rainLines(vMetres + 7.0, 2.7, 34.0, 85.0));
    mediump float seen = (1.0 - smoothstep(0.12, 0.6, vNear * uPxM)) * (1.0 - uSnow);
    a = edge * edge * (0.2 + 0.32 * shafts + 0.34 * seen * lines) *
      smoothstep(0.0, 0.4, high) * (1.0 - smoothstep(0.8, 1.0, high));
    // From above it would be wedges: there the cloud and the rain on the screen tell of it.
    a *= 1.0 - smoothstep(0.5, 0.85, abs(dot(normalize(vWorld - cameraPosition), vUp)));
    // The camera is in it: the pass over the whole screen shows the rain there.
    a *= smoothstep(30.0, 150.0, vNear) * vStrength;
    mediump vec3 light = sunlightColor(cosSun) * 0.32 + ambientColor(cosSun) * 0.95;
    col = mix(vec3(0.62, 0.68, 0.76), vec3(0.95), uSnow) * light * (0.85 + 0.5 * seen * lines);
  } else if (vKind < 3.5) {
    mediump float puffy = noise2(vAt * 1.9 + vMore.x * 60.0 + uTime * 0.02) * 0.6 +
      noise2(vAt * 4.3 + vMore.x * 23.0 - uTime * 0.03) * 0.3;
    a = (1.0 - smoothstep(0.42, 1.0, d + (0.45 - puffy) * 0.8)) * vStrength * 0.8;
    a *= 1.0 - smoothstep(0.86, 1.0, d);
    // Seen from right above it is thin, so that what it rains on can be found.
    mediump float steep = abs(dot(normalize(vWorld - cameraPosition), vUp));
    a *= mix(1.0, 0.16, smoothstep(0.3, 0.85, steep)) * smoothstep(15.0, 110.0, vNear);
    // Dark at its foot, lit from above.
    mediump float lit = clamp(0.5 + 0.55 * dot(vAt, vMetres) + (puffy - 0.45) * 0.7, 0.0, 1.0);
    mediump vec3 light = sunlightColor(cosSun) * (0.1 + 0.62 * lit) + ambientColor(cosSun) * (0.55 + 0.5 * lit);
    col = mix(vec3(0.36, 0.39, 0.45), vec3(0.8, 0.82, 0.86), lit) * light;
    // Lightning within it.
    col += vec3(0.75, 0.82, 1.0) * vMore.y * (1.0 - 0.5 * d);
  } else if (vKind < 4.5) {
    mediump float x = abs(vAt.x);
    mediump float core = 1.0 - smoothstep(0.1, 0.34, x);
    mediump float halo = (1.0 - x) * (1.0 - x) * (1.0 - x);
    col = (vec3(1.0, 1.0, 1.0) * core * 2.6 + vec3(0.42, 0.5, 1.0) * halo * 0.6) * vStrength;
  } else {
    mediump float g = max(0.0, 1.0 - d);
    col = (vKind < 5.5 ? vec3(0.6, 0.7, 1.0) * g * g * g : vec3(1.0, 0.36, 0.08) * g * g) * vStrength;
  }
  if (isLight) {
    if (max(col.r, col.b) < 0.003) discard;
    gl_FragColor = vec4(col, 1.0);
  } else {
    if (a < 0.004) discard;
    mediump vec3 V = normalize(cameraPosition - vWorld);
    col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius,
      skyColor(cosSun), hazeAmount(dot(vUp, V)));
    gl_FragColor = vec4(col, 1.0);
  }
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // Premultiplied: light hides nothing.
  gl_FragColor = isLight ? vec4(gl_FragColor.rgb, 0.0) : vec4(gl_FragColor.rgb * a, a);
}
`;

export interface SkyMiracleFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Pixels per metre at 1 m. */
  readonly focal: number;
  readonly renderTick: number;
  /** Render clock and the time since the last frame (s). */
  readonly nowS: number;
  readonly dt: number;
  /** Moves while the time of the world does (s). */
  readonly rainS: number;
  /** What falls is snow. */
  readonly snow: boolean;
  readonly show: boolean;
}

export interface SkyMiracleStats {
  readonly showers: number;
  readonly bolts: number;
  readonly scorches: number;
  readonly triangles: number;
}

export interface SkyMiracleLayer {
  readonly object: THREE.Mesh;
  readonly stats: SkyMiracleStats;
  /** The same array changes nothing. Those of the first call are there at once. */
  setShowers(showers: readonly Shower[]): void;
  setScorches(scorches: readonly Scorch[]): void;
  /** A bolt comes down now. */
  strike(at: Vec3): void;
  /** How much it rains from showers on the camera, 0-1. */
  rainAt(camera: Vec3): number;
  /** Writes the light of a flash into `uFlash`, and the quads. */
  update(frame: SkyMiracleFrame): void;
  dispose(): void;
}

export interface SkyMiracleOptions {
  readonly radius: number;
  readonly uniforms: PlanetUniforms;
  /** The drawn terrain (`PlanetLod.surfaceAt`); false where none is drawn. */
  readonly surfaceAt: (
    x: number,
    y: number,
    z: number,
    season: SeasonWeights,
    rise: number,
    out: SurfaceSample,
  ) => boolean;
  /** Height of the full terrain over the radius (world units). */
  readonly surfaceHeight: (x: number, y: number, z: number) => number;
  /** Share of the light of a flash; less for whoever asked their device for less motion. */
  readonly flash?: number;
}

/** A place with its height over the radius (metres). */
interface Spot {
  readonly at: Vec3;
  readonly heightM: number;
}
interface Falling {
  readonly shower: Shower;
  readonly ground: Spot;
  readonly veils: readonly (Spot & { readonly wide: number })[];
  readonly puffs: readonly (Spot & { readonly wide: number })[];
  /** How far it has appeared, 0-1. */
  shown: number;
}
interface Bolt {
  readonly startS: number;
  /** Its light may flash over the picture. */
  readonly isFlash: boolean;
  readonly foot: Spot;
  /** Ends and half widths (metres) of its pieces. */
  readonly lines: readonly { readonly a: Spot; readonly b: Spot; readonly wide: number }[];
  readonly puffs: readonly (Spot & { readonly wide: number })[];
}
interface Black {
  readonly scorch: Scorch;
  /** Height over the radius and rise towards east and north (metres); NaN: not known yet. */
  heightM: number;
  slope: readonly [number, number];
}

export function createSkyMiracleLayer(options: SkyMiracleOptions): SkyMiracleLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight } = options;
  const toM = PLANET_RADIUS_M / radius;
  const shared = uniforms.values;
  const time = { value: 0 };
  const snowing = { value: 0 };
  const pxM = { value: 0.001 };
  const quad = new THREE.BufferGeometry();
  quad.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.ShaderMaterial({
    name: 'sky-miracles',
    uniforms: {
      uSunDir: shared.uSunDir,
      uGround: shared.uGround,
      uFlash: shared.uFlash,
      uPlanetRadius: shared.uPlanetRadius,
      uFogMap: shared.uFogMap,
      uFogOn: shared.uFogOn,
      uFogMix: shared.uFogMix,
      uTime: time,
      uSnow: snowing,
      uPxM: pxM,
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const pool = new InstancePool({
    name: 'sky-miracles',
    geometry: quad,
    material,
    attributes: [
      { name: 'iFrom', itemSize: 4, type: 'float32' },
      { name: 'iTo', itemSize: 4, type: 'float32' },
      { name: 'iMore', itemSize: 3, type: 'float32' },
    ],
    capacity: 64,
  });
  // Over the clouds and the beacons, under what falls on the whole screen.
  pool.mesh.renderOrder = 22;
  pool.mesh.visible = false;

  let showersSet: readonly Shower[] | null = null;
  let falling: Falling[] = [];
  let scorchesSet: readonly Scorch[] = [];
  let blacks: Black[] = [];
  let bolts: Bolt[] = [];
  let struck = 0;
  let nowS = 0;
  let lastFlashS = -Infinity;
  let tick: Tick = 0;
  let turn = 0;
  let stats: SkyMiracleStats = { showers: 0, bolts: 0, scorches: 0, triangles: 0 };
  const sample = createSurfaceSample();

  /** Over the radius, metres: the ground as it is drawn, or as it is. */
  const groundM = ({ x, y, z }: Vec3): number => {
    const { uSeasonW, uRiverRise } = shared;
    return (
      (surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, sample)
        ? sample.r - radius
        : Math.max(0, surfaceHeight(x, y, z))) * toM
    );
  };

  const fallingOf = (shower: Shower, shown: number): Falling => {
    const plane = localPlane(shower.center);
    const wide = shower.radius * PLANET_RADIUS_M;
    const chance = (i: number, use: number): number => hashToUnit(shower.from, i, use, 37);
    const ground = { at: shower.center, heightM: groundM(shower.center) };
    /** Spread evenly over the disc: a sunflower, a little out of line. */
    const spread = (i: number, count: number, within: number): Vec3 => {
      const angle = 2.399963 * i + 6.28 * chance(0, 1) + 0.6 * (chance(i, 2) - 0.5);
      const far = within * wide * Math.sqrt((i + 0.35) / count);
      return plane.at(far * Math.cos(angle), far * Math.sin(angle));
    };
    return {
      ...{ shower, shown, ground },
      veils: Array.from({ length: VEILS }, (_, i) => {
        const at = spread(i, VEILS, 0.72);
        return { at, heightM: groundM(at), wide: wide * (0.32 + 0.12 * chance(i, 3)) };
      }),
      puffs: Array.from({ length: PUFFS }, (_, i) => {
        const size = 0.25 + 0.13 * chance(i, 4) - 0.08 * (i / PUFFS);
        const heightM = ground.heightM + CLOUD_M + 34 * (chance(i, 5) - 0.35) * (1 - i / PUFFS / 2);
        return { at: spread(i, PUFFS, 0.88), heightM, wide: wide * size };
      }),
    };
  };

  const boltOf = (foot: Vec3, seed: number): Bolt => {
    const plane = localPlane(foot);
    const chance = (i: number, use: number): number => hashToUnit(seed, i, use, 53);
    const base = groundM(foot);
    type Point = readonly [east: number, north: number, up: number];
    const spot = ([e, n, up]: Point): Spot => ({ at: plane.at(e, n), heightM: base + up });
    const lean = 6.28 * chance(0, 1);
    /** From the cloud to the ground: it strays most half way. */
    const main: Point[] = Array.from({ length: STROKE + 1 }, (_, i) => {
      const t = i / STROKE;
      const stray = i === STROKE ? 0 : 17 * Math.sqrt(Math.sin(Math.PI * Math.min(1, t + 0.12)));
      const off = 45 * (1 - t);
      return [
        off * Math.cos(lean) + stray * (2 * chance(i, 2) - 1),
        off * Math.sin(lean) + stray * (2 * chance(i, 3) - 1),
        BOLT_FROM_M * (1 - t),
      ];
    });
    const lines: { a: Spot; b: Spot; wide: number }[] = [];
    const draw = (points: readonly Point[], wide: number, thinner: number): void => {
      for (let i = 0; i + 1 < points.length; i++) {
        const share = 1 - (thinner * i) / (points.length - 1);
        const [a, b] = [points[i] as Point, points[i + 1] as Point];
        lines.push({ a: spot(a), b: spot(b), wide: wide * share });
      }
    };
    draw(main, 2.6, 0.35);
    for (let k = 0; k < BRANCHES; k++) {
      const from = main[2 + Math.floor(k * 2.4 + 2 * chance(k, 4))] as Point;
      const angle = 6.28 * chance(k, 5);
      const step = 11 + 9 * chance(k, 6);
      const points: Point[] = [from];
      for (let i = 1; i <= BRANCH; i++) {
        const [e, n, up] = points[i - 1] as Point;
        const a = angle + 1.6 * (chance(10 * k + i, 7) - 0.5);
        const down = 9 + 13 * chance(10 * k + i, 8);
        points.push([e + step * Math.cos(a), n + step * Math.sin(a), Math.max(8, up - down)]);
      }
      draw(points, 1.2, 0.75);
    }
    const [e0, n0] = main[0] as Point;
    const isFlash = nowS - lastFlashS >= FLASH_APART_S;
    if (isFlash) lastFlashS = nowS;
    return {
      ...{ startS: nowS, isFlash, foot: { at: foot, heightM: base }, lines },
      puffs: Array.from({ length: BOLT_PUFFS }, (_, i) => {
        const a = (6.28 * i) / (BOLT_PUFFS - 1) + chance(i, 9);
        const far = i === 0 ? 0 : 42 + 22 * chance(i, 10);
        const at: Point = [
          e0 + far * Math.cos(a),
          n0 + far * Math.sin(a),
          BOLT_FROM_M + 14 * chance(i, 11),
        ];
        return { ...spot(at), wide: 44 + 20 * chance(i, 12) };
      }),
    };
  };

  /** Looks at the drawn ground under a black place: it lies along its slope. */
  const settle = (b: Black): void => {
    const plane = localPlane(b.scorch.at);
    const reach = SCORCH_M * 0.6;
    const at = (e: number, n: number): number => groundM(plane.at(e, n));
    b.heightM = groundM(b.scorch.at);
    b.slope = [
      (at(reach, 0) - at(-reach, 0)) / (2 * reach),
      (at(0, reach) - at(0, -reach)) / (2 * reach),
    ];
  };

  return {
    object: pool.mesh,
    get stats() {
      return stats;
    },
    setShowers(next) {
      if (next === showersSet) return;
      const shown = showersSet === null ? 1 : 0;
      showersSet = next;
      const known = new Map(falling.map((s) => [s.shower, s]));
      falling = next.map((s) => known.get(s) ?? fallingOf(s, shown));
    },
    setScorches(next) {
      if (next === scorchesSet) return;
      scorchesSet = next;
      const known = new Map(blacks.map((b) => [b.scorch, b]));
      blacks = next.map((s) => known.get(s) ?? { scorch: s, heightM: NaN, slope: [0, 0] });
    },
    strike(at) {
      bolts = [...bolts, boltOf(at, ++struck)].slice(-MOST_BOLTS);
    },
    rainAt(camera) {
      const r = Math.hypot(camera.x, camera.y, camera.z);
      let most = 0;
      for (const { shower, ground, shown } of falling) {
        const { x, y, z } = shower.center;
        const cos = (camera.x * x + camera.y * y + camera.z * z) / r;
        const away = Math.acos(Math.min(1, cos)) * PLANET_RADIUS_M;
        const height = (r - radius) * toM - ground.heightM;
        const here = rainOnCamera(away, height, shower.radius * PLANET_RADIUS_M);
        most = Math.max(most, here * shown * showerShare(shower, tick));
      }
      return most;
    },
    update({ camera, focal, renderTick, nowS: now, dt, rainS, snow, show }) {
      nowS = now;
      tick = renderTick;
      time.value = rainS % 1000;
      snowing.value = snow ? 1 : 0;
      pxM.value = 1 / focal;
      const cam = camera.position;
      const away = ({ at, heightM }: Spot): number => {
        const r = radius + heightM / toM;
        return toM * Math.hypot(at.x * r - cam.x, at.y * r - cam.y, at.z * r - cam.z);
      };
      const place = ({ at, heightM }: Spot, more = 0): [number, number, number] => {
        const r = radius + (heightM + more) / toM;
        return [(at.x * r - cam.x) * toM, (at.y * r - cam.y) * toM, (at.z * r - cam.z) * toM];
      };
      let quads = 0;
      pool.begin();
      const put = (
        kind: number,
        strength: number,
        from: readonly number[],
        wide: number,
        to: readonly number[],
        more: readonly number[],
      ): void => {
        if (!(strength > 0.002)) return;
        const i = pool.reserve(1);
        quads++;
        pool.array('iFrom').set([...from, wide], 4 * i);
        pool.array('iTo').set([...to, kind + 0.98 * Math.min(1, strength)], 4 * i);
        pool.array('iMore').set(more, 3 * i);
      };

      for (const s of falling) s.shown = Math.min(1, s.shown + dt / APPEARS_S);
      bolts = bolts.filter((b) => now - b.startS < EMBER_S);
      let flash = 0;
      for (const b of bolts) {
        if (!b.isFlash) continue;
        flash = Math.max(flash, flashAt(now - b.startS) * (1 - smooth(...FLASH_M, away(b.foot))));
      }
      const light = show ? flash * (options.flash ?? 1) : 0;
      shared.uFlash.value.setRGB(0.5 * light, 0.58 * light, 0.8 * light);
      if (!show) {
        pool.end();
        pool.mesh.visible = false;
        stats = { showers: 0, bolts: 0, scorches: 0, triangles: 0 };
        return;
      }

      // From what lies on the ground up to what shines.
      turn++;
      blacks.forEach((b, i) => {
        if (Number.isNaN(b.heightM) || i === turn % blacks.length) settle(b);
        const spot = { at: b.scorch.at, heightM: b.heightM };
        // Smaller than a point it is not seen.
        if ((SCORCH_M * focal) / away(spot) < 1) return;
        const { x, y, z } = b.scorch.at;
        const plane = localPlane(b.scorch.at);
        const axis = (e: number, n: number, rise: number): number[] => {
          const p = plane.at(e, n);
          return [
            (p.x - x) * PLANET_RADIUS_M + x * rise * SCORCH_M,
            (p.y - y) * PLANET_RADIUS_M + y * rise * SCORCH_M,
            (p.z - z) * PLANET_RADIUS_M + z * rise * SCORCH_M,
          ];
        };
        put(
          SCORCH,
          1,
          place(spot, 0.15),
          0,
          axis(SCORCH_M, 0, b.slope[0]),
          axis(0, SCORCH_M, b.slope[1]),
        );
      });
      for (const b of bolts) {
        const light = flashAt(now - b.startS);
        const { x, y, z } = b.foot.at;
        const plane = localPlane(b.foot.at);
        const axis = (e: number, n: number): number[] => {
          const p = plane.at(e, n);
          const m = PLANET_RADIUS_M;
          return [(p.x - x) * m, (p.y - y) * m, (p.z - z) * m];
        };
        // From near by it would only blind.
        const near = 0.25 + 0.75 * smooth(60, 500, away(b.foot));
        put(POOL, light * near, place(b.foot, 1), 0, axis(POOL_M, 0), axis(0, POOL_M));
      }
      const left = MOST_QUADS - quads - MOST_BOLTS * BOLT_QUADS;
      const shown = falling
        .map((s) => ({ s, far: away(s.ground) }))
        .sort((a, b) => a.far - b.far)
        .slice(0, Math.floor(left / SHOWER_QUADS))
        .reverse();
      for (const { s } of shown) {
        const share = s.shown * showerShare(s.shower, renderTick);
        const byFar = <T extends Spot>(all: readonly T[]) =>
          all.map((p) => ({ p, far: away(p) })).sort((a, b) => b.far - a.far);
        byFar(s.veils).forEach(({ p }, i) => {
          const top = s.ground.heightM + RAIN_FROM_M - p.heightM;
          // It comes down as the shower begins.
          const foot = top * (1 - Math.min(1, 1.6 * s.shown));
          put(VEIL, share, place(p, foot), p.wide, place(p, top), [hashToUnit(i, 1), 0, 0]);
        });
        byFar(s.puffs).forEach(({ p }) => {
          const seed = (p.wide * 7.31) % 1;
          put(PUFF, share, place(p), p.wide * (0.6 + 0.4 * s.shown), [0, 0, 0], [seed, 0, 0]);
        });
      }
      let flashing = 0;
      for (const b of bolts) {
        const age = now - b.startS;
        const bright = strokeAt(age);
        if (bright > 0) flashing++;
        const cloud = 1 - smooth(0.3 * BOLT_CLOUD_S, BOLT_CLOUD_S, age);
        for (const p of b.puffs) {
          const seed = (p.wide * 7.31) % 1;
          put(PUFF, 0.85 * cloud, place(p), p.wide, [0, 0, 0], [seed, 1.3 * bright, 0]);
        }
        for (const { a, b: end, wide } of b.lines) {
          // Joined: each piece reaches a little into the next.
          put(LINE, bright, place(a), wide, place(end), [0, 0, 0.9 * wide]);
        }
        put(
          GLOW,
          bright,
          place(b.foot, 3),
          Math.min(26, 6 + 0.06 * away(b.foot)),
          [0, 0, 0],
          [0, 0, 0],
        );
        put(EMBER, 0.8 * (1 - age / EMBER_S) ** 2, place(b.foot, 0.4), 2.4, [0, 0, 0], [0, 0, 0]);
      }
      pool.end();
      pool.mesh.visible = pool.count > 0;
      stats = {
        ...{ showers: shown.length, bolts: flashing, scorches: blacks.length },
        triangles: pool.triangles,
      };
    },
    dispose() {
      pool.dispose();
      material.dispose();
    },
  };
}
