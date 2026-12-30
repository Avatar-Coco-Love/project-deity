/**
 * The huts, stores and fires of the settlements (M5-05), where the sim's layout has them. Three draw
 * calls: the buildings (one table of vertices, a row per model, as for the people), the glow of the
 * fires at night and the smoke over them. Render only. See docs/ARCHITECTURE.md, "Buildings".
 */

import * as THREE from 'three';
import { SETTLEMENT_MODELS } from '../shared/models/settlement';
import { localPlane } from '../shared/localPlane';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import type { EntityId } from '../shared/types';
import { LAYOUT_PARAMS, type VillageLayout } from '../sim/settlements';
import { type SeasonWeights, type SurfaceSample, createSurfaceSample } from '../world/chunkSurface';
import { ATMOSPHERE_GLSL, glslFloat as f } from './atmosphere';
import { CLOUD_SHADOW_GLSL } from './cloudField';
import { FOG_GLSL } from './fog';
import { type InstanceAttributeSpec, InstancePool } from './instancing';
import { decodeModel } from './models';
import { type PlanetUniforms, cloudFieldUniforms } from './planetMaterials';
import { QUALITY_DEFINE } from './quality';
import { SHADOW_DEFINE, SHADOW_GLSL, SHADOW_PLACE_GLSL } from './shadowFormulas';
import { type ShapeTable, coarseTable } from './shadowShapes';
import { type ShadowCaster, drawnCaster, shadowUniforms } from './shadows';
import { type InTheWay, type StructureSight, structureShare } from './sight';
import { animalGeometry } from './wildlife/materials';

/** Rows of the table. */
const MODELS = ['home', 'storage', 'campfire'] as const;
const [HUT, STORE, FIRE] = [0, 1, 2];
/** The most triangles of all buildings, out of the plants' share. */
export const BUILDING_TRIANGLES = 5000;
/** Height of a hut as drawn (metres), and on screen (CSS px) where it is gone and fully there. */
const HUT_M = 4.2 * LAYOUT_PARAMS.scale;
const GONE_PX = 4;
const THERE_PX = 6.5;
/** Radius of the glow of a fire in the air (metres, or CSS px if that is larger) and on the ground. */
const GLOW_M = 3.2;
const GLOW_PX = 7;
const POOL_M = 14;
/**
 * How far before its place each is drawn: metres, and the least share of the distance. The halo has to
 * clear the ground before the fire in a low view downhill, but not the huts; the light on the ground
 * only uneven ground and people, and it must stay beyond the near plane where it is seen at 8 m.
 */
const HALO_LIFT = { m: 8, least: 0.5 };
const POOL_LIFT = { m: 4, least: 0.85 };
/** Strength from afar and close up, where both cover the flame and the stones; between (metres). */
const HALO_LIGHT = { far: 0.8, near: 0.45 };
const POOL_LIGHT = { far: 1, near: 0.22 };
const GLOW_NEAR_M = 20;
const GLOW_FAR_M = 110;
/** The smoke of a fire (M5-39): it is seen over the trees from the effigy. Metres. */
const SMOKE = { fromM: 2, heightM: 60, leanM: 22, widthM: [2, 12] } as const;
/** The ground under a fire is looked at so far from its middle (metres). */
const FIRE_FOOT_M = 1.5;
/** Of the glows and the smoke of all fires, kept apart. */
const GLOW_TRIANGLES = 120;
/** The ribbon of the smoke is so many pieces long. */
const SMOKE_STEPS = 6;
/** All waves of the smoke are multiples of 0.01 per metre and rise by 2.2 m/s: 2 pi / 0.022. */
const SMOKE_PERIOD_S = (2 * Math.PI) / 0.022;
/** How far firelight reaches onto walls (metres). */
const FIRELIGHT_M = 13;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Height (CSS px) of a hut so many metres away. */
export const hutPx = (distanceM: number, focal: number): number =>
  (HUT_M * focal) / Math.max(1, distanceM);

/**
 * How strong the tent sign of a settlement is (M5-03) while its huts are drawn: it gives way where
 * they are easily seen. Not from farther away: the trees around a clearing hide them there.
 */
export const campSignShare = (distanceM: number, focal: number): number =>
  1 - smooth(14, 22, hutPx(distanceM, focal));

export interface BuildingFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Pixels per metre at 1 m. */
  readonly focal: number;
  /** Canvas size, CSS px. */
  readonly width: number;
  readonly height: number;
  /** Render clock (s), for the flicker. */
  readonly nowS: number;
  /** Triangles left in the frame; at most {@link BUILDING_TRIANGLES} are used. */
  readonly budget: number;
  readonly show: boolean;
  /** What stands in the way of the camera is seen through (M5-65). Default: nothing. */
  readonly sight?: StructureSight;
}

export interface BuildingStats {
  readonly buildings: number;
  readonly fires: number;
  readonly triangles: number;
}

/** A building as drawn, for scripts. */
export interface ShownBuilding {
  readonly model: (typeof MODELS)[number];
  readonly at: Vec3;
  /** Height of its floor and of the lowest ground under it, over the radius (metres). */
  readonly floorM: number;
  readonly lowestM: number;
  readonly struck: boolean;
}

export interface BuildingLayer {
  readonly object: THREE.Group;
  /** What of it throws shadows (M3-32). */
  readonly casters: readonly ShadowCaster[];
  readonly stats: BuildingStats;
  /** What the others have to leave: what is near enough to be drawn, in view or not. */
  readonly reservedTriangles: number;
  /** The same array changes nothing. */
  setVillages(layouts: readonly VillageLayout[]): void;
  /** Whether there is wood for the fire of a settlement. */
  setBurning(burns: (settlement: VillageLayout['settlement']) => boolean): void;
  /** The houses whose hut lightning has struck (M5-37). */
  setStruck(houses: ReadonlySet<EntityId>): void;
  update(frame: BuildingFrame): void;
  shown(): ShownBuilding[];
  dispose(): void;
}

export interface BuildingLayerOptions {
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
  /** Height of the full terrain over the radius (world units), until the drawn one is known. */
  readonly surfaceHeight: (x: number, y: number, z: number) => number;
}

export interface BuildingMeshes {
  readonly vertexCount: number;
  readonly rows: number;
  /** Two texels per vertex, in two lines per row: position and part; colour and glow. */
  readonly texels: Float32Array;
}

/** The table of the three models. What is on the ground reaches down to it (`w` of the first). */
export function buildingMeshes(): BuildingMeshes {
  const models = MODELS.map((name) => SETTLEMENT_MODELS[name]);
  const vertexCount = 3 * Math.max(...models.map((m) => m.triangles));
  const texels = new Float32Array(2 * models.length * vertexCount * 4);
  models.forEach((model, row) => {
    const { position, tint } = decodeModel(model);
    for (let v = 0; 3 * v < position.length; v++) {
      const at = 4 * (2 * row * vertexCount + v);
      texels.set(position.subarray(3 * v, 3 * v + 3), at);
      texels[at + 3] = (position[3 * v + 1] as number) < 0.06 ? 1 : 0;
      texels.set(tint.subarray(4 * v, 4 * v + 4), at + 4 * vertexCount);
    }
  });
  return { vertexCount, rows: models.length, texels };
}

/** The buildings in the shadow map (M3-32), 24 triangles: as wide and high as they are; a flame throws none. */
export function buildingShape(meshes: BuildingMeshes): ShapeTable {
  return coarseTable(meshes, (_at, tint) =>
    (tint[3] as number) > 0.5 ? null : { hull: '', corners: 14 },
  );
}

/** How much of the night it is where the sun stands `cosSun` over the ground. */
const NIGHT_GLSL = /* glsl */ `
float nightAt(float cosSun) {
  return 1.0 - smoothstep(-0.08, 0.16, cosSun);
}
`;

const VERTEX = /* glsl */ `
uniform highp sampler2D uMesh;
uniform float uPlanetRadius;
uniform float uFlicker;
attribute float vertexId;
// Camera-relative place of the floor (m) and size; ahead and opacity; row, depth of the foot (m),
// metres to the fire, brightness.
attribute vec4 iPos;
attribute vec4 iFacing;
attribute vec4 iBuild;
// 1 = blackened by lightning (M5-37).
attribute float iSoot;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec4 vTint;
varying mediump float vFade;
varying mediump vec3 vToFire;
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
  int row = int(iBuild.x + 0.5);
  int column = int(vertexId + 0.5);
  vec4 a = texelFetch(uMesh, ivec2(column, 2 * row), 0);
  vec4 tint = texelFetch(uMesh, ivec2(column, 2 * row + 1), 0);
  vec3 p = a.xyz * iPos.w;
  // The floor is level: posts and walls reach down to the ground, wherever that is.
  p.y -= a.w * iBuild.y;
  // Flames: none without wood (no way to the fire), else they flicker.
  if (tint.a > 0.5) p.y *= iBuild.z < 0.0 ? 0.0 : 1.0 + uFlicker;
#ifdef ${SHADOW_DEFINE}
  // Fire throws none.
  if (tint.a > 0.5) p = vec3(0.0);
#endif
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec3 center = cameraPosition + iPos.xyz * toWorld;
  vec3 up = normalize(center);
  vec3 off = iFacing.xyz * p.x + up * p.y + cross(iFacing.xyz, up) * p.z;
  vOffset = off;
  vUp = up;
  // Charred from the top, where the bolt came down, in streaks.
  float streak = 0.5 + 0.5 * sin(11.0 * a.x + 7.0 * a.z);
  float soot = iSoot * (1.0 - tint.a) * smoothstep(-0.4 + 0.9 * streak, 2.2 + 0.4 * streak, a.y);
  vTint = vec4(mix(tint.rgb * iBuild.w, vec3(0.014, 0.012, 0.012), 0.35 * iSoot + 0.62 * soot), tint.a);
  vToFire = iBuild.z > 0.0 ? iFacing.xyz * iBuild.z + up - off : vec3(0.0);
  // Under the fog of war (M4-01) there is nothing to be seen.
  vFade = iFacing.w * fogLife(fogValue(up));
  vWorld = center + off * toWorld;
#ifdef ${QUALITY_DEFINE}
  vCloudShade = cloudShade(center);
#endif
#ifdef ${SHADOW_DEFINE}
  vWorld = behindItself(vWorld, 0.4);
  castShadow(vWorld, vFade);
#else
  // Camera-relative: no float jitter however close.
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * (iPos.xyz + off) * toWorld, 1.0);
#endif
}
`;

const FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
uniform float uFlicker;
varying highp vec3 vOffset;
varying mediump vec3 vUp;
varying mediump vec4 vTint;
varying mediump float vFade;
varying mediump vec3 vToFire;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
${NIGHT_GLSL}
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
  mediump vec3 light = sun * max(dot(n, uSunDir), 0.0) +
    ambientColor(cosSun) * (0.75 + 0.25 * dot(n, up));
  // Firelight on what looks at the fire.
  mediump float far = length(vToFire);
  if (far > 0.0) {
    mediump float reach = max(0.0, 1.0 - far / ${f(2 * FIRELIGHT_M)});
    light += vec3(1.0, 0.45, 0.13) * nightAt(cosSun) * (0.75 + uFlicker) * reach * reach *
      (0.15 + 0.85 * max(dot(n, vToFire / far), 0.0));
  }
  mediump vec3 col = mix(vTint.rgb * light, vTint.rgb * 1.6, vTint.a);
  col = applyHaze(col, vWorld, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius,
    skyColor(cosSun), hazeAmount(dot(up, V)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Where a corner of a glow goes: `c`, its place in clip space, `px` further on the screen, with the
 * depth of the same place at `lift` of its distance (`lifted` in clip space). `w` stays the view
 * depth: the light on the ground reaches behind the camera, and the graphics card cuts it there.
 */
export const GLOW_PLACE_GLSL = /* glsl */ `
vec4 glowPlace(vec4 c, vec4 lifted, float lift, vec2 px) {
  return vec4(c.xy + px / uHalfViewport * c.w, lifted.z / lift, c.w);
}
`;

const GLOW_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec3 uSunDir;
uniform vec2 uHalfViewport;
// Camera-relative place (m) and radius (px); opacity, depth as a fraction of the distance; axes (m)
// of the light on the ground, both zero for the glow in the air.
attribute vec4 iPos;
attribute vec2 iGlow;
attribute vec3 iEast;
attribute vec3 iNorth;
varying mediump vec2 vAt;
varying mediump float vStrength;
${FOG_GLSL}
${NIGHT_GLSL}
${GLOW_PLACE_GLSL}
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  mat3 V = mat3(viewMatrix);
  vec3 at = iPos.xyz + iEast * position.x + iNorth * position.y;
  vec4 c = projectionMatrix * vec4(V * at * toWorld, 1.0);
  vec3 up = normalize(cameraPosition + iPos.xyz * toWorld);
  vStrength = iGlow.x * nightAt(dot(up, uSunDir)) * fogLife(fogValue(up));
  if (vStrength <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vAt = position.xy;
  vec4 lifted = projectionMatrix * vec4(V * at * toWorld * iGlow.y, 1.0);
  gl_Position = glowPlace(c, lifted, iGlow.y, position.xy * iPos.w);
}
`;

const GLOW_FRAGMENT = /* glsl */ `
uniform float uFlicker;
varying mediump vec2 vAt;
varying mediump float vStrength;
void main() {
  mediump float d = max(0.0, 1.0 - length(vAt));
  mediump float a = d * d * d * (0.25 + 0.45 * d) * vStrength * (0.9 + 0.6 * uFlicker);
  // Not at a small value: 0.004 is 13 of 255 once encoded, and blending adds the encoded colour.
  if (a <= 0.0) discard;
  gl_FragColor = vec4(vec3(1.0, 0.44, 0.13) * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SMOKE_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec3 uSunDir;
// Camera-relative place of the fire (m); opacity.
attribute vec4 iPos;
varying mediump vec2 vAt;
varying mediump vec2 vShade;
varying float vRise;
${FOG_GLSL}
${NIGHT_GLSL}
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec3 up = normalize(cameraPosition + iPos.xyz * toWorld);
  // Always the same light wind, along the ground.
  vec3 wind = normalize(cross(up, vec3(0.36, 0.48, 0.8)));
  float h = position.y;
  vec3 at = iPos.xyz + up * (${f(SMOKE.fromM)} + ${f(SMOKE.heightM)} * h) + wind * (${f(SMOKE.leanM)} * h * h);
  vec3 side = cross(up, normalize(at));
  // Straight from above there is no side to show.
  float flat_ = length(side);
  at += side / max(flat_, 1e-3) * position.x * mix(${f(SMOKE.widthM[0])}, ${f(SMOKE.widthM[1])}, h);
  vAt = position.xy;
  vRise = ${f(SMOKE.heightM)} * h;
  vShade = vec2(iPos.w * fogLife(fogValue(up)) * smoothstep(0.1, 0.4, flat_), nightAt(dot(up, uSunDir)));
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * at * toWorld, 1.0);
}
`;

const SMOKE_FRAGMENT = /* glsl */ `
uniform float uTime;
varying mediump vec2 vAt;
varying mediump vec2 vShade;
varying float vRise;
void main() {
  // Puffs that rise by 2.2 m/s and sway more the higher they are.
  float t = vRise - 2.2 * uTime;
  mediump float sway = vAt.y * (0.28 * sin(0.23 * t) + 0.14 * sin(0.61 * t + 1.7));
  mediump float puff = 0.72 + 0.2 * sin(0.9 * t) + 0.08 * sin(2.3 * t + 0.6);
  mediump float d = 1.0 - abs(vAt.x - sway) / (0.7 * puff);
  mediump float a = smoothstep(0.0, 1.0, d) * smoothstep(0.0, 0.06, vAt.y);
  a *= 0.85 * (1.0 - vAt.y * vAt.y) * vShade.x;
  if (a <= 0.004) discard;
  gl_FragColor = vec4(mix(vec3(0.6, 0.61, 0.64), vec3(0.025, 0.03, 0.045), vShade.y), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

interface Standing extends InTheWay {
  readonly row: number;
  readonly village: VillageLayout;
  readonly at: Vec3;
  /** Unit tangent it looks along. */
  readonly ahead: Vec3;
  readonly fireM: number;
  readonly shade: number;
  /** Who lives there. */
  readonly houses: readonly EntityId[];
  /** Points under its foot and before its door, looked at in turn. */
  readonly under: readonly Vec3[];
  /** Over the radius (metres); NaN: not known yet. */
  floor: number;
  lowest: number;
  /** Rise per metre ahead and to the right. */
  slope: [number, number];
  distance: number;
}

const direction = (a: Vec3, b: Vec3): { to: Vec3; metres: number } => {
  const [x, y, z] = [b.x - a.x, b.y - a.y, b.z - a.z];
  const lift = x * a.x + y * a.y + z * a.z;
  const t = [x - lift * a.x, y - lift * a.y, z - lift * a.z] as const;
  const l = Math.hypot(...t);
  return { to: { x: t[0] / l, y: t[1] / l, z: t[2] / l }, metres: l * PLANET_RADIUS_M };
};

function standingIn(village: VillageLayout): Standing[] {
  const { fire, store, huts } = village;
  /** The door, the middle, and eight points round it, the first one ahead and on by the left. */
  const foot = (at: Vec3, r: number, ahead: Vec3, door?: Vec3): Vec3[] => {
    const plane = localPlane(at);
    const flat: [number, number] = [0, 0];
    plane.locate(
      { x: at.x + ahead.x / 1e4, y: at.y + ahead.y / 1e4, z: at.z + ahead.z / 1e4 },
      flat,
    );
    const from = Math.atan2(flat[1], flat[0]);
    const rim = Array.from({ length: 8 }, (_, i) => {
      const a = from + (Math.PI / 4) * i;
      return plane.at(r * Math.cos(a), r * Math.sin(a));
    });
    return [...(door ? [door] : []), at, ...rim];
  };
  const fresh = () => ({
    floor: Number.NaN,
    lowest: Number.NaN,
    slope: [0, 0] as [number, number],
    distance: 0,
    hidden: 0,
    houses: [] as readonly EntityId[],
  });
  const facing = (at: Vec3) => {
    const { to, metres } = direction(at, fire);
    return { ahead: to, fireM: metres };
  };
  const { scale, hutM, storeM } = LAYOUT_PARAMS;
  const toStore = direction(fire, store?.at ?? localPlane(fire).at(10, 0)).to;
  return [
    {
      ...{ row: FIRE as number, village, at: fire, fireM: 0, shade: 1, ...fresh() },
      ahead: toStore,
      under: foot(fire, FIRE_FOOT_M, toStore),
    },
    ...(store
      ? [
          {
            ...{ row: STORE as number, village, at: store.at, shade: 1, ...fresh() },
            ...facing(store.at),
            under: foot(store.at, storeM * scale * 0.6, facing(store.at).ahead),
          },
        ]
      : []),
    ...huts.map((h, i) => ({
      ...{ row: HUT as number, village, at: h.at, shade: 0.88 + 0.06 * (i % 4), ...fresh() },
      houses: h.houses,
      ...facing(h.at),
      under: foot(h.at, hutM * scale * 0.8, facing(h.at).ahead, h.door),
    })),
  ];
}

const BUILDING_ATTRIBUTES: readonly InstanceAttributeSpec[] = [
  { name: 'iPos', itemSize: 4, type: 'float32' },
  { name: 'iFacing', itemSize: 4, type: 'float32' },
  { name: 'iBuild', itemSize: 4, type: 'float32' },
  { name: 'iSoot', itemSize: 1, type: 'float32' },
];
const BLOB_ROWS: readonly number[] = [HUT, STORE, FIRE];

const NO_STATS: BuildingStats = { buildings: 0, fires: 0, triangles: 0 };

export function createBuildingLayer(options: BuildingLayerOptions): BuildingLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight } = options;
  const toM = PLANET_RADIUS_M / radius;
  const shared = uniforms.values;
  const flicker = { value: 0 };
  const halfViewport = { value: new THREE.Vector2(1, 1) };
  const meshes = buildingMeshes();
  const texture = new THREE.DataTexture(
    meshes.texels,
    meshes.vertexCount,
    2 * meshes.rows,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.needsUpdate = true;
  const fog = { uFogMap: shared.uFogMap, uFogOn: shared.uFogOn, uFogMix: shared.uFogMix };
  const pool = new InstancePool({
    name: 'buildings',
    geometry: animalGeometry(meshes.vertexCount),
    material: uniforms.quality.add(
      new THREE.ShaderMaterial({
        name: 'buildings',
        uniforms: {
          uMesh: { value: texture },
          uSunDir: shared.uSunDir,
          uFlash: shared.uFlash,
          uGround: shared.uGround,
          uPlanetRadius: shared.uPlanetRadius,
          uFlicker: flicker,
          ...fog,
          ...cloudFieldUniforms(uniforms),
          ...shadowUniforms(uniforms),
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        side: THREE.DoubleSide,
      }),
    ),
    attributes: BUILDING_ATTRIBUTES,
    capacity: 16,
  });
  const caster = drawnCaster(
    {
      ...{ name: 'buildings-shadow', from: [pool] },
      shape: () => {
        const table = buildingShape(meshes);
        return { geometry: animalGeometry(table.vertexCount), table };
      },
      material: pool.mesh.material as THREE.ShaderMaterial,
      attributes: BUILDING_ATTRIBUTES,
      isShown: () => object.visible && pool.mesh.visible,
      blobM: (p, i) =>
        LAYOUT_PARAMS.scale *
        ([0.5 * LAYOUT_PARAMS.hutM, 0.5 * LAYOUT_PARAMS.storeM, 0.8][
          BLOB_ROWS.indexOf(p.array('iBuild')[4 * i] as number)
        ] ?? 0),
      whole: { name: 'iFacing', itemSize: 4, at: 3 },
    },
    radius,
  );
  const quad = new THREE.BufferGeometry();
  quad.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const glows = new InstancePool({
    name: 'fire-glow',
    geometry: quad,
    material: new THREE.ShaderMaterial({
      name: 'fire-glow',
      uniforms: {
        uPlanetRadius: shared.uPlanetRadius,
        uSunDir: shared.uSunDir,
        uHalfViewport: halfViewport,
        uFlicker: flicker,
        ...fog,
      },
      vertexShader: GLOW_VERTEX,
      fragmentShader: GLOW_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    attributes: [
      { name: 'iPos', itemSize: 4, type: 'float32' },
      { name: 'iGlow', itemSize: 2, type: 'float32' },
      { name: 'iEast', itemSize: 3, type: 'float32' },
      { name: 'iNorth', itemSize: 3, type: 'float32' },
    ],
    capacity: 4,
  });
  const ribbon = new THREE.BufferGeometry();
  const steps = SMOKE_STEPS;
  ribbon.setAttribute(
    'position',
    new THREE.BufferAttribute(
      Float32Array.from({ length: 6 * (steps + 1) }, (_, i) =>
        i % 3 === 0 ? (i % 6 === 0 ? -1 : 1) : i % 3 === 1 ? Math.floor(i / 6) / steps : 0,
      ),
      3,
    ),
  );
  ribbon.setIndex(
    Array.from({ length: steps }, (_, i) =>
      [0, 1, 3, 0, 3, 2].map((corner) => 2 * i + corner),
    ).flat(),
  );
  const time = { value: 0 };
  const smoke = new InstancePool({
    name: 'smoke',
    geometry: ribbon,
    material: new THREE.ShaderMaterial({
      name: 'smoke',
      uniforms: {
        uPlanetRadius: shared.uPlanetRadius,
        uSunDir: shared.uSunDir,
        uTime: time,
        ...fog,
      },
      vertexShader: SMOKE_VERTEX,
      fragmentShader: SMOKE_FRAGMENT,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    attributes: [{ name: 'iPos', itemSize: 4, type: 'float32' }],
    capacity: 4,
  });
  const object = new THREE.Group();
  object.name = 'buildings';
  object.add(pool.mesh, glows.mesh, smoke.mesh);
  pool.mesh.visible = glows.mesh.visible = smoke.mesh.visible = false;

  let layouts: readonly VillageLayout[] = [];
  const known = new Map<VillageLayout, Standing[]>();
  let all: Standing[] = [];
  let burns: Parameters<BuildingLayer['setBurning']>[0] = () => true;
  let struck: ReadonlySet<EntityId> = new Set();
  let turn = 0;
  let reserved = 0;
  let stats = NO_STATS;
  const sample = createSurfaceSample();

  /** Looks at the drawn ground under one: the floor is level, no lower than before the door. */
  const settle = (b: Standing): void => {
    let sum = 0;
    const heights: number[] = [];
    let lowest = Infinity;
    let first = 0;
    b.under.forEach(({ x, y, z }, i) => {
      const { uSeasonW, uRiverRise } = shared;
      const h =
        (surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, sample)
          ? sample.r - radius
          : surfaceHeight(x, y, z)) * toM;
      if (i === 0) first = h;
      sum += h;
      heights.push(h);
      lowest = Math.min(lowest, h);
    });
    const mean = sum / b.under.length;
    b.floor = b.row === HUT ? Math.max(first, mean) : mean;
    b.lowest = lowest;
    if (b.row !== FIRE) return;
    const [ahead, right] = [0, 1].map((k) => {
      // `under`: the middle, then round it from ahead by the left.
      const opposite = [1, 5, 7, 3].slice(2 * k, 2 * k + 2) as [number, number];
      return (
        ((heights[opposite[0]] as number) - (heights[opposite[1]] as number)) / (2 * FIRE_FOOT_M)
      );
    }) as [number, number];
    b.slope = [ahead, right];
  };

  /** How much of a hut or store is seen that may stand in the way. */
  const inSight = (sight: StructureSight, [x, y, z]: readonly number[], b: Standing): number => {
    const wide = LAYOUT_PARAMS.scale * (b.row === HUT ? LAYOUT_PARAMS.hutM : LAYOUT_PARAMS.storeM);
    const tall = HUT_M / 2;
    const { at: up } = b;
    const middle = {
      x: (x as number) + tall * up.x,
      y: (y as number) + tall * up.y,
      z: (z as number) + tall * up.z,
    };
    return structureShare(b, sight, middle, up, wide, tall);
  };

  return {
    object,
    casters: [caster],
    get stats() {
      return stats;
    },
    get reservedTriangles() {
      return reserved;
    },
    setVillages(next) {
      if (next === layouts) return;
      layouts = next;
      for (const l of known.keys()) if (!next.includes(l)) known.delete(l);
      for (const l of next) if (!known.has(l)) known.set(l, standingIn(l));
      all = next.flatMap((l) => known.get(l) ?? []);
    },
    setBurning(next) {
      burns = next;
    },
    setStruck(next) {
      struck = next;
    },
    update({ camera, focal, width, height, nowS, budget, show, sight }) {
      reserved = 0;
      pool.begin();
      glows.begin();
      smoke.begin();
      const cam = camera.position;
      const near: Standing[] = [];
      if (show) {
        for (const b of all) {
          const r = radius + (b.floor > -1e5 ? b.floor : 0) / toM;
          b.distance = toM * Math.hypot(b.at.x * r - cam.x, b.at.y * r - cam.y, b.at.z * r - cam.z);
          if (hutPx(b.distance, focal) > GONE_PX) near.push(b);
        }
      }
      near.sort((a, b) => a.distance - b.distance);
      const most = Math.floor(
        Math.min(BUILDING_TRIANGLES, budget - GLOW_TRIANGLES) / pool.trianglesPerInstance,
      );
      near.length = Math.max(0, Math.min(near.length, most));
      reserved = near.length * pool.trianglesPerInstance;
      turn++;
      flicker.value = 0.1 * Math.sin(nowS * 9) + 0.07 * Math.sin(nowS * 23);
      // A whole number of its waves, so that nothing jumps when it begins anew.
      time.value = nowS % SMOKE_PERIOD_S;
      halfViewport.value.set(width / 2, height / 2);
      near.forEach((b) => {
        // One of them a frame: the ground changes with the detail drawn and under the god's hand.
        if (Number.isNaN(b.floor) || b === all[turn % all.length]) settle(b);
        const r = radius + b.floor / toM;
        const at = [
          (b.at.x * r - cam.x) * toM,
          (b.at.y * r - cam.y) * toM,
          (b.at.z * r - cam.z) * toM,
        ] as const;
        const lit = burns(b.village.settlement);
        const fade =
          smooth(GONE_PX, THERE_PX, hutPx(b.distance, focal)) *
          (sight && b.row !== FIRE ? inSight(sight, at, b) : 1);
        const { x, y, z } = b.ahead;
        const i = pool.reserve(1);
        pool.array('iPos').set([...at, LAYOUT_PARAMS.scale], 4 * i);
        pool.array('iFacing').set([x, y, z, fade], 4 * i);
        const deep = b.floor - b.lowest + 0.5;
        pool.array('iBuild').set([b.row, deep, lit ? b.fireM : -1, b.shade], 4 * i);
        pool.array('iSoot').set([b.houses.some((h) => struck.has(h)) ? 1 : 0], i);
        if (b.row !== FIRE || !lit) return;
        smoke.array('iPos').set([...at, fade], 4 * smoke.reserve(1));
        const up = [b.at.x, b.at.y, b.at.z];
        const px = Math.max(GLOW_PX, (GLOW_M * focal) / b.distance);
        const away = smooth(GLOW_NEAR_M, GLOW_FAR_M, b.distance);
        const glow = (
          axes: readonly [number[], number[]],
          light: { readonly far: number; readonly near: number },
          lift: { readonly m: number; readonly least: number },
          size: number,
        ): void => {
          const g = glows.reserve(1);
          glows.array('iPos').set([...up.map((v, j) => 0.8 * v + (at[j] as number)), size], 4 * g);
          const strength = light.near + (light.far - light.near) * away;
          const depth = Math.max(lift.least, 1 - lift.m / b.distance);
          glows.array('iGlow').set([strength * fade, depth], 2 * g);
          glows.array('iEast').set(axes[0], 3 * g);
          glows.array('iNorth').set(axes[1], 3 * g);
        };
        // The light on the ground lies along its slope.
        const side = [y * b.at.z - z * b.at.y, z * b.at.x - x * b.at.z, x * b.at.y - y * b.at.x];
        const along = (axis: number[], rise: number): number[] =>
          axis.map((v, j) => POOL_M * (v + rise * (up[j] as number)));
        glow([along([x, y, z], b.slope[0]), along(side, b.slope[1])], POOL_LIGHT, POOL_LIFT, 0);
        const none = [0, 0, 0];
        glow([none, none], HALO_LIGHT, HALO_LIFT, px);
      });
      pool.end();
      glows.end();
      smoke.end();
      reserved += glows.triangles + smoke.triangles;
      stats = {
        buildings: pool.count,
        fires: glows.count / 2,
        triangles: pool.triangles + glows.triangles + smoke.triangles,
      };
    },
    shown: () =>
      all
        .filter((b) => !Number.isNaN(b.floor))
        .map((b) => ({
          model: MODELS[b.row] as (typeof MODELS)[number],
          at: b.at,
          floorM: b.floor,
          lowestM: b.lowest,
          struck: b.houses.some((h) => struck.has(h)),
        })),
    dispose() {
      texture.dispose();
      for (const p of [pool, glows, smoke]) {
        p.dispose();
        (p.mesh.material as THREE.Material).dispose();
      }
    },
  };
}
