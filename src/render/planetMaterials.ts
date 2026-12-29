/**
 * Planet materials (M1-09): the terrain shader (sun + ambient lighting with a day/night
 * terminator, the analytic ocean over the sea floor, atmospheric haze) and the sky pass (space,
 * atmosphere rim glow, and the sea where no terrain was drawn). They share one uniform set, so
 * {@link PlanetUniforms.setSunDirection} relights both. See docs/ARCHITECTURE.md, "Water and
 * atmosphere".
 */

import * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import {
  ATMOSPHERE_GLOW,
  ATMOSPHERE_HEIGHT,
  SUN_DISC_BRIGHTNESS,
  SUN_DISC_COS_INNER,
  SUN_DISC_COS_OUTER,
  ATMOSPHERE_GLSL,
  OVERLAY_AMBIENT,
  OVERLAY_DIFFUSE,
  OVERLAY_HAZE,
  SPACE_COLOR,
  glslFloat as f,
  glslVec3 as v3,
} from './atmosphere';
import { LAKE_ICE_ALBEDO, SEA_ICE_ALBEDO, SEASONS_GLSL } from './seasons';
import { FACET_STRENGTH, RELIEF_GLSL, ROCK_SLOPE_STRENGTH } from './relief';
import { PLANET_RADIUS_M } from '../shared/scale';
import { WATER_EDGE_M, WATER_FLOW_GLSL, WATER_GLSL } from './water';
import { FOAM_ALBEDO, MURK_STRENGTH, SHORE_GLSL, waveTime } from './shore';
import { seasonBlendWeights, seasonTrendWeights } from '../shared/solar';
import { TEMPERATURE_SCALE } from '../world/faceMesh';
import {
  RIBBON_EDGE_END,
  RIBBON_EDGE_START,
  RIBBON_SEA_M,
  RIVER_EDGE_M,
  RIVER_WATER_LINEAR,
} from '../world/planetTerrain';
import { CANOPY_SHADE, CANOPY_TINT } from './canopy';
import { BRUSH_GLSL, type BrushUniforms, createBrushUniforms } from './brushRing';
import { CLOUD_SHADOW_GLSL } from './cloudField';
import { FOG_GLSL, FOG_SURFACE_GLSL } from './fog';
import { OCCLUSION_GLSL, OCCLUSION_SKY, OCCLUSION_SUN } from './groundOcclusion';
import { QUALITY_DEFINE, type QualitySwitch, createQualitySwitch } from './quality';
import { RIPPLE_FRESH, RIPPLE_GLSL } from './ripples';
import { SHADOW_GLSL } from './shadowFormulas';
import { SHINE_GLSL, WET_SAND_DARKER } from './shine';

/** Uniform values shared by the terrain and sky materials. */
export interface PlanetUniforms {
  readonly values: {
    /** The land-shaping brush (M4-08), set by `createBrushRing`. */
    readonly uBrush: BrushUniforms['uBrush'];
    readonly uBrushColor: BrushUniforms['uBrushColor'];
    readonly uSunDir: THREE.IUniform<THREE.Vector3>;
    /** Light of a flash of lightning (M5-37), linear RGB. */
    readonly uFlash: THREE.IUniform<THREE.Color>;
    readonly uPlanetRadius: THREE.IUniform<number>;
    /** 1 while a data overlay is shown: flat sea, headlight lighting, no water, light haze. */
    readonly uOverlay: THREE.IUniform<number>;
    /**
     * Half-axes (world space) of the sky quad: the camera's right and up vectors scaled to the
     * atmosphere's silhouette; set by {@link updateSkyCamera}.
     */
    readonly uSkyRight: THREE.IUniform<THREE.Vector3>;
    readonly uSkyUp: THREE.IUniform<THREE.Vector3>;
    /**
     * Centre of the sky quad (M3-06): the planet centre (silhouette quad), or a point ahead of a
     * tilted camera with the half-axes spanning the whole view (full-screen quad).
     */
    readonly uSkyCenter: THREE.IUniform<THREE.Vector3>;
    /**
     * Ground weight (M3-06, `aerialWeight` of the camera range): 0 = the orbit sky and haze, 1 =
     * the sky and aerial perspective seen from the ground. Set by {@link PlanetUniforms.setGround}.
     */
    readonly uGround: THREE.IUniform<number>;
    /**
     * Season blend (M2-08): weights of the vertex's 4 season-centre temperatures for "now"
     * (`seasonBlendWeights`) and for the quarter-year trend (`seasonTrendWeights`), set by
     * {@link PlanetUniforms.setYearFraction}.
     */
    readonly uSeasonW: THREE.IUniform<THREE.Vector4>;
    readonly uSeasonTrendW: THREE.IUniform<THREE.Vector4>;
    /**
     * Rise of river water (world units) above its mean level (M2-09 seam for M2-10 weather,
     * default 0): added to the drawn water level in proportion to the vertex's river share (rivers rise,
     * lakes and the sea do not). Set by {@link PlanetUniforms.setRiverRise}.
     */
    readonly uRiverRise: THREE.IUniform<number>;
    /**
     * Terrain opacity over the bare ocean globe (M3-01a start-up reveal): 0 = the terrain is
     * drawn as open sea, 1 = normal. Set by {@link PlanetUniforms.setReveal}.
     */
    readonly uReveal: THREE.IUniform<number>;
    /** Shore wave clock in seconds (M3-02, wrapped), set by {@link PlanetUniforms.setWaveTime}. */
    readonly uWaveTime: THREE.IUniform<number>;
    /**
     * Tree fade (near, far; world units from the camera) of the plant instances (M3-05): in chunks
     * whose trees are drawn the canopy tint fades out over it as the trees fade in.
     */
    readonly uPlantFade: THREE.IUniform<THREE.Vector2>;
    /** Fog of war (M4-01): the revealed parts, and 1 while there is a fog. Set by `createFogMap`. */
    readonly uFogMap: THREE.IUniform<THREE.CubeTexture | null>;
    readonly uFogOn: THREE.IUniform<number>;
    /** Lifting fog (M4-02): 0 = as before the last reveal, 1 = as after it. */
    readonly uFogMix: THREE.IUniform<number>;
    /**
     * The clouds as drawn (M2-10, `cloudField.ts`), set by the cloud layer: the last two weather
     * textures (null = no clouds), their blend, the shares the opening leaves, the detail's drift.
     */
    readonly uCloudA: THREE.IUniform<THREE.Texture | null>;
    readonly uCloudB: THREE.IUniform<THREE.Texture | null>;
    readonly uBlend: THREE.IUniform<number>;
    readonly uKeep: THREE.IUniform<THREE.Vector2>;
    readonly uDrift: THREE.IUniform<number>;
    /**
     * Close-up shadows (M3-32), set by `createShadowLayer`: the depths toward the sun (null = none
     * drawn yet), the middle of the map (world units), from there into it, and strength, the
     * distances between which they fade and a texel (metres).
     */
    readonly uShadowMap: THREE.IUniform<THREE.DepthTexture | null>;
    readonly uShadowAt: THREE.IUniform<THREE.Vector3>;
    readonly uShadowView: THREE.IUniform<THREE.Matrix4>;
    readonly uShadow: THREE.IUniform<THREE.Vector4>;
  };
  /** The quality setting (M3-31): every material with effects of its own is added to it. */
  readonly quality: QualitySwitch;
  /** Points the sun along the (normalized) direction. */
  setSunDirection(dir: Vec3): void;
  setOverlay(on: boolean): void;
  /** Sets the season (year fraction, 0 = vernal equinox): snow, sea ice and vegetation follow. */
  setYearFraction(yearFraction: number): void;
  /**
   * Raises (> 0) or lowers (< 0) drawn river water by `metres` (M2-10 floods / droughts hook;
   * global for now). The water stays within each channel's reach (half width + bank), so a large
   * rise floods the banks but not the valley.
   */
  setRiverRise(metres: number): void;
  /** Terrain opacity over the bare ocean globe (start-up reveal, M3-01a), clamped to [0, 1]. */
  setReveal(amount: number): void;
  /** Advances the shore foam animation (M3-02) to `seconds` of a render clock (wall time). */
  setWaveTime(seconds: number): void;
  /** Ground-sky and aerial-haze weight in [0, 1] (M3-06), clamped. */
  setGround(weight: number): void;
}

const W: [number, number, number, number] = [0, 0, 0, 0];

export function createPlanetUniforms(radius: number, sun: Vec3): PlanetUniforms {
  const values = {
    uSunDir: { value: new THREE.Vector3(sun.x, sun.y, sun.z).normalize() },
    uFlash: { value: new THREE.Color(0, 0, 0) },
    uPlanetRadius: { value: radius },
    uOverlay: { value: 0 },
    uSkyRight: { value: new THREE.Vector3(1, 0, 0) },
    uSkyUp: { value: new THREE.Vector3(0, 1, 0) },
    uSkyCenter: { value: new THREE.Vector3(0, 0, 0) },
    uGround: { value: 0 },
    uSeasonW: { value: new THREE.Vector4(1, 0, 0, 0) },
    uSeasonTrendW: { value: new THREE.Vector4(0, 0, 0, 0) },
    uRiverRise: { value: 0 },
    uReveal: { value: 1 },
    uWaveTime: { value: 0 },
    uPlantFade: { value: new THREE.Vector2(0, 0) },
    uFogMap: { value: null as THREE.CubeTexture | null },
    uFogOn: { value: 0 },
    uFogMix: { value: 1 },
    uCloudA: { value: null as THREE.Texture | null },
    uCloudB: { value: null as THREE.Texture | null },
    uBlend: { value: 1 },
    uKeep: { value: new THREE.Vector2(1, 1) },
    uDrift: { value: 0 },
    uShadowMap: { value: null as THREE.DepthTexture | null },
    uShadowAt: { value: new THREE.Vector3() },
    uShadowView: { value: new THREE.Matrix4() },
    uShadow: { value: new THREE.Vector4(0, 0, 1, 0) },
    ...createBrushUniforms(),
  };
  return {
    values,
    quality: createQualitySwitch(),
    setSunDirection(dir) {
      const v = values.uSunDir.value.set(dir.x, dir.y, dir.z);
      if (v.lengthSq() > 0) v.normalize();
    },
    setOverlay(on) {
      values.uOverlay.value = on ? 1 : 0;
    },
    setReveal(amount) {
      values.uReveal.value = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 1));
    },
    setGround(weight) {
      values.uGround.value = Math.min(1, Math.max(0, Number.isFinite(weight) ? weight : 0));
    },
    setWaveTime(seconds) {
      values.uWaveTime.value = waveTime(seconds);
    },
    setRiverRise(metres) {
      values.uRiverRise.value = Number.isFinite(metres) ? (radius * metres) / PLANET_RADIUS_M : 0;
    },
    setYearFraction(yearFraction) {
      // Temperatures are stored in hundredths of a degree: fold the scale into the weights.
      const k = 1 / TEMPERATURE_SCALE;
      seasonBlendWeights(yearFraction, W);
      values.uSeasonW.value.set(W[0] * k, W[1] * k, W[2] * k, W[3] * k);
      seasonTrendWeights(yearFraction, W);
      values.uSeasonTrendW.value.set(W[0] * k, W[1] * k, W[2] * k, W[3] * k);
    },
  };
}

/** The uniforms of `CLOUD_FIELD_GLSL`, shared by the cloud layer and all that takes its shadows. */
export function cloudFieldUniforms({
  values,
}: PlanetUniforms): Pick<
  PlanetUniforms['values'],
  'uCloudA' | 'uCloudB' | 'uBlend' | 'uKeep' | 'uDrift'
> {
  const { uCloudA, uCloudB, uBlend, uKeep, uDrift } = values;
  return { uCloudA, uCloudB, uBlend, uKeep, uDrift };
}

const TERRAIN_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform float uOverlay;
uniform vec4 uSeasonW;
uniform vec4 uSeasonTrendW;
uniform float uRiverRise;
// Lake / river water (M2-09): surface height above the radius (world units) and flow.
attribute vec2 water;
varying highp float vWaterLevel;
// Signed water depth at the vertex (M3-20, world units): R + level - |p|, > 0 under water.
varying highp float vWaterDepth;
varying mediump float vFlow;
// River ribbon (M3-10): weight (falls with the distance from the centreline) and opacity.
attribute vec2 ribbon;
varying mediump vec2 vRibbon;
// Skirt drop (M3-10 flag, M3-11 depth; set by chunkMeshToGeometry): 0 on the grid, how far a skirt
// vertex hangs below its edge vertex (world units) on the skirt.
attribute float skirt;
varying highp float vSkirt;
// Shore (M3-02): surf strength and murk.
attribute vec2 shore;
varying mediump vec2 vShore;
// Vegetation (M3-04): plant cover and tree cover; the tree cover tints forests (M3-05).
attribute vec2 vegetation;
varying mediump float vCanopy;
// Plant cover (M3-06 ground detail by biome).
varying mediump float vCover;
// Seasonal temperatures (Spring, Summer, Autumn, Winter) in hundredths of a degree C (M2-08).
attribute vec4 seasonT;
varying highp vec3 vWorldPos;
// Camera-relative position (M3-10 facets): small near the camera, so its screen derivatives keep
// their precision.
varying highp vec3 vRel;
varying mediump vec3 vNormal;
varying mediump vec3 vColor;
// Temperature now (C), its change over the quarter year around now, seasonal amplitude.
varying mediump vec3 vClimate;
// How far the fog moved the vertex outward (world units, negative = down) to sea level (M4-01).
varying highp float vFogLift;
${WATER_FLOW_GLSL}
${FOG_GLSL}
#ifdef ${QUALITY_DEFINE}
// Share of the direct sunlight the clouds take (M3-31).
varying mediump float vCloudShade;
${CLOUD_SHADOW_GLSL}
// Ambient occlusion (M3-32): how much of the sky the land around takes.
attribute float occlusion;
varying mediump float vOcclusion;
#endif
void main() {
  float tMax = max(max(seasonT.x, seasonT.y), max(seasonT.z, seasonT.w));
  float tMin = min(min(seasonT.x, seasonT.y), min(seasonT.z, seasonT.w));
  vClimate = vec3(dot(seasonT, uSeasonW), dot(seasonT, uSeasonTrendW),
    (tMax - tMin) * ${f(1 / TEMPERATURE_SCALE)});
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nrm = normal;
  // Overlays read the sea as a flat surface (as before M1-09): the sea floor is lifted to the
  // water level, with the sphere normal.
  float r = length(wp.xyz);
  if (uOverlay > 0.5 && r < uPlanetRadius) {
    wp.xyz *= uPlanetRadius / r;
    nrm = wp.xyz / uPlanetRadius;
  }
#ifdef ${QUALITY_DEFINE}
  vCloudShade = uOverlay > 0.5 ? 0.0 : cloudShade(wp.xyz);
  vOcclusion = occlusion;
#endif
  // Hidden relief (M4-01) is flattened to sea level (skirts still hang below it), so no silhouette
  // or parallax shows through; everything else keeps describing the true ground.
  vFogLift = 0.0;
  if (uFogOn > 0.5) {
    highp float at = length(wp.xyz);
    float sink = fogSink(fogValue(wp.xyz / at));
    if (sink > 0.0) {
      vFogLift = (uPlanetRadius - skirt - at) * sink;
      wp.xyz *= 1.0 + vFogLift / at;
    }
  }
  vWorldPos = wp.xyz;
  vRel = wp.xyz - cameraPosition;
  vWaterLevel = water.x + uRiverRise * riverShare(water.y);
  // Mirrored by world/faceMesh vertexWaterDepth; linear across the flat triangle, so its sign
  // never floods a triangle whose vertices are all dry (M3-20).
  vWaterDepth = uPlanetRadius + vWaterLevel - r;
  vFlow = water.y;
  vRibbon = ribbon;
  vSkirt = skirt;
  vShore = shore;
  vCanopy = vegetation.y;
  vCover = vegetation.x;
  vNormal = normalize(mat3(modelMatrix) * nrm);
#ifdef USE_COLOR
  vColor = color;
#else
  vColor = vec3(0.37, 0.56, 0.35);
#endif
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/** River water this little (metres) above the sea takes on the sea's shore look (M3-25). */
const MOUTH_LEVEL_M = 0.5;

/** GLSL mirror of `riverCover` (world/planetTerrain). */
const RIVER_GLSL = /* glsl */ `
mediump float riverCover(mediump float ribbon, highp float localDepthM, mediump float flow, highp float seaDepthM) {
  highp float depth = localDepthM > 0.0 ? localDepthM : seaDepthM;
  mediump float share = riverShare(flow);
  mediump float painted = ribbon * (1.0 + (share - 1.0) * smoothstep(0.0, ${f(RIBBON_SEA_M)}, depth));
  return max(painted, share * smoothstep(0.0, ${f(RIVER_EDGE_M)}, depth));
}
`;

const TERRAIN_FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
uniform float uOverlay;
uniform float uReveal;
uniform highp float uWaveTime;
uniform vec2 uPlantFade;
// 1 in chunks whose tree instances are drawn (the plant variant of the material, M3-05).
uniform float uPlantsHere;
varying mediump float vCanopy;
varying mediump float vCover;
varying mediump vec2 vShore;
varying highp vec3 vWorldPos;
varying highp vec3 vRel;
varying mediump vec3 vNormal;
varying mediump vec3 vColor;
varying mediump vec3 vClimate;
varying highp float vWaterLevel;
varying highp float vWaterDepth;
varying mediump float vFlow;
varying mediump vec2 vRibbon;
varying highp float vSkirt;
varying highp float vFogLift;
${ATMOSPHERE_GLSL}
${WATER_GLSL}
${WATER_FLOW_GLSL}
${SEASONS_GLSL}
${RELIEF_GLSL}
${SHORE_GLSL}
${RIVER_GLSL}
${FOG_GLSL}
${FOG_SURFACE_GLSL}
${BRUSH_GLSL}
#ifdef ${QUALITY_DEFINE}
varying mediump float vCloudShade;
varying mediump float vOcclusion;
${RIPPLE_GLSL}
${SHINE_GLSL}
${SHADOW_GLSL}
${OCCLUSION_GLSL}
#endif
void main() {
  // Skirts (M3-10) are shaded as the chunk edge above them (M3-11: lake depth; M3-21: everything):
  // the point the drop lifts the fragment to. With multisampling a pixel only partly covered by a
  // skirt is shaded at its centre, often outside the thin skirt triangle and above its top edge
  // (vSkirt < 0: extrapolated up the nearly edge-on wall, metres above the surface); shaded there,
  // shallow sea read as light dashes along every chunk border, half a cell each (the other half is
  // where the neighbour's surface wins the depth test). Grid fragments have vSkirt = 0 exactly.
  bool onSkirt = vSkirt != 0.0;
  highp vec3 worldPos = onSkirt ? vWorldPos * (1.0 + vSkirt / length(vWorldPos)) : vWorldPos;
  // Ground moved by the fog (M4-01) is shaded where it really is, the cloud where it is drawn.
  highp vec3 drawnPos = worldPos;
  if (vFogLift != 0.0) worldPos *= 1.0 - vFogLift / length(worldPos);
  highp vec3 toFrag = worldPos - cameraPosition;
  highp float tFrag = length(toFrag);
  highp vec3 rd = toFrag / tFrag;
  mediump vec3 up = normalize(worldPos);
  mediump vec3 n = normalize(vNormal);
  mediump vec3 V = -rd;
  highp float camDist = length(cameraPosition) / uPlanetRadius;
  // Sea-floor depth under the fragment (M3-02 shore water) and its change across the pixel,
  // taken in uniform control flow (derivatives are undefined inside per-pixel branches).
  highp float floorDepthM = (uPlanetRadius - length(worldPos)) * (PLANET_RADIUS_M / uPlanetRadius);
  highp float floorDepthFw = fwidth(floorDepthM);
  // Lake / river water depth at the fragment (M3-11; on a skirt, the depth at the chunk edge above
  // it: the drop interpolates exactly the fragment's depth below the edge) and its pixel span.
  highp float waterDepth = vWaterDepth - vSkirt;
  highp float waterDepthFw = fwidth(waterDepth) * (PLANET_RADIUS_M / uPlanetRadius);
  mediump float facet = facetAmount(camDist) * (1.0 - uOverlay) * (onSkirt ? 0.0 : 1.0);
  // Ground footprint of a pixel in metres (M3-06 ground detail), in uniform control flow.
  highp float pxM = length(fwidth(vRel)) * (PLANET_RADIUS_M / uPlanetRadius);
#ifdef ${QUALITY_DEFINE}
  // Width of a pixel per unit of distance (M3-31 ripples: the water is nearer than the ground).
  highp float pxPerDist = length(fwidth(normalize(vRel)));
#endif
  // Fog of war (M4-01): hidden ground is only cloud, and costs no more than that.
  mediump float hidden = 0.0;
  mediump vec3 fogCol = vec3(0.0);
  if (uFogOn > 0.5) {
    highp vec3 fp = fogPoint(drawnPos, uPlanetRadius);
    hidden = fogHidden(normalize(fp));
    if (hidden > 0.0) fogCol = fogLayer(fp, uPlanetRadius, pxM, uOverlay);
    if (hidden >= 1.0) {
      gl_FragColor = vec4(fogCol, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }
  }
  if (facet > 0.0) {
    // Facets (M3-10): lean toward the flat triangle normal (screen derivatives), facing the
    // camera.
    highp vec3 fn = cross(dFdx(vRel), dFdy(vRel));
    highp float fl = length(fn);
    if (fl > 0.0) {
      mediump vec3 nf = fn / fl;
      if (dot(nf, V) < 0.0) nf = -nf;
      // Steep faces are skirts seen through LOD cracks: keep their (edge) normal.
      n = normalize(mix(n, nf, facet * smoothstep(0.3, 0.6, dot(nf, up))));
    }
  }
  mediump float cosSun = dot(up, uSunDir);
  mediump vec3 sky = skyColor(cosSun);
  mediump vec3 col;
  mediump float haze = 1.0;
  if (uOverlay > 0.5) {
    col = vColor * (${f(OVERLAY_AMBIENT)} + ${f(OVERLAY_DIFFUSE)} * max(dot(n, V), 0.0));
    haze = ${f(OVERLAY_HAZE)};
  } else {
    mediump vec3 sun = sunlightColor(cosSun);
    mediump vec3 ambient = ambientColor(cosSun);
#ifdef ${QUALITY_DEFINE}
    sun *= 1.0 - vCloudShade;
    mediump vec3 toSun = normalize(uSunDir + V);
#endif
    // Lakes and rivers (M2-09): the fragment is under local water when the interpolated signed
    // depth R + level - |p| of its vertices is positive (M3-20: linear across the flat triangle,
    // so dry vertices, 1 m above their level, keep the whole triangle dry; the per-pixel sphere
    // test |p| < R + level flooded the interior of coarse triangles, which sag 2-4 m below it at
    // lod 0). The water surface is that depth above the fragment; the shoreline is where the
    // interpolated depth crosses 0 (M3-11: near it the depth is linear in a smooth distance to the
    // shoreline, so it is a smooth curve). Otherwise the sea sphere applies.
    highp float fragR = length(worldPos);
    // Skirts (seen through cracks between lods) hang below their top edge (M3-10, M3-11): under
    // lake or river water (the edge's depth > 0) they are water of the edge's depth; where the
    // edge is on land (its level is above the sea) dry land, not water or sea (they used to show
    // as dark dotted lines along chunk borders).
    bool local = vWaterLevel > 0.0 && waterDepth > 0.0;
    bool dryTop = onSkirt && vWaterLevel > 0.0 && !local;
    highp float localR = fragR + waterDepth;
    // Seasons (M2-08): autumn / winter vegetation and snow above sea level (not under water).
    mediump float land = local ? 0.0 : dryTop ? 1.0 : step(uPlanetRadius, fragR);
#ifdef ${QUALITY_DEFINE}
    // Close-up shadows (M3-32) on the ground, or on the water over it. They take the sun's light only.
    highp float over = dryTop ? 0.0 : oceanPath(cameraPosition, rd, tFrag, local ? localR : uPlanetRadius);
    sun = sun * (1.0 - groundShadow(over > 0.0 ? cameraPosition + rd * oceanEntry : worldPos));
#endif
    // Relief accent (M3-01a): bare rock on steep land (true slope), then the seasons; lit with a
    // lighting normal tilted more from orbit so mountain belts read (shading only).
    mediump float nUp = dot(n, up);
    mediump vec3 base = mix(vColor, ROCK_COLOR, slopeRock(nUp) * land);
    if (facet > 0.0) base *= groundGrain(worldPos, ${f(PLANET_RADIUS_M)} / uPlanetRadius, facet / ${f(FACET_STRENGTH)});
    if (facet > 0.0 && land > 0.0) {
      // Ground detail by biome (M3-06): micro-relief in the lighting normal, albedo patterns.
      base *= groundDetail(worldPos * (PLANET_RADIUS_M / uPlanetRadius), pxM,
        facet / ${f(FACET_STRENGTH)} * land, vCover, vCanopy,
        slopeRock(nUp) * ${f(1 / ROCK_SLOPE_STRENGTH)}, n);
    }
    // Canopy (M3-05): forests read darker by their tree cover where no trees are drawn; where this
    // chunk's tree instances are drawn the tint fades out as they fade in (same distance band).
    mediump float plantsVis = uPlantsHere * (1.0 - smoothstep(uPlantFade.x, uPlantFade.y, tFrag));
    mediump float canopyTint = vCanopy * ${f(CANOPY_TINT)} * land * (1.0 - plantsVis);
    base = mix(base, base * ${v3(CANOPY_SHADE)}, canopyTint);
    mediump vec3 albedo = seasonalAlbedo(base, vClimate, nUp, land);
#ifdef ${QUALITY_DEFINE}
    // Wet sand (M3-31): the first metre above the sea or a lake, where little grows.
    mediump float wet = land * (1.0 - vCover) * (vWaterLevel > 0.0
      ? wetSand(-waterDepth * (PLANET_RADIUS_M / uPlanetRadius), waterDepthFw)
      : wetSand(-floorDepthM, floorDepthFw));
    albedo *= 1.0 - ${f(WET_SAND_DARKER)} * wet;
#endif
    mediump vec3 nl = tiltNormal(n, up, reliefTilt(camDist, dot(up, V)));
    mediump vec2 open = vec2(1.0);
#ifdef ${QUALITY_DEFINE}
    // Valleys and gullies see less of the sky (M3-32).
    open -= vec2(${f(OCCLUSION_SUN)}, ${f(OCCLUSION_SKY)}) *
      drawnOcclusion(vOcclusion, tFrag * (PLANET_RADIUS_M / uPlanetRadius), canopyTint);
#endif
    col = albedo * (sun * (open.x * max(dot(nl, uSunDir), 0.0)) +
      ambient * (open.y * (0.75 + 0.25 * dot(nl, up))));
#ifdef ${QUALITY_DEFINE}
    if (land > 0.0) {
      mediump float cosHalf = dot(n, toSun);
      mediump float face = dot(n, uSunDir);
      col += sun * (shine(cosHalf, face, SNOW_SHINE) * snowCover(vClimate.x, nUp) +
        shine(cosHalf, face, WET_SHINE) * wet);
    }
#endif
    // Rivers (M3-25): the painted ribbon (M3-10, where its interpolated weight crosses the edge) and
    // drawn river water cover the ground with one river colour, frozen like a river and lit as a
    // level surface, so neither the bed's vertex colours nor its facets show through.
    mediump float ribbon = smoothstep(${f(RIBBON_EDGE_START)}, ${f(RIBBON_EDGE_END)}, vRibbon.x) * vRibbon.y;
    highp float localDepthM = local ? waterDepth * (PLANET_RADIUS_M / uPlanetRadius) : 0.0;
    highp float seaDepthM = dryTop ? 0.0 : floorDepthM;
    mediump float river = riverCover(ribbon, localDepthM, vFlow, seaDepthM);
#ifdef ${QUALITY_DEFINE}
    // Caustics (M3-31) on the bed of clear shallows, not under a river's own colour or murk.
    highp vec3 bedM = worldPos * (PLANET_RADIUS_M / uPlanetRadius);
    mediump float caustic = causticAmount(local ? localDepthM : seaDepthM, pxM, cosSun) *
      (1.0 - river) * (1.0 - vShore.y);
    if (caustic > 0.0) {
      col += albedo * sun * (max(dot(nl, uSunDir), 0.0) * caustic * causticWeb(bedM, uWaveTime));
    }
#endif
    highp float path = dryTop ? 0.0 : oceanPath(cameraPosition, rd, tFrag, local ? localR : uPlanetRadius);
    mediump vec3 ne = path > 0.0 ? normalize(cameraPosition + rd * oceanEntry) : up;
#ifdef ${QUALITY_DEFINE}
    // Distance to the water's surface: a river painted on dry ground is the ground itself, and the
    // sea sphere below it (or missed by the ray) says nothing about it.
    highp float entry = path > 0.0 ? oceanEntry : tFrag;
#endif
    if (river > 0.0) {
      mediump vec3 riverAlbedo = mix(${v3(RIVER_WATER_LINEAR)}, ${v3(LAKE_ICE_ALBEDO)},
        freshIceCover(vClimate.x, 1.0));
      col = mix(col, riverAlbedo * (sun * max(cosSun, 0.0) + ambient), river);
      // Deep enough for the full sky reflection and glint, also where only the ribbon is painted.
      path = max(path, river * ${f(WATER_EDGE_M)} * uPlanetRadius / PLANET_RADIUS_M);
    }
    if (path > 0.0) {
      // The light at the fragment stands in for the light at the entry point (they differ only
      // at the limb, where the haze dominates).
#ifdef ${QUALITY_DEFINE}
      // Ripples (M3-31): by the footprint of the pixel on the water, which is nearer than the bed.
      mediump float cosV = max(dot(ne, V), 0.02);
      highp float surfPxM = ripplePixel(pxPerDist * entry * (PLANET_RADIUS_M / uPlanetRadius), cosV);
      mediump vec3 nr = ne;
      mediump vec3 skyR = sky;
      mediump vec2 glint = WATER_GLINT;
      mediump float shown = rippleShare(RIPPLE_GLINT_M, surfPxM);
      if (rippleShare(RIPPLE_LONGEST_M, surfPxM) > 0.0) {
        highp vec3 at = (cameraPosition + rd * entry) * (PLANET_RADIUS_M / uPlanetRadius);
        // Lakes and rivers are calmer; a river's mouth passes into the sea by its flow,
        // and a painted river by its cover.
        mediump float strength = mix(${f(RIPPLE_FRESH)}, 1.0,
          local ? smoothstep(1.0, 2.0, vFlow) : 1.0 - river);
        nr = rippleNormal(ne, rippleSlope(at, uWaveTime, surfPxM) * strength);
        // The slopes are drawn now: a narrower, brighter glint on each instead of one broad one.
        glint = mix(glint, RIPPLE_GLINT, shown);
        // A wave leaning away mirrors the paler sky lower down.
        skyR *= 1.0 + RIPPLE_SKY * (dot(ne, V) - dot(nr, V));
      }
      col = waterShadeGlint(col, path * PLANET_RADIUS_M, nr, V, sun, ambient, skyR, glint);
      col *= 1.0 + RIPPLE_SHADE * sun.g * dot(nr - ne, uSunDir);
#else
      col = waterShade(col, path * PLANET_RADIUS_M, ne, V, sun, ambient, sky);
#endif
      mediump vec3 surfLight = sun * max(dot(ne, uSunDir), 0.0) + ambient;
      mediump float pathEdge = smoothstep(0.0, ${f(WATER_EDGE_M)}, path * PLANET_RADIUS_M);
      highp vec3 pm = worldPos * (PLANET_RADIUS_M / uPlanetRadius);
      // The sea's looks, also for water that has come down to the sea at a mouth (M3-25), so the
      // switch between the two does not show; the river's own colour covers either shore.
      mediump float sea = land > 0.0 ? 0.0 : !local ? 1.0 : floorDepthM > 0.0
        ? 1.0 - smoothstep(0.0, ${f(MOUTH_LEVEL_M)}, localDepthM - floorDepthM) : 0.0;
      mediump float still = local ? lakeShare(vFlow) * (1.0 - sea) : 0.0;
      mediump float surf = sea * (1.0 - river);
      if (still > 0.0) {
        // Lake shores (M3-11): the shallow tint and a calm swash line (no surf bands) along the
        // shoreline, from the drawn water depth.
        col += SHALLOW_TINT * surfLight * (lakeTint(localDepthM) * pathEdge * still);
        mediump float nz = grainNoise(pm * 0.04 + vec3(0.0, 0.0, uWaveTime * 0.05));
        col = mix(col, ${f(FOAM_ALBEDO)} * surfLight,
          lakeFoam(localDepthM, waterDepthFw, nz, camDist) * still);
      }
      if (surf > 0.0 && vShore != vec2(0.0)) {
        // Shore water (M3-02): shallow tint, murk and the animated foam band, from the sea-floor
        // depth under the fragment.
        highp float depthM = floorDepthM;
        col += SHALLOW_TINT * surfLight * (shallowTint(depthM) * pathEdge * surf);
        col = mix(col, MURK_COLOR * surfLight,
          ${f(MURK_STRENGTH)} * surf * vShore.y * pathEdge * (1.0 - exp(-0.5 * depthM)));
        mediump float nz = grainNoise(pm * 0.04 + vec3(0.0, 0.0, uWaveTime * 0.05));
        mediump float foam = shoreFoam(depthM, vShore.x, uWaveTime, floorDepthFw, nz, camDist);
        col = mix(col, ${f(FOAM_ALBEDO)} * surfLight, foam * surf);
      }
      // Seasonal ice on the water surface, from the floor vertex's temperature: sea ice on the
      // ocean, fresh-water ice (sooner on still lakes than on rivers) on lakes and rivers.
      mediump float ice = mix(freshIceCover(vClimate.x, local ? vFlow : 1.0),
        seaIceCover(vClimate.x), sea);
      if (ice > 0.0) {
        mediump vec3 iceAlbedo = mix(${v3(LAKE_ICE_ALBEDO)}, ${v3(SEA_ICE_ALBEDO)}, sea);
        mediump vec3 iceLit = iceAlbedo * (sun * max(dot(ne, uSunDir), 0.0) + ambient);
#ifdef ${QUALITY_DEFINE}
        iceLit += sun * shine(dot(ne, toSun), dot(ne, uSunDir), ICE_SHINE);
#endif
        col = mix(col, iceLit, ice * smoothstep(0.0, ${f(WATER_EDGE_M)}, path * PLANET_RADIUS_M));
      }
    }
  }
  if (uReveal < 1.0) {
    // Start-up reveal (M3-01a): fade from open sea (as the sky pass draws it) to the terrain.
    mediump float cs = dot(up, uSunDir);
    mediump vec3 sea = waterShade(vec3(0.0), 1000.0, up, V, sunlightColor(cs), ambientColor(cs),
      sky);
    col = mix(sea, col, uReveal);
  }
  // Haze (M1-09; M3-06: aerial perspective from the ground, blended in by uGround).
  col = applyHaze(col, worldPos, uPlanetRadius, PLANET_RADIUS_M / uPlanetRadius, sky,
    hazeAmount(dot(up, V)) * haze);
  if (uBrush.w > 0.0) {
    // The ground a dab would move (M4-08), as bright by night as by day.
    highp float bd = distance(normalize(worldPos), uBrush.xyz) * ${f(PLANET_RADIUS_M)};
    col *= 1.0 - brushShade(bd, uBrush.w);
    col = mix(col, uBrushColor, brushTint(bd, uBrush.w, pxM));
  }
  col = mix(col, fogCol, hidden);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Terrain material: vertex colours (biomes or an overlay), lit per pixel, ocean drawn over. With
 * `plants` (M3-05) the variant for chunks whose tree instances are drawn (`uPlantsHere` = 1: the
 * canopy tint fades out near the camera); both share the program and every other uniform.
 */
export function createTerrainMaterial(
  uniforms: PlanetUniforms,
  plants = false,
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    name: plants ? 'terrain-plants' : 'terrain',
    uniforms: { ...uniforms.values, uPlantsHere: { value: plants ? 1 : 0 } },
    vertexShader: TERRAIN_VERTEX,
    fragmentShader: TERRAIN_FRAGMENT,
    vertexColors: true,
  });
  return uniforms.quality.add(material);
}

const SKY_VERTEX = /* glsl */ `
uniform vec3 uSkyRight;
uniform vec3 uSkyUp;
uniform vec3 uSkyCenter;
varying highp vec3 vWorld;
void main() {
  // A camera-facing quad through the planet centre covering the atmosphere's silhouette: sky
  // pixels outside it are plain space (the clear colour), so only the rim is shaded. For a tilted
  // camera (M3-06) the quad covers the whole view instead (uSkyCenter ahead of the camera).
  vWorld = uSkyCenter + position.x * uSkyRight + position.y * uSkyUp;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  // On the far plane: drawn only where nothing else was (depth test LEQUAL against 1.0).
  gl_Position.z = gl_Position.w;
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform float uPlanetRadius;
uniform float uOverlay;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
${WATER_GLSL}
${FOG_GLSL}
${FOG_SURFACE_GLSL}
void main() {
  highp vec3 rd = normalize(vWorld - cameraPosition);
  // Width of a pixel per unit of distance (M4-01 fog detail), in uniform control flow.
  highp float px = length(fwidth(rd));
  highp vec3 ro = cameraPosition;
  mediump vec3 col = ${v3(SPACE_COLOR)};
  highp float path = oceanPath(ro, rd, 1e6, uPlanetRadius);
  if (path > 0.0 && oceanEntry > 0.0) {
    // The sea where no terrain was drawn (the limb beyond the loaded terrain): deep water.
    mediump vec3 n = normalize(ro + rd * oceanEntry);
    mediump float cs = dot(n, uSunDir);
    mediump vec3 sky = skyColor(cs);
    col = waterShade(vec3(0.0), 1000.0, n, -rd, sunlightColor(cs), ambientColor(cs), sky);
    col = applyHaze(col, ro + rd * oceanEntry, uPlanetRadius, PLANET_RADIUS_M / uPlanetRadius, sky,
      hazeAmount(dot(n, -rd)));
    if (uFogOn > 0.5) {
      highp vec3 fp = ro + rd * oceanEntry;
      mediump float hidden = fogHidden(normalize(fp));
      if (hidden > 0.0) {
        // The slant across the surface widens the pixel as in the terrain pass.
        highp float pxM = px * oceanEntry * (PLANET_RADIUS_M / uPlanetRadius) / max(dot(n, -rd), 0.02);
        col = mix(col, fogLayer(fp, uPlanetRadius, pxM, uOverlay), hidden);
      }
    }
  } else {
    // Atmosphere rim: glow by the ray's lowest height above the surface, coloured by the sun
    // there (blue by day, sunset at the terminator, nothing at night), brighter toward the sun.
    highp float tc = max(-dot(ro, rd), 0.0);
    highp vec3 pc = ro + rd * tc;
    highp float d = length(pc);
    mediump float glow = atmosphereGlow(d / uPlanetRadius - 1.0);
    mediump float cs = dot(pc / d, uSunDir);
    mediump float fwd = pow(max(dot(rd, uSunDir), 0.0), 8.0);
    col += skyColor(cs) * (glow * ${f(ATMOSPHERE_GLOW)} * (1.0 + 1.5 * fwd));
    if (uGround > 0.0) {
      // From inside the atmosphere (M3-06 ground view): the ground sky, with the sun's disc.
      mediump vec3 camUp = normalize(ro);
      // highp: the disc's edge is narrower than a 16-bit float step near 1.
      highp float mu = dot(rd, uSunDir);
      mediump vec3 g = groundSky(rd, camUp) + sunlightColor(dot(camUp, uSunDir)) *
        (${f(SUN_DISC_BRIGHTNESS)} * smoothstep(${f(SUN_DISC_COS_OUTER)}, ${f(SUN_DISC_COS_INNER)}, mu));
      col = mix(col, g, uGround);
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Sky pass (one quad, one draw call, 2 triangles): add it to the scene; it renders after the
 * opaque terrain (`renderOrder`), only where the depth buffer is still clear, and only within
 * the atmosphere's silhouette (the renderer's clear colour must be {@link SPACE_COLOR}).
 */
export function createSkyMesh(uniforms: PlanetUniforms): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.ShaderMaterial({
    name: 'sky',
    uniforms: uniforms.values,
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    depthWrite: false,
    depthTest: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  return mesh;
}

/**
 * Half-size of a square through the planet centre, facing a camera at `distance`, that covers the
 * silhouette of the sphere of radius `outerRadius` (tangent cone: `R D / sqrt(D^2 - R^2)`); with
 * a 2% margin. Infinity when the camera is inside that sphere.
 */
export function skyQuadHalfSize(distance: number, outerRadius: number): number {
  const d2 = distance * distance - outerRadius * outerRadius;
  return d2 > 0 ? (1.02 * outerRadius * distance) / Math.sqrt(d2) : Infinity;
}

const AXIS = new THREE.Vector3();
const FWD = new THREE.Vector3();

/** Cosine above which a camera counts as looking at the planet centre (silhouette quads). */
const CENTRE_VIEW_COS = 1 - 1e-6;

/**
 * Places a camera-facing quad covering a sphere of radius `outerRadius` around the planet centre
 * (writes `center`, `right`, `up`): through the centre and sized to the silhouette while the
 * camera looks at the centre from outside the sphere (as before M3-06), else (a tilted camera, or
 * one inside the sphere) a full-screen quad ahead of the camera, 2% larger than the view. Shared
 * by the sky pass and the cloud layer. Returns true for the full-screen quad.
 */
export function placeViewQuad(
  camera: THREE.Camera,
  outerRadius: number,
  center: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
): boolean {
  const m = camera.matrixWorld;
  const d = camera.position.length();
  FWD.setFromMatrixColumn(m, 2).normalize().negate();
  const towardCentre = d > 0 ? -FWD.dot(camera.position) / d : 1;
  const persp = camera as THREE.PerspectiveCamera;
  if ((towardCentre >= CENTRE_VIEW_COS && d > outerRadius) || !persp.isPerspectiveCamera) {
    const half = Math.min(skyQuadHalfSize(d, outerRadius), 1e3 * outerRadius);
    center.set(0, 0, 0);
    right.copy(AXIS.setFromMatrixColumn(m, 0).normalize()).multiplyScalar(half);
    up.copy(AXIS.setFromMatrixColumn(m, 1).normalize()).multiplyScalar(half);
    return false;
  }
  // Full screen: a quad at distance k ahead spanning the frustum (2% margin). Its depth does not
  // matter (the shaders put it on the far plane or in front of everything); a large k keeps the
  // per-pixel ray direction (vWorld - cameraPosition) precise.
  const k = outerRadius;
  const tanY = Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2) * 1.02 * k;
  center.copy(camera.position).addScaledVector(FWD, k);
  right.copy(AXIS.setFromMatrixColumn(m, 0).normalize()).multiplyScalar(tanY * persp.aspect);
  up.copy(AXIS.setFromMatrixColumn(m, 1).normalize()).multiplyScalar(tanY);
  return true;
}

/** Sizes and orients the sky quad for `camera` (call after the camera moved, before rendering). */
export function updateSkyCamera(uniforms: PlanetUniforms, camera: THREE.Camera): void {
  const radius = uniforms.values.uPlanetRadius.value;
  placeViewQuad(
    camera,
    radius * (1 + ATMOSPHERE_HEIGHT),
    uniforms.values.uSkyCenter.value,
    uniforms.values.uSkyRight.value,
    uniforms.values.uSkyUp.value,
  );
}
