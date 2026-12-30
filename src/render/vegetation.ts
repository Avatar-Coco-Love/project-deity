/**
 * Vegetation rendering (M3-05): the M3-04 plants of the chunks drawn whole near the camera as
 * instanced low-poly trees, shrubs and grass tufts (three {@link InstancePool}s, one draw call
 * each), with seasonal colour (autumn, bare winter, snow on crowns, dry-season browning, from the
 * per-plant climate and foliage the chunk worker attaches) and a gentle wind sway. Farther out the
 * terrain shader tints forests by their tree cover; near the camera that tint fades out as the
 * trees fade in (shrinking to nothing at the fade distance), over the same distance band. The
 * layer draws only what the frame's triangle budget leaves after the terrain
 * ({@link instanceTriangleBudget}), nearest chunks first. See docs/ARCHITECTURE.md, "Vegetation
 * rendering".
 */

import * as THREE from 'three';
import { parseChunkKey } from '../shared/chunk';
import { type Vec3, smoothstep } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { hexToLinearRgb } from '../world/biomes';
import { TEMPERATURE_SCALE, type ChunkMeshData } from '../world/faceMesh';
import { PLANT_TYPE_COUNT, PLANT_TYPES, PlantKind, PlantType } from '../world/vegetation/palette';
import { type Clearing, isCleared } from '../world/vegetation/clearing';
import type { PlantInstances } from '../world/vegetation/scatter';
import { type TreeSample, treeHeightM } from '../world/worldQuery';
import { ATMOSPHERE_GLSL, glslFloat as f, glslVec3 as v3, type Rgb } from './atmosphere';
import {
  INSTANCE_GLSL,
  InstancePool,
  approach,
  instanceTriangleBudget,
  planInstanceSources,
  type InstanceAttributeSpec,
  type InstanceSource,
} from './instancing';
import { CLOUD_SHADOW_GLSL } from './cloudField';
import { FOG_GLSL } from './fog';
import { type PlanetUniforms, cloudFieldUniforms } from './planetMaterials';
import {
  type HeldTree,
  LYING_TYPE,
  type LooseTree,
  type PlantClimate,
  createLooseTrees,
} from './looseTrees';
import { QUALITY_DEFINE } from './quality';
import { SHADOW_DEFINE, SHADOW_GLSL, SHADOW_PLACE_GLSL } from './shadowFormulas';
import { PLACE_STRIDE, type ShadowCaster, shadowMaterial, shadowUniforms } from './shadows';
import { SIGHT_GLSL, type Sight } from './sight';
import { LEAF_GLSL } from './shine';
import { treeUnder } from './treePick';
import {
  AUTUMN_COLD_C,
  AUTUMN_COLD_FULL_C,
  AUTUMN_COLOR,
  AUTUMN_PEAK_C,
  AUTUMN_TREND_FULL,
  AUTUMN_TREND_START,
  AUTUMN_WARM_C,
  SNOW_ALBEDO,
  SNOW_FULL_C,
  SNOW_START_C,
} from './seasons';

/** The three pools: index = {@link PlantKind} (tree, shrub, grass). */
const VEGETATION_POOLS = ['trees', 'shrubs', 'grass'] as const;

/** Frame triangle budget ("Performance budgets"). */
export const FRAME_TRIANGLE_BUDGET = 150_000;
/** Triangles kept for the other passes (sky 2, clouds 2, rain 1, marker, arrows off with plants). */
export const VEGETATION_TRIANGLE_RESERVE = 2_000;
/** Most triangles the vegetation may draw even when the terrain leaves more. */
const VEGETATION_TRIANGLE_CAP = 90_000;

/**
 * Distance (metres from the camera) where each kind has faded out completely (trees, shrubs,
 * grass). Plants shrink to nothing between `VEGETATION_FADE_NEAR` x this and this; beyond it trees
 * are the terrain's canopy tint. Trees come from lod-5 chunks (~1.8 km from the camera on an
 * 800 px viewport), shrubs and grass from lod 6 (~0.9 km).
 */
export const VEGETATION_FADE_FAR_M: readonly [number, number, number] = [1500, 800, 520];
/** Fraction of the fade distance over which plants are drawn at full size. */
const VEGETATION_FADE_NEAR = 0.6;
/** Time constant (s) of the fade distance following the budget. */
const VEGETATION_FADE_TAU_S = 0.35;
/** Seconds a newly drawn chunk's plants take to grow in (no popping as chunks split). */
const VEGETATION_GROW_S = 0.6;
/**
 * Stylized size per kind (pillar: readable from the god's view): shrubs and grass tufts are drawn
 * larger than life so they read from the lowest orbit (~200-450 m above the ground).
 */
const VEGETATION_KIND_SCALE: readonly [number, number, number] = [1, 1.6, 3.2];
/**
 * Size multiplier per kind at the full ground view (M3-06; 1 at orbit, smoothly by the camera's
 * ground blend): shrubs x1.6 -> x1.2 and grass x3.2 -> x1.6, so tufts read as grass rather than
 * bushes from ~15 m eye height; trees keep their true size.
 */
const VEGETATION_GROUND_SCALE: readonly [number, number, number] = [1, 0.75, 0.5];
/** Wind sway: fraction of the plant height per m/s of wind at the top (trees; grass x3). */
const VEGETATION_SWAY_PER_MPS = 0.004;
/** Wind used when there is no weather (m/s): a light breeze. */
const VEGETATION_DEFAULT_WIND_MPS = 3;

/**
 * Shape of a plant type, as fractions of its height: crown (bottom apex, ring height, top apex,
 * ring radius) and trunk (top, base radius). Grass tufts use the crown fields as (blade base
 * radius, -, tip height, tip radius).
 */
interface PlantShape {
  readonly crown: readonly [number, number, number, number];
  readonly trunk: readonly [number, number];
  /** Bark colour (sRGB). */
  readonly bark: number;
  /** Colour when bare / dormant (sRGB). */
  readonly bare: number;
  /** Crown radius when bare (fraction; 1 = keeps its crown). */
  readonly bareCrown: number;
  /** How strongly the leaves turn to autumn colours (0 for evergreens and dry-season plants). */
  readonly autumn: number;
}

const BARK = 0x5a4632;
/** Shapes by plant type id (index 0 unused). */
export const SHAPES: readonly PlantShape[] = (() => {
  const s = (
    crown: [number, number, number, number],
    trunk: [number, number],
    bare: number,
    bareCrown: number,
    autumn: number,
    bark = BARK,
  ): PlantShape => ({ crown, trunk, bark, bare, bareCrown, autumn });
  const out: PlantShape[] = [];
  out[PlantType.None] = s([0, 0, 0, 0], [0, 0], 0, 1, 0);
  out[PlantType.BroadleafTree] = s([0.3, 0.62, 1, 0.36], [0.55, 0.05], 0x6e6256, 0.55, 0.9);
  out[PlantType.Conifer] = s([0.16, 0.2, 1, 0.26], [0.3, 0.045], 0x1b3a24, 1, 0);
  out[PlantType.Birch] = s([0.36, 0.7, 1, 0.22], [0.6, 0.04], 0x8a7f74, 0.5, 1, 0xd8d2c6);
  out[PlantType.RainforestTree] = s([0.55, 0.78, 1, 0.4], [0.7, 0.045], 0x24461f, 1, 0);
  out[PlantType.Palm] = s([0.84, 0.9, 0.96, 0.42], [0.9, 0.035], 0x6c6a3a, 1, 0, 0x7c6a4e);
  out[PlantType.Acacia] = s([0.55, 0.72, 0.84, 0.6], [0.62, 0.045], 0x8d7c4c, 0.75, 0);
  out[PlantType.Shrub] = s([0, 0.45, 1, 0.6], [0, 0], 0x7a6a55, 0.6, 0.7);
  out[PlantType.EvergreenShrub] = s([0, 0.42, 1, 0.55], [0, 0], 0x2f4626, 1, 0);
  out[PlantType.DesertScrub] = s([0, 0.3, 1, 0.75], [0, 0], 0x8f7d58, 0.8, 0);
  out[PlantType.Cactus] = s([0, 0.88, 1, 0.13], [0, 0], 0x4a6a3e, 1, 0);
  out[PlantType.DwarfShrub] = s([0, 0.35, 1, 0.85], [0, 0], 0x7d6650, 0.7, 0.5);
  out[PlantType.Grass] = s([0.3, 0, 0.7, 0.95], [0, 0], 0xb59f62, 1, 0.3);
  out[PlantType.TallGrass] = s([0.25, 0, 0.9, 0.8], [0, 0], 0xc8b06a, 1, 0);
  out[PlantType.Sedge] = s([0.3, 0, 0.6, 1], [0, 0], 0xa69467, 1, 0.3);
  out[PlantType.DuneGrass] = s([0.25, 0, 0.8, 0.85], [0, 0], 0xb7ad7a, 1, 0);
  out[PlantType.Fern] = s([0.18, 0, 0.5, 1.05], [0, 0], 0x6f5a36, 1, 0.4);
  return out;
})();

/** Vertex roles of the base meshes (the shader places each vertex by role and type). */
const ROLE = { CrownBottom: 0, CrownRing: 1, CrownTop: 2, TrunkBase: 3, TrunkTop: 4 } as const;
const ROLE_BLADE_BASE = 5;
const ROLE_BLADE_TIP = 6;

/** Crown sides (a 5-sided bipyramid: 10 triangles). */
const CROWN_SIDES = 5;
/** Trunk sides (a 3-sided pyramid: 3 triangles). */
const TRUNK_SIDES = 3;
/** Grass blades per tuft (one triangle each, splayed so the tuft reads from above). */
const GRASS_BLADES = 5;

/** Base mesh of a pool: `shape` = (role, cos, sin) per vertex, indexed. */
export function shapeGeometry(kind: PlantKind): THREE.BufferGeometry {
  const shape: number[] = [];
  const index: number[] = [];
  const vert = (role: number, angle: number): number => {
    shape.push(role, Math.cos(angle), Math.sin(angle));
    return shape.length / 3 - 1;
  };
  if (kind === PlantKind.Grass) {
    for (let b = 0; b < GRASS_BLADES; b++) {
      const a = (2 * Math.PI * b) / GRASS_BLADES + 0.4;
      const p = vert(ROLE_BLADE_BASE, a - 0.7);
      const q = vert(ROLE_BLADE_BASE, a + 0.7);
      const t = vert(ROLE_BLADE_TIP, a);
      index.push(p, q, t);
    }
  } else {
    // Crown: bottom apex, ring, top apex; CCW from outside in the right-handed local frame.
    const bottom = vert(ROLE.CrownBottom, 0);
    const ring: number[] = [];
    for (let k = 0; k < CROWN_SIDES; k++)
      ring.push(vert(ROLE.CrownRing, (2 * Math.PI * k) / CROWN_SIDES));
    const top = vert(ROLE.CrownTop, 0);
    for (let k = 0; k < CROWN_SIDES; k++) {
      const a = ring[k] as number;
      const b = ring[(k + 1) % CROWN_SIDES] as number;
      index.push(a, b, bottom, b, a, top);
    }
    if (kind === PlantKind.Tree) {
      const base: number[] = [];
      for (let k = 0; k < TRUNK_SIDES; k++) {
        base.push(vert(ROLE.TrunkBase, (2 * Math.PI * k) / TRUNK_SIDES + 0.3));
      }
      const apex = vert(ROLE.TrunkTop, 0);
      for (let k = 0; k < TRUNK_SIDES; k++) {
        index.push(base[(k + 1) % TRUNK_SIDES] as number, base[k] as number, apex);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  // `position` is required by three.js (draw range, bounding volumes); the shader ignores it.
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(shape.length), 3));
  g.setAttribute('shape', new THREE.BufferAttribute(new Float32Array(shape), 3));
  g.setIndex(index);
  return g;
}

/**
 * A tree in the shadow map (M3-32), 10 triangles. The crown is cut open: the ring across it, and from its
 * axis a triangle out to each corner. From everywhere that has the very outline of the crown on screen,
 * whose edges all join the ends of the axis and the corners. The trunk is two triangles crossed.
 */
export function treeShadowGeometry(): THREE.BufferGeometry {
  const shape: number[] = [];
  const index: number[] = [];
  const vert = (role: number, x: number, z: number): number => shape.push(role, x, z) / 3 - 1;
  const bottom = vert(ROLE.CrownBottom, 1, 0);
  const top = vert(ROLE.CrownTop, 1, 0);
  const ring = Array.from({ length: CROWN_SIDES }, (_, k) => {
    const a = (2 * Math.PI * k) / CROWN_SIDES;
    return vert(ROLE.CrownRing, Math.cos(a), Math.sin(a));
  });
  ring.forEach((corner, k) => {
    index.push(bottom, corner, top);
    if (k > 1) index.push(ring[0] as number, ring[k - 1] as number, corner);
  });
  const apex = vert(ROLE.TrunkTop, 1, 0);
  for (const [x, z] of [
    [1, 0],
    [0, 1],
  ] as const) {
    index.push(vert(ROLE.TrunkBase, x, z), vert(ROLE.TrunkBase, -x, -z), apex);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(shape.length), 3));
  g.setAttribute('shape', new THREE.BufferAttribute(new Float32Array(shape), 3));
  g.setIndex(index);
  return g;
}

/** Per-instance attributes (28 + 4 bytes per plant). */
const INSTANCE_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 3, type: 'float32' },
  { name: 'iAttr', itemSize: 4, type: 'uint8' },
  { name: 'iClimate', itemSize: 4, type: 'int16' },
  { name: 'iFoliage', itemSize: 4, type: 'uint8' },
  { name: 'iBorn', itemSize: 1, type: 'float32' },
];

const lin = (hex: number): Rgb => hexToLinearRgb(hex);

/** Per-type uniform tables (`uShapeA`, `uShapeB`, `uLeafA`, `uLeafB`, `uBare`, `uBark`). */
function typeTables(): Record<string, THREE.IUniform> {
  const shapeA: THREE.Vector4[] = [];
  const shapeB: THREE.Vector4[] = [];
  const leafA: THREE.Vector3[] = [];
  const leafB: THREE.Vector3[] = [];
  const bare: THREE.Vector4[] = [];
  const bark: THREE.Vector4[] = [];
  for (let t = 0; t < PLANT_TYPE_COUNT; t++) {
    const info = PLANT_TYPES[t];
    const sh = SHAPES[t] as PlantShape;
    const scale = info ? (VEGETATION_KIND_SCALE[info.kind] as number) : 1;
    const [h0, h1] = info ? info.heightM : [0, 0];
    shapeA.push(new THREE.Vector4(...sh.crown));
    shapeB.push(new THREE.Vector4(sh.trunk[0], sh.trunk[1], h0 * scale, h1 * scale));
    const [c0, c1] = info ? info.colors : [0, 0];
    leafA.push(new THREE.Vector3(...lin(c0)));
    leafB.push(new THREE.Vector3(...lin(c1)));
    bare.push(new THREE.Vector4(...lin(sh.bare), sh.autumn));
    bark.push(new THREE.Vector4(...lin(sh.bark), sh.bareCrown));
  }
  return {
    uShapeA: { value: shapeA },
    uShapeB: { value: shapeB },
    uLeafA: { value: leafA },
    uLeafB: { value: leafB },
    uBare: { value: bare },
    uBark: { value: bark },
  };
}

/**
 * Defined in the shaders used while the camera is near the ground ({@link VEGETATION_NEAR_M}): plants
 * around it and in its way are seen through (M5-65). Else no fragment is ever thrown away.
 */
const NEAR_DEFINE = 'NEAR_VIEW';
/** Up to this height of the camera over the ground (metres): higher than any tree. */
const VEGETATION_NEAR_M = 45;

const N = PLANT_TYPE_COUNT;
const VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec4 uSeasonW;
uniform vec4 uSeasonTrendW;
uniform vec4 uShapeA[${N}];
uniform vec4 uShapeB[${N}];
uniform vec3 uLeafA[${N}];
uniform vec3 uLeafB[${N}];
uniform vec4 uBare[${N}];
uniform vec4 uBark[${N}];
uniform vec2 uFade;
uniform float uSizeScale;
uniform float uTime;
uniform vec3 uWind;
attribute vec3 shape;
attribute vec3 iPos;
attribute vec4 iAttr;
attribute vec4 iClimate;
attribute vec4 iFoliage;
attribute float iBorn;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vSnow;
varying highp vec3 vWorld;
${INSTANCE_GLSL}
${FOG_GLSL}
#ifdef ${NEAR_DEFINE}
uniform vec4 uSight;
varying mediump float vSeen;
${SIGHT_GLSL}
#endif
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
// Share of the vertex that is leaf (M3-31).
varying mediump float vLeaf;
${CLOUD_SHADOW_GLSL}
#endif
#ifdef ${SHADOW_DEFINE}
${SHADOW_PLACE_GLSL}
#endif
void main() {
  // Trees that lie on the ground (M5-59) have so much more.
  bool lies = iAttr.x > ${f(LYING_TYPE - 0.5)};
  int t = int(iAttr.x + 0.5) - (lies ? ${LYING_TYPE} : 0);
  vec4 A = uShapeA[t];
  vec4 B = uShapeB[t];
  // Season now (M2-08 blend; temperatures and foliage per plant from the chunk worker).
  float T = dot(iClimate, uSeasonW);
  float trend = dot(iClimate, uSeasonTrendW);
  float fol = clamp(dot(iFoliage, uSeasonW) * ${f(TEMPERATURE_SCALE / 255)}, 0.0, 1.0);
  float snow = 1.0 - smoothstep(${f(SNOW_FULL_C)}, ${f(SNOW_START_C)}, T);
  float role = shape.x;
  bool blade = role > 4.5;
  bool trunk = role > 2.5 && !blade;
  vec3 up = normalize(iPos);
  float H = mix(B.z, B.w, iAttr.y / 255.0) * uSizeScale;
  // Grass and low shrubs sink under snow.
  if (blade) H *= 1.0 - 0.85 * snow;
  float fade = distanceFade(length(iPos - cameraPosition), uFade) *
    smoothstep(0.0, ${f(VEGETATION_GROW_S)}, uTime - iBorn) * fogLife(fogValue(up));
  float crown = mix(uBark[t].w, 1.0, fol);
  vec3 lp;
  if (role < 0.5) lp = vec3(0.0, A.x, 0.0);
  else if (role < 1.5) lp = vec3(shape.y * A.w * crown, A.y, shape.z * A.w * crown);
  else if (role < 2.5) lp = vec3(0.0, A.z, 0.0);
  else if (role < 3.5) lp = vec3(shape.y * B.y, 0.0, shape.z * B.y);
  else if (role < 4.5) lp = vec3(0.0, B.x, 0.0);
  else if (role < 5.5) lp = vec3(shape.y * A.x, 0.0, shape.z * A.x);
  else lp = vec3(shape.y * A.w, A.z, shape.z * A.w);
  // On its side, the middle at its place, the trunk held up by the crown.
  if (lies) lp = vec3(lp.x, B.y - 0.7 * lp.z + 0.55 * A.w * lp.y, lp.y - 0.5);
  mat3 F = surfaceFrame(up, iAttr.w * ${f((2 * Math.PI) / 256)});
  vec3 off = F * lp;
  // Wind (M2-10 weather at the view centre): tangential sway, stronger for grass blades.
  float phase = dot(iPos, vec3(1731.3, 2311.7, 1937.1)) + iAttr.w * 0.1;
  vec3 w = uWind - up * dot(uWind, up);
  off += windSway(w * (blade ? 3.0 : 1.0), lp.y, phase, uTime);
  float metres = H * fade;
  vOffset = off * metres;
  vUp = up;
  vec3 world = iPos + off * (metres * uPlanetRadius / ${f(PLANET_RADIUS_M)});
  vWorld = world;
  vec3 leaf = mix(uLeafA[t], uLeafB[t], iAttr.z / 255.0);
  // Autumn (deciduous): while cooling, in the leaf-turning window (as the terrain tint).
  float cooling = smoothstep(${f(AUTUMN_TREND_START)}, ${f(AUTUMN_TREND_FULL)}, -trend);
  float leafWindow = (1.0 - smoothstep(${f(AUTUMN_PEAK_C)}, ${f(AUTUMN_WARM_C)}, T)) *
    smoothstep(${f(AUTUMN_COLD_C)}, ${f(AUTUMN_COLD_FULL_C)}, T);
  leaf = mix(leaf, ${v3(AUTUMN_COLOR)}, uBare[t].w * cooling * leafWindow);
  vAlbedo = trunk ? uBark[t].rgb : mix(uBare[t].rgb, leaf, fol);
  vSnow = snow * (trunk ? 0.2 : 1.0);
#ifdef ${QUALITY_DEFINE}
  vCloudShade = fade > 0.0 ? cloudShade(iPos) : 0.0;
  vLeaf = trunk ? 0.0 : fol * (1.0 - snow) * (t == ${PlantType.Cactus} ? 0.0 : 1.0);
#endif
#ifdef ${NEAR_DEFINE}
  // The crown as a ball about its widest place, the trunk as a pillar.
  vec3 foot = (iPos - cameraPosition) * ${f(PLANET_RADIUS_M)} / uPlanetRadius;
  float wide = A.w * crown * metres;
  float middle = blade ? 0.5 * A.z : A.y;
  float tall = blade ? 0.5 * A.z : max(A.z - A.y, A.y - A.x);
  vSeen = seenShare(uSight, foot + up * (middle * metres), up, wide, tall * metres);
  if (B.x > 0.0) {
    float pillar = 0.5 * B.x * metres;
    vSeen = min(vSeen, seenShare(uSight, foot + up * pillar, up, B.y * metres, pillar));
  }
#endif
#ifdef ${SHADOW_DEFINE}
  // Only the crown: the trunk stands on the ground its shadow begins on.
  if (role < 2.5) world = behindItself(world, 0.35 * A.w * metres);
  castShadow(world, 1.0);
#else
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
#endif
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec3 vAlbedo;
varying mediump float vSnow;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
#ifdef ${NEAR_DEFINE}
varying mediump float vSeen;
#endif
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
varying mediump float vLeaf;
${LEAF_GLSL}
${SHADOW_GLSL}
#endif
void main() {
#ifdef ${NEAR_DEFINE}
  // Fades are a fine dither, as the animals'.
  highp float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (vSeen < 0.995 && vSeen <= grain) discard;
#endif
  // Flat faces (low-poly): the triangle's own normal, facing the camera.
  // highp: close up a pixel spans millimetres, and the product of two such steps is 0 in 16 bits.
  highp vec3 facet = cross(dFdx(vOffset), dFdy(vOffset));
  highp float area = length(facet);
  mediump vec3 n = area > 0.0 ? facet / area : vUp;
  mediump vec3 V = normalize(cameraPosition - vWorld);
  if (dot(n, V) < 0.0) n = -n;
  mediump vec3 up = normalize(vUp);
  mediump float nUp = dot(n, up);
  // Snow on crowns and branches facing up (conifers in winter).
  mediump vec3 albedo = mix(vAlbedo, ${v3(SNOW_ALBEDO)}, vSnow * 0.85 * smoothstep(0.05, 0.55, nUp));
  mediump float cosSun = dot(up, uSunDir);
  mediump vec3 sun = sunlightColor(cosSun);
#ifdef ${QUALITY_DEFINE}
  sun *= 1.0 - vCloudShade;
  sun = sun * (1.0 - modelShadow(vWorld, n));
#endif
  mediump vec3 col = albedo * (sun * max(dot(n, uSunDir), 0.0) +
    ambientColor(cosSun) * (0.75 + 0.25 * nUp));
#ifdef ${QUALITY_DEFINE}
  // Leaves with the sun behind them glow (M3-31).
  col += albedo * LEAF_LIGHT * sun * (vLeaf * leafLight(dot(n, uSunDir), -dot(V, uSunDir)));
#endif
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius, skyColor(cosSun),
    hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** One chunk's plants split by pool (copied once when the chunk arrives). */
interface ChunkPlants {
  readonly key: string;
  readonly lod: number;
  /** The chunk mesh the plants came with (a rebuilt chunk replaces it). */
  readonly token: unknown;
  readonly counts: [number, number, number];
  readonly pools: readonly PoolArrays[];
  /** Which tree each of the tree pool is (`plantCellKey`, M5-59). */
  readonly trees: Uint32Array;
  /** Bounding sphere of the plants (world units), tall plants included. */
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly radius: number;
  /**
   * Largest distance of a plant's base from the planet centre (world units). No plant of the
   * chunk is nearer to a camera outside that sphere than `|camera| - baseRadius`, and the shader
   * fades each plant by the distance of its base (see {@link plantDistanceBound}).
   */
  readonly baseRadius: number;
  /** Render clock time the chunk's plants of each pool were first drawn (grow-in), or NaN. */
  born: [number, number, number];
}

interface PoolArrays {
  readonly iPos: Float32Array;
  readonly iAttr: Uint8Array;
  readonly iClimate: Int16Array;
  readonly iFoliage: Uint8Array;
}

/** Splits a chunk's plants by kind (pool). */
function splitPlants(key: string, token: unknown, plants: PlantInstances): ChunkPlants | null {
  const n = plants.count;
  if (n === 0) return null;
  const counts: [number, number, number] = [0, 0, 0];
  const kindOf = new Uint8Array(n);
  let tallest = 0;
  for (let k = 0; k < n; k++) {
    const info = PLANT_TYPES[plants.attributes[4 * k] as number];
    const kind = info ? info.kind : PlantKind.Grass;
    kindOf[k] = kind;
    counts[kind]++;
    if (info)
      tallest = Math.max(
        tallest,
        (info.heightM[1] as number) * (VEGETATION_KIND_SCALE[kind] as number),
      );
  }
  const pools: PoolArrays[] = counts.map((c) => ({
    iPos: new Float32Array(3 * c),
    iAttr: new Uint8Array(4 * c),
    iClimate: new Int16Array(4 * c),
    iFoliage: new Uint8Array(4 * c).fill(255),
  }));
  const trees = new Uint32Array(counts[PlantKind.Tree]);
  const fill = [0, 0, 0];
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const pos = plants.positions;
  for (let k = 0; k < n; k++) {
    const kind = kindOf[k] as number;
    const at = fill[kind] as number;
    fill[kind] = at + 1;
    if (kind === PlantKind.Tree) trees[at] = plants.cells[k] as number;
    const p = pools[kind] as PoolArrays;
    p.iPos.set(pos.subarray(3 * k, 3 * k + 3), 3 * at);
    p.iAttr.set(plants.attributes.subarray(4 * k, 4 * k + 4), 4 * at);
    if (plants.climate) p.iClimate.set(plants.climate.subarray(4 * k, 4 * k + 4), 4 * at);
    else p.iClimate.fill(40 * TEMPERATURE_SCALE, 4 * at, 4 * at + 4);
    if (plants.foliage) p.iFoliage.set(plants.foliage.subarray(4 * k, 4 * k + 4), 4 * at);
    cx += pos[3 * k] as number;
    cy += pos[3 * k + 1] as number;
    cz += pos[3 * k + 2] as number;
  }
  cx /= n;
  cy /= n;
  cz /= n;
  let r2 = 0;
  let base2 = 0;
  for (let k = 0; k < n; k++) {
    const x = pos[3 * k] as number;
    const y = pos[3 * k + 1] as number;
    const z = pos[3 * k + 2] as number;
    const dx = x - cx;
    const dy = y - cy;
    const dz = z - cz;
    r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
    base2 = Math.max(base2, x * x + y * y + z * z);
  }
  return {
    key,
    lod: parseChunkKey(key).lod,
    token,
    counts,
    pools,
    trees,
    cx,
    cy,
    cz,
    radius: Math.sqrt(r2) + tallest / PLANET_RADIUS_M,
    baseRadius: Math.sqrt(base2),
    born: [NaN, NaN, NaN],
  };
}

/** Counters of the last {@link VegetationLayer.update}. */
export interface VegetationStats {
  /** Instances drawn per pool (trees, shrubs, grass). */
  readonly instances: readonly [number, number, number];
  readonly triangles: number;
  /** The budget the terrain left this frame. */
  readonly budget: number;
  /** What they are planned to use once the fades have settled, at least {@link triangles}. */
  readonly planned: number;
  /** Chunks with plants drawn whole and in the view; chunks whose plants are drawn. */
  readonly candidates: number;
  readonly chunks: number;
  /** Current fade-out distance per pool (metres). */
  readonly fadeFarM: readonly [number, number, number];
  /** True if the budget dropped plants the fade distance wanted (fading out toward the cut). */
  readonly cut: boolean;
  /** Main-thread time of the last update (ms) and whether it refilled the pools. */
  readonly updateMs: number;
  readonly repacked: boolean;
}

/** Options of {@link createVegetationLayer}. */
export interface VegetationLayerOptions {
  readonly radius: number;
  /** The planet's shared uniforms (sun, season, radius). */
  readonly uniforms: PlanetUniforms;
  /** World radius of the ground drawn there, for trees off their place (M5-59). Default: the sphere. */
  readonly groundAt?: (x: number, y: number, z: number) => number;
}

/** The instanced vegetation of the drawn planet. */
export interface VegetationLayer {
  readonly object: THREE.Group;
  /** What of it throws shadows (M3-32). */
  readonly casters: readonly ShadowCaster[];
  /** A chunk mesh arrived (its `plants`, if any, become drawable). */
  chunkCreated(key: string, data: ChunkMeshData, token: unknown): void;
  /** A chunk mesh was freed (`token` = the one given to `chunkCreated`). */
  chunkDisposed(key: string, token: unknown): void;
  /**
   * Chooses and fills the instances for this frame: chunks in `drawnKeys` (drawn whole) inside the
   * camera frustum, nearest first, within `instanceTriangleBudget(terrainTriangles)`. `nowS` is a
   * render clock in seconds (wind, grow-in).
   */
  update(
    camera: THREE.PerspectiveCamera,
    drawnKeys: ReadonlySet<string>,
    terrainTriangles: number,
    nowS: number,
  ): VegetationStats;
  /** Chunks whose trees are drawn (the terrain fades its canopy tint there). */
  readonly treeChunks: ReadonlySet<string>;
  /** Tree fade (near, far) in world units, for the terrain's canopy tint. */
  readonly treeFade: THREE.Vector2;
  /**
   * Places kept free of plants: the feet of the effigies (M4-02) and the settlements (M5-03).
   * Refills the pools when `places` is another array than before.
   */
  setClearings(places: readonly Clearing[]): void;
  /**
   * The trees the god's hand has pulled up are not drawn where they grew, and those that lie on the
   * ground are (M5-59, `SimView.trees`). Refills the pools when `taken` is another array than before:
   * no chunk is rebuilt. Call it every frame.
   */
  setTrees(trees: {
    readonly taken: readonly number[];
    readonly lying: readonly TreeSample[];
  }): void;
  /** The tree in the hand is drawn there and nowhere else; null: there is none. */
  setHeldTree(held: HeldTree | null): void;
  /** The tree drawn at a point of the canvas (CSS px), if `isSeen` says so of its place; or null. */
  pickTree(
    x: number,
    y: number,
    view: {
      readonly camera: THREE.PerspectiveCamera;
      readonly width: number;
      readonly height: number;
    },
    isSeen: (at: Vec3, heightM: number) => boolean,
  ): number | null;
  /** Where a tree is drawn now, and how far over the ground its middle is; null: it is not. */
  treePlace(tree: number): { readonly at: Vec3; readonly overM: number } | null;
  /** Wind at the view (world-space vector, m/s). */
  setWind(x: number, y: number, z: number): void;
  /**
   * Camera ground blend (0 orbit .. 1 ground view, M3-06): plant sizes move smoothly from the
   * stylized ones toward {@link VEGETATION_GROUND_SCALE}.
   */
  setGround(ground: number): void;
  /**
   * What stands in the way of a camera so many metres over the ground is seen through (M5-65).
   */
  setSight(sight: Sight, heightM: number): void;
  /** Calls `compile` with every material there is on the meshes, so that none waits for its first use. */
  compileAll(compile: () => void): void;
  readonly stats: VegetationStats;
  dispose(): void;
}

/** An element of a matrix. */
const e = (m: ArrayLike<number>, i: number): number => m[i] as number;

const FRUSTUM = new THREE.Frustum();
const PROJ = new THREE.Matrix4();
const SPHERE = new THREE.Sphere();

/** Creates the vegetation layer (three pools, hidden until plants arrive). */
export function createVegetationLayer(options: VegetationLayerOptions): VegetationLayer {
  const { radius } = options;
  const toWorld = radius / PLANET_RADIUS_M;
  const group = new THREE.Group();
  group.name = 'vegetation';
  const tables = typeTables();
  const shared = options.uniforms.values;
  const time = { value: 0 };
  const wind = { value: new THREE.Vector3() };
  const fades = VEGETATION_POOLS.map(() => ({ value: new THREE.Vector2(0, 0) }));
  const sizeScales = VEGETATION_POOLS.map(() => ({ value: 1 }));
  const fullFar = VEGETATION_FADE_FAR_M.map((m) => m * toWorld);
  const fadeFar = [...fullFar];
  const bases = VEGETATION_POOLS.map((_, kind) => shapeGeometry(kind as PlantKind));
  const sightNow = { value: new THREE.Vector4() };
  /** With the material from above, and the one near the ground. */
  const allPools: {
    readonly pool: InstancePool;
    readonly materials: readonly [THREE.ShaderMaterial, THREE.ShaderMaterial];
  }[] = [];
  let loosePool: InstancePool | null = null;
  const pools = VEGETATION_POOLS.map((name, kind) => {
    const material = (isNear: boolean, fade: THREE.IUniform): THREE.ShaderMaterial =>
      options.uniforms.quality.add(
        new THREE.ShaderMaterial({
          name: `vegetation-${name}`,
          defines: isNear ? { [NEAR_DEFINE]: '' } : {},
          uniforms: {
            uSunDir: shared.uSunDir,
            uFlash: shared.uFlash,
            uGround: shared.uGround,
            uPlanetRadius: shared.uPlanetRadius,
            uFogMap: shared.uFogMap,
            uFogOn: shared.uFogOn,
            uFogMix: shared.uFogMix,
            uSeasonW: shared.uSeasonW,
            uSeasonTrendW: shared.uSeasonTrendW,
            ...cloudFieldUniforms(options.uniforms),
            ...shadowUniforms(options.uniforms),
            ...tables,
            uFade: fade,
            uSizeScale: sizeScales[kind] as THREE.IUniform,
            uTime: time,
            uWind: wind,
            uSight: sightNow,
          },
          vertexShader: VERTEX,
          fragmentShader: FRAGMENT,
          side: kind === PlantKind.Grass ? THREE.DoubleSide : THREE.FrontSide,
        }),
      );
    const poolOf = (title: string, fade: THREE.IUniform, capacity: number): InstancePool => {
      const both = [material(false, fade), material(true, fade)] as const;
      const pool = new InstancePool({
        name: `vegetation-${title}`,
        geometry: bases[kind] as THREE.BufferGeometry,
        material: both[0],
        attributes: INSTANCE_ATTRIBUTES,
        capacity,
      });
      group.add(pool.mesh);
      allPools.push({ pool, materials: both });
      return pool;
    };
    // They do not give way to the budget: the player has put them there.
    if (kind === PlantKind.Tree) {
      const far = fullFar[kind] as number;
      const fade = { value: new THREE.Vector2(VEGETATION_FADE_NEAR * far, far) };
      loosePool = poolOf('loose', fade, 8);
    }
    return poolOf(name, fades[kind] as THREE.IUniform, 1024);
  });
  const tris = pools.map((p) => p.trianglesPerInstance);
  const chunks = new Map<string, ChunkPlants>();
  let drawnOrder: string[] = [];
  let included = new Set<ChunkPlants>();
  let lastTime = NaN;
  let clockStart = NaN;
  const treeChunks = new Set<string>();
  const treeFade = new THREE.Vector2();
  let clearings: readonly Clearing[] = [];
  /**
   * Plants of `src` standing in a clearing never grow in; at its edge by chance, the same ones
   * whenever the chunk is rebuilt.
   */
  const clear = (c: ChunkPlants, src: PoolArrays, born: Float32Array, first: number): void => {
    for (const place of clearings) {
      const { at: p, radiusM, thinM = radiusM } = place;
      const wood = thinM * toWorld;
      // On the plants' sphere: they stand near the chunk's highest base, not at sea level.
      const r = c.baseRadius;
      const [px, py, pz] = [p.x * r, p.y * r, p.z * r];
      if (Math.hypot(px - c.cx, py - c.cy, pz - c.cz) > 2 * c.radius + wood) continue;
      for (let k = 0; 3 * k < src.iPos.length; k++) {
        const x = src.iPos[3 * k] as number;
        const y = src.iPos[3 * k + 1] as number;
        const z = src.iPos[3 * k + 2] as number;
        const l = Math.hypot(x, y, z);
        const [, size = 0, tint = 0, turn = 0] = src.iAttr.subarray(4 * k, 4 * k + 4);
        if (isCleared(place, x / l, y / l, z / l, size, tint, turn)) born[first + k] = 1e9;
      }
    }
  };

  // Trees off their place (M5-59).
  let trees: { readonly taken: readonly number[]; readonly lying: readonly TreeSample[] } = {
    taken: [],
    lying: [],
  };
  /** Not drawn where they grew. */
  let hidden: ReadonlySet<number> = new Set();
  let held: HeldTree | null = null;
  /** The one in the hand, or the last that was. */
  let heldTree: LooseTree | null = null;
  let lying: readonly LooseTree[] = [];
  const cameraAt = new THREE.Vector3();
  const loose = createLooseTrees({
    pool: loosePool as unknown as InstancePool,
    radius,
    groundAt: options.groundAt ?? (() => radius),
    camera: () => cameraAt,
  });
  /** The tree that grew in that cell and how it looks, if its chunk is there. */
  const grown = (cell: number): LooseTree | null => {
    for (const c of chunks.values()) {
      const k = c.trees.indexOf(cell);
      const src = c.pools[PlantKind.Tree];
      if (k < 0 || !src) continue;
      const [x = 0, y = 0, z = 0] = src.iPos.subarray(3 * k, 3 * k + 3);
      const l = Math.hypot(x, y, z);
      const [type = 0, size = 0, tint = 0, rotation = 0] = src.iAttr.subarray(4 * k, 4 * k + 4);
      const look: PlantClimate = {
        climate: src.iClimate.slice(4 * k, 4 * k + 4),
        foliage: src.iFoliage.slice(4 * k, 4 * k + 4),
      };
      return {
        tree: { cell, at: { x: x / l, y: y / l, z: z / l }, type, size, tint, rotation },
        look,
      };
    }
    return null;
  };
  /** Those that lie, with their look as far as it is known. */
  const showLying = (): void => {
    const known = new Map(lying.map((t) => [t.tree.cell, t.look]));
    if (heldTree) known.set(heldTree.tree.cell, heldTree.look);
    lying = trees.lying
      .filter((t) => t.cell !== held?.tree)
      .map((tree) => ({ tree, look: known.get(tree.cell) ?? grown(tree.cell)?.look }));
  };
  const hide = (): void => {
    hidden = new Set(held ? [...trees.taken, held.tree] : trees.taken);
    drawnOrder = [];
  };
  /** The runs of the tree pool as they were filled last: which chunk, from where on. */
  let treeRuns: { readonly c: ChunkPlants; readonly first: number }[] = [];
  const zero: [number, number, number] = [0, 0, 0];
  let stats: VegetationStats = {
    instances: zero,
    triangles: 0,
    budget: 0,
    planned: 0,
    candidates: 0,
    chunks: 0,
    fadeFarM: [...VEGETATION_FADE_FAR_M] as [number, number, number],
    cut: false,
    updateMs: 0,
    repacked: false,
  };
  const useNear = (isNear: boolean): void => {
    for (const { pool, materials } of allPools) pool.mesh.material = materials[isNear ? 1 : 0];
  };
  const setWind = (x: number, y: number, z: number): void => {
    wind.value.set(x, y, z).multiplyScalar(VEGETATION_SWAY_PER_MPS);
  };
  setWind(VEGETATION_DEFAULT_WIND_MPS, 0, 0);

  // Shadows (M3-32): the trees around the camera's target, also those beside the picture.
  const treeCast = new InstancePool({
    name: 'vegetation-shadow',
    geometry: treeShadowGeometry(),
    material: shadowMaterial(pools[PlantKind.Tree]?.mesh.material as THREE.ShaderMaterial),
    attributes: INSTANCE_ATTRIBUTES,
    capacity: 512,
  });
  treeCast.begin();
  treeCast.end();
  /** Chunks whose trees are drawn, or would be if the camera turned to them, as of this frame. */
  let castChunks: () => readonly ChunkPlants[] = () => [];
  /** Which trees of a chunk stand: birth times, 1e9 = gone; for these clearings and hidden trees. */
  interface Standing {
    readonly clearings: readonly Clearing[];
    readonly hidden: ReadonlySet<number>;
    readonly born: Float32Array;
  }
  const standing = new WeakMap<ChunkPlants, Standing>();
  const standingIn = (c: ChunkPlants): Float32Array => {
    const known = standing.get(c);
    if (known?.clearings === clearings && known.hidden === hidden) return known.born;
    const born = new Float32Array(c.trees.length).fill(-1e9);
    clear(c, c.pools[PlantKind.Tree] as PoolArrays, born, 0);
    c.trees.forEach((cell, k) => {
      if (hidden.has(cell)) born[k] = 1e9;
    });
    standing.set(c, { clearings, hidden, born });
    return born;
  };
  let castPlaces = new Float64Array(PLACE_STRIDE * 1024);
  /** Per place: its tree as `run * CAST_RUN + index`; the last run are the loose ones. */
  let castFrom = new Int32Array(1024);
  let castRuns: { readonly src: PoolArrays; readonly born: Float32Array; readonly at: number }[] =
    [];
  const CAST_RUN = 65_536;
  const castTrees: ShadowCaster = {
    pool: treeCast,
    get places() {
      return castPlaces;
    },
    gather(at, reachM, cam) {
      castRuns = [];
      let n = 0;
      if (!group.visible) return 0;
      const reach = reachM * toWorld;
      const [fadeNear, fadeEnd] = (
        fades[PlantKind.Tree] as { value: THREE.Vector2 }
      ).value.toArray();
      const add = (src: PoolArrays, born: Float32Array, count: number, first: number): void => {
        if (castFrom.length < n + count) {
          const more = new Int32Array(2 * (n + count));
          more.set(castFrom);
          castFrom = more;
          const places = new Float64Array(PLACE_STRIDE * more.length);
          places.set(castPlaces);
          castPlaces = places;
        }
        const run = castRuns.push({ src, born, at: first }) - 1;
        const { iPos, iAttr } = src;
        for (let k = 0; k < count; k++) {
          if ((born[k] as number) > 1e8) continue;
          const x = iPos[3 * k] as number;
          const y = iPos[3 * k + 1] as number;
          const z = iPos[3 * k + 2] as number;
          if ((x - at.x) ** 2 + (y - at.y) ** 2 + (z - at.z) ** 2 > reach * reach) continue;
          // As in the shader: it shrinks away with the distance.
          const away = Math.sqrt((x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2);
          const there = 1 - smoothstep(fadeNear, fadeEnd, away);
          if (there <= 0) continue;
          const type = iAttr[4 * k] as number;
          const kind = type % LYING_TYPE;
          const size = iAttr[4 * k + 1] as number;
          const o = PLACE_STRIDE * n;
          castPlaces[o] = x;
          castPlaces[o + 1] = y;
          castPlaces[o + 2] = z;
          castPlaces[o + 3] =
            0.9 * there * (SHAPES[kind]?.crown[3] ?? 0) * treeHeightM({ type: kind, size });
          castFrom[n++] = run * CAST_RUN + k;
        }
      };
      for (const c of castChunks()) {
        const d = Math.hypot(at.x - c.cx, at.y - c.cy, at.z - c.cz) - c.radius;
        if (d > reach) continue;
        const src = c.pools[PlantKind.Tree] as PoolArrays;
        const born = c.born[PlantKind.Tree] as number;
        add(src, standingIn(c), c.trees.length, Number.isNaN(born) ? -1e9 : born);
      }
      const free = loosePool as unknown as InstancePool;
      if (free.count > 0) {
        const src = Object.fromEntries(
          INSTANCE_ATTRIBUTES.map(({ name }) => [name, free.array(name)]),
        ) as unknown as PoolArrays & { readonly iBorn: Float32Array };
        add(src, src.iBorn, free.count, -1e9);
      }
      return n;
    },
    take(i) {
      const from = castFrom[i] as number;
      const { src, at } = castRuns[Math.floor(from / CAST_RUN)] as (typeof castRuns)[number];
      const k = from % CAST_RUN;
      const to = treeCast.reserve(1);
      const copy = (name: keyof PoolArrays, size: number): void => {
        const target = treeCast.array(name);
        for (let c = 0; c < size; c++) target[size * to + c] = src[name][size * k + c] as number;
      };
      copy('iPos', 3);
      copy('iAttr', 4);
      copy('iClimate', 4);
      copy('iFoliage', 4);
      treeCast.array('iBorn')[to] = at;
    },
  };

  /** `near`: {@link plantDistanceBound} of the chunk (world units). */
  const candidates: { c: ChunkPlants; source: InstanceSource; near: number }[] = [];
  return {
    object: group,
    casters: [castTrees],
    treeChunks,
    treeFade,
    setWind,
    setClearings(places) {
      if (places === clearings) return;
      clearings = places;
      drawnOrder = [];
    },
    setTrees(next) {
      if (next === trees) return;
      const isOther = next.taken !== trees.taken;
      trees = next;
      showLying();
      if (isOther) hide();
    },
    setHeldTree(next) {
      const isOther = next?.tree !== held?.tree;
      if (isOther && next) {
        heldTree = lying.find((t) => t.tree.cell === next.tree) ?? grown(next.tree);
      }
      held = next;
      if (!isOther) return;
      // `heldTree` stays known: where it lies next, its own chunk may be gone.
      showLying();
      hide();
    },
    pickTree(x, y, { camera, width, height }, isSeen) {
      const { iPos, iAttr, iBorn } = {
        iPos: pools[0]?.array('iPos') as Float32Array,
        iAttr: pools[0]?.array('iAttr') as Uint8Array,
        iBorn: pools[0]?.array('iBorn') as Float32Array,
      };
      PROJ.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const m = PROJ.elements;
      const cam = camera.position;
      const pageX = (px: number, py: number, pz: number, w: number): number =>
        (0.5 + (0.5 * (e(m, 0) * px + e(m, 4) * py + e(m, 8) * pz + e(m, 12))) / w) * width;
      const pageY = (px: number, py: number, pz: number, w: number): number =>
        (0.5 - (0.5 * (e(m, 1) * px + e(m, 5) * py + e(m, 9) * pz + e(m, 13))) / w) * height;
      const depth = (px: number, py: number, pz: number): number =>
        e(m, 3) * px + e(m, 7) * py + e(m, 11) * pz + e(m, 15);
      const pxPerUnit = 0.5 * height * e(camera.projectionMatrix.elements, 5);
      const found: { cell: number; px: number; at: Vec3; tall: number }[] = [];
      const look = (
        ...[cell, px, py, pz, type, size, lies]: [
          ...[cell: number, x: number, y: number, z: number],
          ...[type: number, size: number, lies: boolean],
        ]
      ): void => {
        const away = Math.hypot(px - cam.x, py - cam.y, pz - cam.z);
        const tall = treeHeightM({ type, size }) * (sizeScales[0]?.value ?? 1);
        const high = tall * toWorld;
        // Not what is hardly there any more, nor what the camera looks through.
        const [near, far] = fades[0]?.value.toArray() ?? [0, 0];
        if (away > 0.5 * (near + far) || away < high) return;
        const w = depth(px, py, pz);
        if (!(w > 0)) return;
        const l = Math.hypot(px, py, pz);
        const top = lies ? 1 : 1 + high / l;
        const w2 = depth(px * top, py * top, pz * top);
        if (!(w2 > 0)) return;
        const crown = SHAPES[type]?.crown[3] ?? 0.3;
        const under = treeUnder(
          {
            ...{ footX: pageX(px, py, pz, w), footY: pageY(px, py, pz, w) },
            topX: pageX(px * top, py * top, pz * top, w2),
            topY: pageY(px * top, py * top, pz * top, w2),
            wide: ((lies ? 0.4 : crown) * high * pxPerUnit) / w,
          },
          x,
          y,
        );
        if (under < Infinity) {
          found.push({ cell, px: under, at: { x: px / l, y: py / l, z: pz / l }, tall });
        }
      };
      for (const { c, first } of treeRuns) {
        for (let k = 0; k < c.trees.length; k++) {
          const i = first + k;
          if ((iBorn[i] as number) > 1e8) continue;
          look(
            c.trees[k] as number,
            iPos[3 * i] as number,
            iPos[3 * i + 1] as number,
            iPos[3 * i + 2] as number,
            iAttr[4 * i] as number,
            iAttr[4 * i + 1] as number,
            false,
          );
        }
      }
      for (const { tree } of lying) {
        const { x: a, y: b, z: c } = tree.at;
        const r = (options.groundAt ?? (() => radius))(a, b, c);
        look(tree.cell, a * r, b * r, c * r, tree.type, tree.size, true);
      }
      found.sort((a, b) => a.px - b.px);
      return found.find((t) => isSeen(t.at, t.tall))?.cell ?? null;
    },
    treePlace(cell) {
      if (held?.tree === cell && heldTree) {
        const { at } = held;
        return { at, overM: loose.airM + 0.5 * treeHeightM(heldTree.tree) };
      }
      const down = trees.lying.find((t) => t.cell === cell);
      if (down) return { at: down.at, overM: 1 };
      const tree = hidden.has(cell) ? null : grown(cell)?.tree;
      return tree ? { at: tree.at, overM: 0.5 * treeHeightM(tree) } : null;
    },
    setSight({ dir, clearM }, heightM) {
      const isNear = heightM < VEGETATION_NEAR_M || clearM > 0;
      sightNow.value.set(dir.x, dir.y, dir.z, clearM);
      useNear(isNear);
    },
    compileAll(compile) {
      for (const isNear of [true, false]) {
        useNear(isNear);
        compile();
      }
    },
    setGround(ground) {
      const g = Math.min(1, Math.max(0, Number.isFinite(ground) ? ground : 0));
      for (let k = 0; k < 3; k++) {
        (sizeScales[k] as { value: number }).value =
          1 + ((VEGETATION_GROUND_SCALE[k] as number) - 1) * g;
      }
    },
    get stats() {
      return stats;
    },
    chunkCreated(key, data, token) {
      if (!data.plants) return;
      const c = splitPlants(key, token, data.plants);
      if (!c) return;
      const old = chunks.get(key);
      chunks.set(key, c);
      if (lying.some((t) => !t.look && c.trees.includes(t.tree.cell))) showLying();
      if (!old?.born.some((t) => !Number.isNaN(t))) return;
      // A rebuilt chunk (M4-04, terrain edits): its plants move with the ground, they do not grow
      // in again.
      c.born = [...old.born];
      drawnOrder = [];
    },
    chunkDisposed(key, token) {
      if (chunks.get(key)?.token === token) chunks.delete(key);
    },
    update(camera, drawnKeys, terrainTriangles, nowS) {
      const t0 = performance.now();
      const dt = Number.isFinite(lastTime) ? Math.min(0.25, Math.max(0, nowS - lastTime)) : 0;
      lastTime = nowS;
      if (!Number.isFinite(clockStart)) clockStart = nowS;
      time.value = nowS - clockStart;
      PROJ.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      FRUSTUM.setFromProjectionMatrix(PROJ);
      const cam = camera.position;
      const camRadius = cam.length();
      candidates.length = 0;
      for (const key of drawnKeys) {
        const c = chunks.get(key);
        if (!c) continue;
        SPHERE.center.set(c.cx, c.cy, c.cz);
        SPHERE.radius = c.radius;
        if (!FRUSTUM.intersectsSphere(SPHERE)) continue;
        const d = Math.max(0, Math.hypot(cam.x - c.cx, cam.y - c.cy, cam.z - c.cz) - c.radius);
        const near = plantDistanceBound(d, camRadius, c.baseRadius);
        candidates.push({ c, source: { distance: d, counts: c.counts }, near });
      }
      candidates.sort((a, b) => a.source.distance - b.source.distance);
      cameraAt.copy(cam);
      loose.update(lying, heldTree, held, dt);
      const budget = instanceTriangleBudget(terrainTriangles + loose.triangles, {
        total: FRAME_TRIANGLE_BUDGET,
        reserve: VEGETATION_TRIANGLE_RESERVE,
        cap: VEGETATION_TRIANGLE_CAP,
      });
      // Plan against the full fade distances (no feedback from the current fade, so no
      // oscillation); the fade distance then follows where the budget cut, smoothly.
      const plan = planInstanceSources(
        candidates.map((e) => e.source),
        tris,
        fullFar,
        budget,
      );
      let cut = false;
      for (let p = 0; p < 3; p++) {
        const c = plan.cut[p] as number;
        if (c < Infinity) cut = true;
        const target = Math.min(fullFar[p] as number, c);
        // Inward (a cut) at the base time constant, outward slower (the budget may cut again).
        const tau =
          target < (fadeFar[p] as number) ? VEGETATION_FADE_TAU_S : 3 * VEGETATION_FADE_TAU_S;
        fadeFar[p] = approach(fadeFar[p] as number, target, dt, tau);
        (fades[p] as { value: THREE.Vector2 }).value.set(
          (fadeFar[p] as number) * VEGETATION_FADE_NEAR,
          fadeFar[p] as number,
        );
      }
      treeFade.copy((fades[PlantKind.Tree] as { value: THREE.Vector2 }).value);
      // Refill only when the drawn set changed.
      const order: string[] = [];
      for (let i = 0; i < candidates.length; i++) {
        const row = plan.include[i] as boolean[];
        const e = candidates[i] as { c: ChunkPlants; near: number };
        // Plants at or beyond the current fade distance would be drawn at size 0: skip them. The
        // bound includes the camera's height above the chunk's plants, so a pool whose fade
        // distance the budget pulled below that height (~1.12-1.25R) packs nothing and its draw
        // call is hidden (M3-22); it comes back through the normal grow-in when the fade rises.
        for (let p = 0; p < 3; p++) row[p] = !!row[p] && e.near < (fadeFar[p] as number);
        order.push(`${e.c.key}:${row[0] ? 1 : 0}${row[1] ? 1 : 0}${row[2] ? 1 : 0}`);
      }
      castChunks = () => {
        // What the budget left out throws no shadow either; what is only beside the picture does.
        const out = new Set(
          candidates.flatMap(({ c }, i) => (plan.include[i]?.[PlantKind.Tree] ? [] : [c])),
        );
        return [...drawnKeys].flatMap((key) => {
          const c = chunks.get(key);
          return c && c.trees.length > 0 && !out.has(c) ? [c] : [];
        });
      };
      let repacked = false;
      let same = order.length === drawnOrder.length;
      for (let i = 0; same && i < order.length; i++) same = order[i] === drawnOrder[i];
      if (!same) {
        repacked = true;
        drawnOrder = order;
        // Trees already drawn by a parent or child chunk last frame keep their age (same trees).
        const drawnBefore = new Set(treeChunks);
        treeChunks.clear();
        const before = included;
        included = new Set();
        for (const pool of pools) pool.begin();
        treeRuns = [];
        for (let i = 0; i < candidates.length; i++) {
          const row = plan.include[i] as readonly boolean[];
          const c = (candidates[i] as { c: ChunkPlants }).c;
          for (let p = 0; p < 3; p++) {
            if (!row[p]) {
              c.born[p] = NaN;
              continue;
            }
            if (Number.isNaN(c.born[p])) {
              c.born[p] =
                p === PlantKind.Tree && relativeDrawn(c.key, drawnBefore) ? -1e9 : time.value;
            }
            const n = c.counts[p] as number;
            const pool = pools[p] as InstancePool;
            const first = pool.reserve(n);
            const src = c.pools[p] as PoolArrays;
            (pool.array('iPos') as Float32Array).set(src.iPos, 3 * first);
            (pool.array('iAttr') as Uint8Array).set(src.iAttr, 4 * first);
            (pool.array('iClimate') as Int16Array).set(src.iClimate, 4 * first);
            (pool.array('iFoliage') as Uint8Array).set(src.iFoliage, 4 * first);
            const born = pool.array('iBorn') as Float32Array;
            born.fill(c.born[p] as number, first, first + n);
            clear(c, src, born, first);
            if (p === PlantKind.Tree) {
              treeChunks.add(c.key);
              treeRuns.push({ c, first });
              if (hidden.size > 0) {
                for (let k = 0; k < n; k++) {
                  if (hidden.has(c.trees[k] as number)) born[first + k] = 1e9;
                }
              }
            }
            included.add(c);
          }
        }
        for (const pool of pools) pool.end();
        // Chunks no longer drawn grow in again when they come back.
        for (const c of before) if (!included.has(c)) c.born = [NaN, NaN, NaN];
      }
      stats = {
        instances: [pools[0]?.count ?? 0, pools[1]?.count ?? 0, pools[2]?.count ?? 0],
        triangles: pools.reduce((s, p) => s + p.triangles, loose.triangles),
        budget,
        planned: plan.triangles + loose.triangles,
        candidates: candidates.length,
        chunks: candidates.filter((_, i) => (plan.include[i] as boolean[]).some(Boolean)).length,
        fadeFarM: fadeFar.map((d) => d / toWorld) as [number, number, number],
        cut,
        updateMs: performance.now() - t0,
        repacked,
      };
      return stats;
    },
    dispose() {
      for (const { pool, materials } of allPools) {
        pool.dispose();
        for (const m of materials) m.dispose();
      }
      for (const base of bases) base.dispose();
      chunks.clear();
    },
  };
}

/**
 * Lower bound of the distance from the camera to any plant base of a chunk (world units): the
 * larger of the distance to its bounding sphere (`sphereDistance`) and the camera's height above
 * the sphere through its highest plant base (`cameraRadius - baseRadius`, from the triangle
 * inequality |c - p| >= |c| - |p|). The plant shader fades by the base's distance, so a chunk whose
 * bound is at or beyond a pool's fade distance would draw that pool's plants at size 0 everywhere.
 * The height term is what drops the budget-cut trees between ~1.12R and 1.25R: their fade distance
 * is below the camera's height over the ground, which the bounding sphere of a large lod-5 chunk
 * (reaching up toward the camera) does not show. Per chunk rather than above sea level, so plants on
 * high ground, which are nearer, are kept.
 */
export function plantDistanceBound(
  sphereDistance: number,
  cameraRadius: number,
  baseRadius: number,
): number {
  return Math.max(sphereDistance, cameraRadius - baseRadius);
}

/** True if the lod-5 parent or a lod-6 child of `key` is in `drawn` (the same trees). */
function relativeDrawn(key: string, drawn: ReadonlySet<string>): boolean {
  if (drawn.size === 0) return false;
  const id = parseChunkKey(key);
  if (id.lod > 0 && drawn.has(`${id.face}/${id.lod - 1}/${id.x >> 1}/${id.y >> 1}`)) return true;
  for (let k = 0; k < 4; k++) {
    if (drawn.has(`${id.face}/${id.lod + 1}/${2 * id.x + (k & 1)}/${2 * id.y + (k >> 1)}`)) {
      return true;
    }
  }
  return false;
}
