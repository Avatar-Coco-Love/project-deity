/**
 * The god's effigies (M4-02): a low-poly statue holding up a flame, and a beacon at the flame that
 * keeps a readable size on screen from any height, so an effigy is found from orbit. One draw call
 * for all statues, one for all beacons; the second also draws the sign of a settlement (M5-03) and
 * the mark at a place the player holds on. Effigies of straw (M5-40) are a model without a flame and
 * a third call, made when the first one is there. See docs/ARCHITECTURE.md, "Effigies".
 *
 * Culling (frustum, horizon) runs per effigy on the main thread: there are few. The horizon test is
 * needed besides the depth test because the far side of the planet may have no chunks to hide them.
 */

import * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { SETTLEMENT_MODELS } from '../shared/models/settlement';
import { type Effigy, STRAW_LEVEL } from '../sim/effigies';
import { LAYOUT_PARAMS } from '../sim/settlements';
import { ATMOSPHERE_GLSL, glslFloat as f } from './atmosphere';
import { type InstanceAttributeSpec, InstancePool } from './instancing';
import { modelGeometry } from './models';
import { CLOUD_SHADOW_GLSL } from './cloudField';
import { FOG_GLSL } from './fog';
import { type PlanetUniforms, cloudFieldUniforms } from './planetMaterials';
import { QUALITY_DEFINE } from './quality';
import { SHADOW_DEFINE, SHADOW_GLSL, SHADOW_PLACE_GLSL } from './shadowFormulas';
import { type HullOf, coarseShape } from './shadowShapes';
import { type ShadowCaster, drawnCaster, shadowUniforms } from './shadows';
import { type InTheWay, type StructureSight, structureShare } from './sight';

/** Height of the flame above the ground (metres); trees reach 25 m, rainforest 40 m. */
const EFFIGY_FLAME_M = 40;
/** Radius of the plinth (metres). */
export const STATUE_WIDE_M = 8;
/** The way that is kept clear ends so far (metres, level) short of the target: a statue there stays. */
const BEHIND_M = 1.4 * STATUE_WIDE_M;
/** What the statues look like: up to where, how wide, and so deep in the ground on a slope (metres). */
const STONE_LOOK = { topM: EFFIGY_FLAME_M, wideM: STATUE_WIDE_M, sinkM: 0 };
/** Of straw, as large as the huts are drawn. */
const STRAW_LOOK = {
  topM: 6.7 * LAYOUT_PARAMS.scale,
  wideM: 2.3 * LAYOUT_PARAMS.scale,
  sinkM: 0.4,
};
/** Height (CSS px) from which one of straw needs no beacon to be found, and at which that begins to go. */
const STRAW_FOUND_PX = 40;
const STRAW_LOST_PX = 20;
/** Statues are drawn nearer than this (metres); farther only the beacon is. */
export const EFFIGY_STATUE_RANGE_M = 1200;
/** Most statues (the nearest) and beacons drawn at once. */
export const EFFIGY_MAX_STATUES = 16;
const EFFIGY_MAX_BEACONS = 256;
/** Beacon radius: this many CSS px, or this many metres (the glow of the flame) if larger. */
const BEACON_PX = 13;
const BEACON_M = 6;
/** Radius (CSS px) of the tent that marks a settlement, and its height over the ground (metres). */
const CAMP_PX = 12;
/** A tap this near its middle (CSS px) is on the tent, its dark edge included. */
export const CAMP_TAP_PX = 15;
const CAMP_UP_M = 8;
/** Radius (CSS px) of the mark at a held place: wider than the finger on it. */
const MARK_PX = 30;
/** Time a new statue takes to rise (s). */
const RISE_S = 1.2;
/**
 * Beacons are drawn as if this much (m) plus three times their radius nearer, so neither uneven
 * ground nor the curve of the planet cuts into them.
 */
const LIFT_M = 90;

/** What {@link EffigyLayer.update} needs of the frame. */
export interface EffigyFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Canvas size, CSS px. */
  readonly width: number;
  readonly height: number;
  /** Render clock (s): runs on while the world is paused. */
  readonly nowS: number;
  /** Triangles left for statues; the nearest are drawn while they fit. */
  readonly budget: number;
  /**
   * Strength (0..1) of the sign of a settlement so many metres away: it gives way to the people who
   * can be seen there (M5-04). Default: always full.
   */
  readonly campShare?: (distanceM: number) => number;
  /** False until the terrain is shown. */
  readonly show: boolean;
  /** What stands in the way of the camera is seen through (M5-65). Default: nothing. */
  readonly sight?: StructureSight;
}

/** The place the player is choosing. */
export interface EffigyMark {
  readonly dirX: number;
  readonly dirY: number;
  readonly dirZ: number;
  readonly refused: boolean;
}

export interface EffigyLayer {
  readonly object: THREE.Group;
  /** What of it throws shadows (M3-32). */
  readonly casters: readonly ShadowCaster[];
  setEffigies(effigies: readonly Effigy[]): void;
  /** Where people live (unit directions), a new array whenever it changes. */
  setHomes(homes: readonly Vec3[]): void;
  /** The home whose sign was drawn nearest to a CSS pixel in the last frame, and how far (px). */
  signNear(x: number, y: number): { readonly home: Vec3; readonly px: number } | null;
  /** Marks a place on the ground, or none. */
  setMark(mark: EffigyMark | null): void;
  /** The ground moved (new terrain): heights are looked up again. */
  groundChanged(): void;
  update(frame: EffigyFrame): void;
  /** Triangles of the statues drawn; the beacons (2 each) are in the general reserve. */
  readonly triangles: number;
  readonly stats: { readonly statues: number; readonly beacons: number };
  dispose(): void;
}

const STONE = [0.36, 0.34, 0.31] as const;
const DARK = [0.2, 0.19, 0.18] as const;
const ROBE = [0.55, 0.5, 0.42] as const;
const GOLD = [1, 0.62, 0.2] as const;

/**
 * The statue in metres, y up, arms along x: a stepped plinth reaching 12 m into the ground (slopes,
 * coarse terrain), a robed figure and the flame in its raised hands. Non-indexed; `tint` is the
 * linear colour and how much of it glows by itself.
 */
export function effigyGeometry(): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, readonly [number, number, number], number][] = [];
  const add = (
    g: THREE.BufferGeometry,
    color: readonly [number, number, number],
    y: number,
    glow = 0,
  ): void => {
    parts.push([g.translate(0, y, 0), color, glow]);
  };
  const turned = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.rotateY(Math.PI / 4);
  add(turned(new THREE.CylinderGeometry(11, 12, 15, 4)), DARK, -4.5);
  add(turned(new THREE.CylinderGeometry(8, 8, 3, 4)), STONE, 4.5);
  add(new THREE.CylinderGeometry(2.3, 4.6, 15, 6, 1, true), ROBE, 13.5);
  add(new THREE.CylinderGeometry(3.6, 2.3, 6, 6), ROBE, 24);
  add(new THREE.IcosahedronGeometry(2.1, 0), ROBE, 29.3);
  for (const side of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.7, 1.1, 13.5, 4, 1, true);
    arm.rotateZ(side * 0.12).translate(side * 3.6, 0, 0);
    add(arm, ROBE, 32);
  }
  add(new THREE.CylinderGeometry(4, 2.2, 1.6, 6), DARK, 38);
  const flame = new THREE.OctahedronGeometry(2.6, 0).scale(1, 1.8, 1);
  add(flame, GOLD, EFFIGY_FLAME_M + 2, 1);

  const position: number[] = [];
  const tint: number[] = [];
  for (const [g, color, glow] of parts) {
    const flat = g.index ? g.toNonIndexed() : g;
    const p = flat.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      position.push(p.getX(i), p.getY(i), p.getZ(i));
      tint.push(...color, glow);
    }
    flat.dispose();
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  out.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(tint), 4));
  return out;
}

/** What a statue of stone is in the shadow map (M3-32), by the middle of a triangle (metres). */
export const STONE_HULL: HullOf = (at) => {
  const [x, y] = [at[0] as number, at[1] as number];
  if (y < 4) return { hull: 'plinth', corners: 8 };
  if (y > 36) return { hull: 'bowl', corners: 6 };
  if (y > 25 && Math.abs(x) > 2.4) return { hull: x > 0 ? 'left' : 'right', corners: 4 };
  return { hull: 'body', corners: 8 };
};
/** And one of straw, in metres of the model. */
export const STRAW_HULL: HullOf = (at) => {
  const [y, z] = [at[1] as number, at[2] as number];
  if (Math.hypot(at[0] as number, z) < 0.2) return { hull: 'post', corners: 4 };
  if (y < 1.5) return { hull: 'foot', corners: 7 };
  if (y > 3.5 && Math.abs(z) > 0.8) return { hull: z > 0 ? 'left' : 'right', corners: 4 };
  return { hull: 'body', corners: 9 };
};

/** The hulls of a statue, with what its vertices have. */
export function statueShape(model: THREE.BufferGeometry, hullOf: HullOf): THREE.BufferGeometry {
  const from = model.getAttribute('position');
  const place = (v: number): number[] => [from.getX(v), from.getY(v), from.getZ(v)];
  const middle = (v: number): number[] => {
    const [a, b, c] = [0, 1, 2].map((k) => place(v - (v % 3) + k)) as [
      number[],
      number[],
      number[],
    ];
    return a.map((n, k) => (n + (b[k] as number) + (c[k] as number)) / 3);
  };
  const chosen = coarseShape(from.count, place, (v) => hullOf(middle(v), []));
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'tint']) {
    const { array, itemSize } = model.getAttribute(name);
    const values = chosen.flatMap((v) => [...array.slice(itemSize * v, itemSize * (v + 1))]);
    out.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), itemSize));
  }
  return out;
}

const STATUE_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iSeen', itemSize: 1, type: 'float32' },
];

const STATUE_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform float uFlicker;
attribute vec4 tint;
attribute vec4 iPos;
attribute float iSeen;
varying mediump float vSeen;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec4 vTint;
varying mediump float vHeight;
varying highp vec3 vWorld;
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${FOG_GLSL}
${CLOUD_SHADOW_GLSL}
#endif
#ifdef ${SHADOW_DEFINE}
${FOG_GLSL}
${SHADOW_PLACE_GLSL}
#endif
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec3 up = normalize(cameraPosition + iPos.xyz * toWorld);
  vec3 ref = abs(up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 x = normalize(cross(ref, up));
  vec3 p = position;
  // The flame flickers; a new statue rises out of its plinth.
  if (tint.a > 0.5) p.y += (p.y - ${f(EFFIGY_FLAME_M)}) * uFlicker;
  if (p.y > 0.0) p.y *= iPos.w;
#ifdef ${SHADOW_DEFINE}
  // Fire throws none.
  if (tint.a > 0.5) p = vec3(0.0);
#endif
  vec3 off = x * p.x + up * p.y + cross(x, up) * p.z;
  vOffset = off;
  vUp = up;
  vSeen = iSeen;
  vTint = tint;
  vHeight = position.y / ${f(EFFIGY_FLAME_M)};
  vWorld = cameraPosition + (iPos.xyz + off) * toWorld;
#ifdef ${QUALITY_DEFINE}
  vCloudShade = cloudShade(cameraPosition + iPos.xyz * toWorld);
#endif
#ifdef ${SHADOW_DEFINE}
  vWorld = behindItself(vWorld, 0.5);
  castShadow(vWorld, vSeen * fogLife(fogValue(up)));
#else
  // Camera-relative: no float jitter however close.
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * (iPos.xyz + off) * toWorld, 1.0);
#endif
}
`;

const STATUE_FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec4 vTint;
varying mediump float vHeight;
varying mediump float vSeen;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
${SHADOW_GLSL}
#endif
void main() {
  // Fades are a fine dither, as the animals'.
  highp float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (vSeen < 0.995 && vSeen <= grain) discard;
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
  mediump vec3 col = vTint.rgb * (sun * max(dot(n, uSunDir), 0.0) +
    ambientColor(cosSun) * (0.75 + 0.25 * dot(n, up)));
  // Firelight from above, seen at night and in the shade.
  mediump float near = clamp(vHeight, 0.0, 1.0);
  col += vTint.rgb * vec3(0.55, 0.28, 0.08) * near * near * (0.4 + 0.6 * max(dot(n, up), 0.0));
  col = mix(col, vTint.rgb * 1.6, vTint.a);
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius, skyColor(cosSun),
    hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const BEACON_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec2 uHalfViewport;
attribute vec4 iPos;
// 0 effigy, 1 mark, 2 refused mark, 3 settlement; share of the far sign; depth as a fraction of the distance.
attribute vec3 iKind;
varying mediump vec2 vAt;
varying mediump float vPx;
varying mediump vec2 vKind;
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  mat3 V = mat3(viewMatrix);
  vec4 c = projectionMatrix * vec4(V * iPos.xyz * toWorld, 1.0);
  if (c.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // Room for the halo around the disc.
  float r = iPos.w * 2.0;
  vAt = position.xy * 2.0;
  vPx = iPos.w;
  vKind = iKind.xy;
  vec4 lifted = projectionMatrix *
    vec4(V * iPos.xyz * toWorld * iKind.z, 1.0);
  gl_Position = vec4(c.xy / c.w + position.xy * r / uHalfViewport, lifted.z / lifted.w, 1.0);
}
`;

const BEACON_FRAGMENT = /* glsl */ `
uniform float uPulse;
varying mediump vec2 vAt;
varying mediump float vPx;
varying mediump vec2 vKind;
void main() {
  mediump float d = length(vAt);
  // Edge width: one pixel in units of the radius.
  mediump float e = 1.2 / vPx;
  mediump vec3 col;
  mediump float a;
  if (vKind.x < 0.5) {
    // Effigy: a halo, and (vKind.y: seen from afar) a bright diamond in a ring with a dark rim.
    mediump float halo = max(0.0, 1.0 - d * 0.5);
    halo *= halo * 0.5;
    mediump float q = abs(vAt.x) + abs(vAt.y);
    mediump float gem = 1.0 - smoothstep(0.52 - e, 0.52 + e, q);
    mediump float ring = 1.0 - smoothstep(0.07, 0.07 + e, abs(d - 0.88));
    mediump float dark = (1.0 - smoothstep(1.0, 1.0 + 2.0 * e, d)) * 0.5;
    mediump float shape = max(gem, ring) * vKind.y;
    a = max(max(halo, dark * vKind.y), shape);
    col = mix(vec3(1.0, 0.55, 0.15) * (halo / max(a, 0.001)),
      mix(vec3(1.0, 0.6, 0.15), vec3(1.0, 0.93, 0.7), gem), shape);
  } else if (vKind.x > 2.5) {
    // A settlement: a tent with a lit door, dark around it.
    mediump float x = abs(vAt.x);
    mediump float tent = max(-0.55 - vAt.y, x * 0.8 + vAt.y * 0.6 - 0.45);
    mediump float door = max(-0.55 - vAt.y, x * 0.93 + vAt.y * 0.37 - 0.02);
    mediump float mark = 1.0 - smoothstep(-0.5 * e, 0.5 * e, tent);
    mediump float rim = 1.0 - smoothstep(0.18, 0.18 + 2.0 * e, tent);
    a = max(mark, rim * 0.6);
    col = mix(vec3(0.95, 0.9, 0.78), vec3(1.0, 0.42, 0.08), 1.0 - smoothstep(-0.5 * e, 0.5 * e, door)) *
      (mark / max(a, 0.001));
    a *= vKind.y;
  } else {
    // A held place: a pulsing ring, gold, or red with a bar across it when refused.
    bool no = vKind.x > 1.5;
    mediump float r = 0.88 + (no ? 0.0 : 0.08 * uPulse);
    mediump float mark = 1.0 - smoothstep(0.06, 0.06 + e, abs(d - r));
    if (no) {
      mediump float bar = abs(vAt.x + vAt.y) * 0.7071;
      mark = max(mark, (1.0 - smoothstep(0.06, 0.06 + e, bar)) * step(d, r));
    } else {
      mark = max(mark, 1.0 - smoothstep(0.1, 0.1 + e, d));
    }
    mediump float rim = 1.0 - smoothstep(0.12, 0.12 + 2.0 * e, abs(d - r));
    a = max(mark, rim * 0.45);
    col = (no ? vec3(1.0, 0.12, 0.08) : vec3(1.0, 0.68, 0.2)) * (mark / max(a, 0.001));
  }
  if (a <= 0.004) discard;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * True if the planet (a sphere of `radius`) is not between the camera at `c` and the point `p`,
 * both outside it.
 */
export function overHorizon(c: Vec3, p: Vec3, radius: number): boolean {
  const d = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
  const dd = d.x * d.x + d.y * d.y + d.z * d.z;
  const t = -(c.x * d.x + c.y * d.y + c.z * d.z) / dd;
  if (!(t > 0) || t >= 1) return true;
  return Math.hypot(c.x + d.x * t, c.y + d.y * t, c.z + d.z * t) >= radius;
}

/** Placed effigy with its foot in world units (double precision). */
interface Placed extends InTheWay {
  readonly effigy: Effigy;
  /** Ground height above the radius (world units), looked up when needed. */
  height: number | null;
  /** Render clock when it started to rise; -Infinity = it stood there before. */
  readonly since: number;
}

const lookOf = ({ effigy }: Placed) => (effigy.level === STRAW_LEVEL ? STRAW_LOOK : STONE_LOOK);

export interface EffigyLayerOptions {
  readonly radius: number;
  readonly uniforms: PlanetUniforms;
  /** Height of the ground above the radius (world units) at a unit direction. */
  readonly surfaceHeight: (x: number, y: number, z: number) => number;
  /** Share of that height drawn now, 0..1: the ground is flat under the fog and rises as it lifts. */
  readonly groundShare: (x: number, y: number, z: number) => number;
}

export function createEffigyLayer(options: EffigyLayerOptions): EffigyLayer {
  const { radius, uniforms, surfaceHeight, groundShare } = options;
  const toM = PLANET_RADIUS_M / radius;
  const shared = uniforms.values;
  const flicker = { value: 0 };
  const pulse = { value: 0 };
  const halfViewport = { value: new THREE.Vector2(1, 1) };
  const statuePool = (geometry: THREE.BufferGeometry): InstancePool =>
    new InstancePool({
      name: 'effigies',
      geometry,
      material: uniforms.quality.add(
        new THREE.ShaderMaterial({
          name: 'effigies',
          uniforms: {
            uSunDir: shared.uSunDir,
            uFlash: shared.uFlash,
            uGround: shared.uGround,
            uPlanetRadius: shared.uPlanetRadius,
            uFlicker: flicker,
            uFogMap: shared.uFogMap,
            uFogOn: shared.uFogOn,
            uFogMix: shared.uFogMix,
            ...cloudFieldUniforms(uniforms),
            ...shadowUniforms(uniforms),
          },
          vertexShader: STATUE_VERTEX,
          fragmentShader: STATUE_FRAGMENT,
          side: THREE.DoubleSide,
        }),
      ),
      attributes: STATUE_ATTRIBUTES,
      capacity: EFFIGY_MAX_STATUES,
    });
  const geometries = [effigyGeometry()];
  const statues = statuePool(geometries[0] as THREE.BufferGeometry);
  let straw: InstancePool | null = null;
  const casters: ShadowCaster[] = [];
  const cast = (pool: InstancePool, shape: () => THREE.BufferGeometry, wideM: number): void => {
    casters.push(
      drawnCaster(
        {
          ...{ name: 'effigies-shadow', from: [pool], attributes: STATUE_ATTRIBUTES },
          shape: () => ({ geometry: shape() }),
          material: pool.mesh.material as THREE.ShaderMaterial,
          isShown: () => pool.mesh.visible,
          blobM: () => 0.7 * wideM,
          whole: { name: 'iSeen', itemSize: 1, at: 0 },
        },
        radius,
      ),
    );
  };
  cast(
    statues,
    () => statueShape(geometries[0] as THREE.BufferGeometry, STONE_HULL),
    STATUE_WIDE_M,
  );
  const quad = new THREE.BufferGeometry();
  quad.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const beacons = new InstancePool({
    name: 'effigy-beacons',
    geometry: quad,
    material: new THREE.ShaderMaterial({
      name: 'effigy-beacons',
      uniforms: {
        uPlanetRadius: shared.uPlanetRadius,
        uHalfViewport: halfViewport,
        uPulse: pulse,
      },
      vertexShader: BEACON_VERTEX,
      fragmentShader: BEACON_FRAGMENT,
      transparent: true,
      depthWrite: false,
    }),
    attributes: [
      { name: 'iPos', itemSize: 4, type: 'float32' },
      { name: 'iKind', itemSize: 3, type: 'float32' },
    ],
    capacity: 16,
  });
  // Over the clouds: from orbit an effigy is found in any weather.
  beacons.mesh.renderOrder = 20;
  const object = new THREE.Group();
  object.name = 'effigies';
  object.add(statues.mesh, beacons.mesh);
  statues.mesh.visible = beacons.mesh.visible = false;

  let placed: Placed[] = [];
  let source: readonly Effigy[] = [];
  let mark: EffigyMark | null = null;
  let homes: readonly Vec3[] = [];
  /** Ground heights at the homes, looked up when needed. */
  let homeHeights: number[] = [];
  /** The signs of the last frame, CSS px. */
  let signs: { home: Vec3; x: number; y: number }[] = [];
  const projected = new THREE.Vector3();
  let shown = false;
  let clock = 0;
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();

  return {
    object,
    casters,
    setEffigies(effigies) {
      if (effigies === source) return;
      source = effigies;
      if (!straw && effigies.some((e) => e.level === STRAW_LEVEL)) {
        const { scale } = LAYOUT_PARAMS;
        const model = modelGeometry(SETTLEMENT_MODELS.effigy_straw);
        const geometry = model.clone().scale(scale, scale, scale);
        const shape = (): THREE.BufferGeometry =>
          statueShape(model, STRAW_HULL).scale(scale, scale, scale);
        geometries.push(geometry);
        straw = statuePool(geometry);
        straw.mesh.visible = false;
        cast(straw, shape, STRAW_LOOK.wideM);
        object.add(straw.mesh);
      }
      const old = new Map(placed.map((p) => [p.effigy.id, p]));
      placed = effigies.map(
        (effigy) =>
          old.get(effigy.id) ?? {
            effigy,
            height: null,
            since: shown ? clock : -Infinity,
            hidden: 0,
          },
      );
    },
    setHomes(next) {
      if (next === homes) return;
      homes = next;
      homeHeights = [];
    },
    signNear(x, y) {
      let near: { home: Vec3; px: number } | null = null;
      for (const s of signs) {
        const px = Math.hypot(s.x - x, s.y - y);
        if (!near || px < near.px) near = { home: s.home, px };
      }
      return near;
    },
    setMark(next) {
      mark = next;
    },
    groundChanged() {
      for (const p of placed) p.height = null;
      homeHeights = [];
    },
    update({ camera, width, height, nowS, budget, campShare, show, sight }) {
      clock = nowS;
      shown = show;
      signs = [];
      if (!show || (placed.length === 0 && homes.length === 0 && !mark)) {
        statues.mesh.visible = beacons.mesh.visible = false;
        for (const pool of [statues, straw]) {
          pool?.begin();
          pool?.end();
        }
        return;
      }
      flicker.value = 0.12 * Math.sin(nowS * 9) + 0.08 * Math.sin(nowS * 23);
      pulse.value = Math.sin(nowS * 5);
      halfViewport.value.set(width / 2, height / 2);
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      const cam = camera.position;
      // CSS px per metre at 1 m.
      const pxM = height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      /** Camera-relative (metres) point `up` metres over the ground, or null if out of sight. */
      const place = (
        d: Vec3,
        ground: number,
        up: number,
        reachM: number,
      ): [number, number, number] | null => {
        const r = radius + ground * groundShare(d.x, d.y, d.z) + up / toM;
        const p = { x: d.x * r, y: d.y * r, z: d.z * r };
        sphere.center.set(p.x, p.y, p.z);
        // The statue, or the beacon where that is larger.
        const dist = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
        sphere.radius = Math.max(reachM / toM, (2 * MARK_PX * dist) / pxM);
        if (!frustum.intersectsSphere(sphere) || !overHorizon(cam, p, radius)) return null;
        return [(p.x - cam.x) * toM, (p.y - cam.y) * toM, (p.z - cam.z) * toM];
      };
      const seen: {
        at: [number, number, number];
        dist: number;
        rise: number;
        d: Vec3;
        p: Placed;
      }[] = [];
      for (const p of placed) {
        const d = p.effigy.position;
        p.height ??= surfaceHeight(d.x, d.y, d.z);
        const { topM } = lookOf(p);
        const at = place(d, p.height, topM, 1.5 * topM);
        if (!at) continue;
        const t = Math.min(1, Math.max(0, (nowS - p.since) / RISE_S));
        seen.push({ at, dist: Math.hypot(...at), rise: t * (2 - t), d, p });
      }
      seen.sort((a, b) => a.dist - b.dist);

      let left = budget;
      statues.begin();
      straw?.begin();
      for (const s of seen.slice(0, EFFIGY_MAX_STATUES)) {
        if (s.dist > EFFIGY_STATUE_RANGE_M) break;
        const { d, at } = s;
        const { topM: h, wideM, sinkM } = lookOf(s.p);
        const pool = (s.p.effigy.level === STRAW_LEVEL && straw) || statues;
        left -= pool.trianglesPerInstance;
        if (left < 0) break;
        const i = pool.reserve(1);
        const foot = h + sinkM;
        pool
          .array('iPos')
          .set([at[0] - d.x * foot, at[1] - d.y * foot, at[2] - d.z * foot, s.rise], 4 * i);
        const middle = {
          x: at[0] - (d.x * h) / 2,
          y: at[1] - (d.y * h) / 2,
          z: at[2] - (d.z * h) / 2,
        };
        let share = 1;
        if (sight) {
          const { dir } = sight;
          // The steeper the look, the farther back along it that is.
          const level = Math.sqrt(
            Math.max(1e-6, 1 - (dir.x * d.x + dir.y * d.y + dir.z * d.z) ** 2),
          );
          const behindM = (BEHIND_M / STATUE_WIDE_M) * wideM;
          share = structureShare(s.p, sight, middle, d, wideM, h / 2, behindM / level);
        }
        pool.array('iSeen')[i] = share;
      }
      statues.end();
      straw?.end();

      beacons.begin();
      const beacon = (at: readonly number[], px: number, kind: number, far: number): void => {
        const i = beacons.reserve(1);
        beacons.array('iPos').set([...at, px], 4 * i);
        const dist = Math.hypot(...at);
        const lift = LIFT_M + (3 * px * dist) / pxM;
        beacons.array('iKind').set([kind, far, Math.max(0.5, 1 - lift / dist)], 3 * i);
      };
      for (const s of seen.slice(0, Math.max(0, EFFIGY_MAX_BEACONS - 1 - homes.length))) {
        if (s.p.effigy.level === STRAW_LEVEL) {
          // It has no flame: only the sign, for as long as the thing itself is too small to find.
          const px = (STRAW_LOOK.topM * pxM) / s.dist;
          const t = (STRAW_FOUND_PX - px) / (STRAW_FOUND_PX - STRAW_LOST_PX);
          if (t > 0.2) beacon(s.at, BEACON_PX * Math.min(1, t) * s.rise, 0, 1);
          continue;
        }
        const glow = (BEACON_M * pxM) / s.dist;
        // The sign gives way to the statue as that becomes readable.
        const far = Math.min(1, Math.max(0, 2 - (2 * glow) / BEACON_PX));
        beacon(s.at, Math.max(BEACON_PX, glow) * s.rise, 0, far);
      }
      homes.slice(0, EFFIGY_MAX_BEACONS - 1).forEach((d, i) => {
        const ground = (homeHeights[i] ??= surfaceHeight(d.x, d.y, d.z));
        const at = place(d, ground, CAMP_UP_M, EFFIGY_FLAME_M);
        if (!at) return;
        const share = campShare?.(Math.hypot(...at)) ?? 1;
        if (share <= 0.01) return;
        beacon(at, CAMP_PX, 3, share);
        // A sign that is hardly seen is not what a tap means.
        if (share < 0.4) return;
        projected
          .set(...at)
          .divideScalar(toM)
          .add(cam)
          .project(camera);
        const [x, y] = [((1 + projected.x) * width) / 2, ((1 - projected.y) * height) / 2];
        signs.push({ home: d, x, y });
      });
      if (mark) {
        const d = { x: mark.dirX, y: mark.dirY, z: mark.dirZ };
        const at = place(d, surfaceHeight(d.x, d.y, d.z), 0, EFFIGY_FLAME_M);
        if (at) beacon(at, MARK_PX, mark.refused ? 2 : 1, 1);
      }
      beacons.end();
    },
    get triangles() {
      return [statues, straw].reduce((sum, p) => sum + (p?.mesh.visible ? p.triangles : 0), 0);
    },
    get stats() {
      return {
        statues: [statues, straw].reduce((sum, p) => sum + (p?.mesh.visible ? p.count : 0), 0),
        beacons: beacons.mesh.visible ? beacons.count : 0,
      };
    },
    dispose() {
      for (const pool of [statues, beacons, straw]) {
        pool?.dispose();
        (pool?.mesh.material as THREE.Material | undefined)?.dispose();
      }
      for (const geometry of geometries) geometry.dispose();
      quad.dispose();
    },
  };
}
