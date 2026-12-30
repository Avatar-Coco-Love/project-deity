import * as THREE from 'three';
import { type Spot, depthAt, lookBeside } from './lookBeside';
import { OrbitCamera, autoTilt, parseViewParam, tiltOf, type OrbitState } from './orbitCamera';
import type { CameraSettings } from './cameraFeel';
import type { FlightGoal } from './cameraFlight';
import { attachOrbitInput } from './orbitInput';
import { LOD_CHUNK_RESOLUTION, createPlanetLod, terrainLeafCap } from './planetLod';
import { DEFAULT_WORLD_SEED } from '../shared/seed';
import type { ChunkId } from '../shared/chunk';
import type { ChunkLodStats } from '../world/chunkLod';
import type { ChunkWorkerSharedData } from '../world/chunkWorkerProtocol';
import { FISH_OVERLAY_ID, type OverlaySpec } from '../world/overlay';
import { createVectorArrows } from './currentArrows';
import type { PlanetFieldArray } from '../world/planet/planetData';
import type { PlanetView } from '../world/planet/planetView';
import {
  PLANET_DETAIL_FIELDS,
  createPlanetTerrain,
  isPlanetTerrain,
  planetDetailFor,
  planetDetailFromData,
  primePlanetDetail,
  type PlanetDetail,
  type PlanetDetailData,
} from '../world/planetTerrain';
import { encodeSeaLevelTemperatures } from '../world/seasonalTemperature';
import { raycastSurface, type SurfaceHit } from '../world/surfaceRaycast';
import { createTerrain, type Terrain } from '../world/terrain';
import { type TerrainEdit, changedEdits, packTerrainEdits } from '../world/terrainEdits';
import { CHUNK_VEGETATION_FIELDS, chunkTouchesEdits } from '../world/terrainChunk';
import type { WorkerChunkBuilderStats } from '../world/workerChunkBuilder';
import { createTerrainChunkBuilder, parseChunkWorkers } from '../workers/chunkWorkerClient';
import { type BrushMark, createBrushRing } from './brushRing';
import { createSurfaceMarker } from './surfaceMarker';
import {
  type BuildingStats,
  type ShownBuilding,
  campSignShare,
  createBuildingLayer,
} from './buildings';
import { CAMP_TAP_PX, type EffigyMark, STATUE_WIDE_M, createEffigyLayer } from './effigies';
import type { OpenPrayer } from '../sim/worship';
import type { Effigy } from '../sim/effigies';
import type { Scorch, Shower } from '../sim/miracles';
import type { VillageLayout } from '../sim/settlements';
import type { EventId } from '../shared/chronicle';
import type { StoryToldEvent } from '../shared/events';
import type { Trees } from '../sim/trees';
import { type EntityId, entityId } from '../shared/types';
import { type Whereabouts, createWalkPose, walkPose } from '../sim/movement';
import { NO_PEOPLE, type People } from '../sim/people';
import {
  PEOPLE_TRIANGLES,
  type PeopleFrame,
  type PeopleStats,
  type ShownPerson,
  createPeopleLayer,
  focalPx,
} from './people/layer';
import {
  createRevealState,
  revealNow,
  revealPlanetSet,
  revealWantsChunks,
  updateReveal,
} from './reveal';
import { SPACE_COLOR, aerialWeight } from './atmosphere';
import { FrameClock } from './frameClock';
import { createFogMap, fogLife, fogSink } from './fog';
import {
  createPlanetUniforms,
  createSkyMesh,
  createTerrainMaterial,
  updateSkyCamera,
} from './planetMaterials';
import type { Quality } from './quality';
import { shadowsLeft } from './shadowFormulas';
import { type ShadowStats, createShadowLayer } from './shadows';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import type { SurfacePoint, Tick } from '../shared/types';
import { sunDirection, yearFraction } from '../sim/clock';
import {
  VISIBLE_PRECIP_MM,
  displayBlend,
  sampleWeather,
  type WeatherView,
} from '../sim/weather/view';
import { latLonToVec3 } from '../shared/cubeSphere';
import { createCloudLayer } from './clouds';
import { clearedWeather, createOpeningSky } from './openingSky';
import {
  createPrecipitationEffect,
  precipitationIntensity,
  precipitationVisibility,
} from './precipitation';
import { SCORCH_M, type SkyMiracleStats, createSkyMiracleLayer } from './skyMiracles';
import { DEFAULT_START_TICK } from '../sim/sim';
import { type FogView, isRevealedIn } from '../sim/fog';
import type { WildlifeView } from '../sim/wildlife/view';
import {
  FRAME_TRIANGLE_BUDGET,
  VEGETATION_TRIANGLE_RESERVE,
  createVegetationLayer,
  type VegetationStats,
} from './vegetation';
import {
  createWildlifeLayer,
  wildlifeBudget,
  type ShownHerd,
  type WildlifeLayerStats,
} from './wildlife/layer';
import { type AmbientStats, createAmbientLayer } from './ambient/layer';
import { effigyClearing, villageClearing } from '../world/vegetation/clearing';
import { createWorld } from '../world/worldQuery';
import { createSurfaceSample, drawnWaterKind } from '../world/chunkSurface';
import type { HeldTree } from './looseTrees';
import { type ScreenPlace, isBehindGround, newScreenPlace, toScreen } from './onScreen';
import {
  createPointing,
  type HoldPlace,
  isClearOfGround,
  meansPerson,
  meansSettlement,
} from './pointing';
import { encodeSeasonRain } from '../world/vegetation/snap';
import { CHUNK_SEASON_RAIN_FIELD } from '../world/terrainChunk';

/** Planet radius in world units. Terrain heights are relative to radius 1, so they scale with it. */
export const PLANET_RADIUS = 1;

/** So high over the ground is the head of a person (metres), for what points at them. */
const HEAD_M = 1.9;

/** How a power is used with one finger (M5-54): drawn over the land, or put on a tapped place. */
export type PowerUse = 'stroke' | 'place';

/** Options for {@link createPlanetScene}. */
export interface PlanetSceneOptions {
  /** World seed (integer or string). Default {@link DEFAULT_WORLD_SEED}. */
  readonly seed?: number | string;
  /**
   * Chunk worker count (0 = build on the main thread). Default: `?workers=N` from the URL, else
   * sized from `navigator.hardwareConcurrency`.
   */
  readonly chunkWorkers?: number;
  /**
   * Called for every tap (M2-04 inspector) with the terrain point under it (on drawn water the
   * nearest point really in it, M3-30), or null when the tap missed the planet. The first tap of a double-tap is reported too (taps are not delayed).
   * `herd` (M3-08): id of the animal group drawn at or near the tap, or null; if only the group
   * was hit (a flock against the sky), `hit` is the ground below it. `person` (M5-35): the id of the
   * person the tap means, or null; the other two are what it would mean without them. `story`
   * (M5-47): what the sign over that person is about, or null.
   */
  readonly onTap?: (
    hit: SurfaceHit | null,
    herd: number | null,
    person: EntityId | null,
    story: EventId | null,
  ) => void;
  /**
   * The press after a tap made a double tap of it, or slides to zoom (M5-53): what the tap opened was
   * not meant. May be called several times for one gesture.
   */
  readonly onSecondTap?: () => void;
  /**
   * Called when the player holds still on a point for `TAP.holdMs` (M4-02), with the terrain point
   * under the finger (as for `onTap`; null = off the planet) and its client coordinates. `onWater`: see `HoldPlace`. No tap
   * follows a hold. If it returns true the finger is its until it lifts (`onHoldMove`, `onHoldEnd`)
   * and does not move the camera (M5-55).
   */
  readonly onHold?: (
    hit: SurfaceHit | null,
    clientX: number,
    clientY: number,
    onWater: HoldPlace['onWater'],
  ) => boolean;
  /**
   * Instead of `onTap` while a power is on ({@link PlanetScene.setPowerUse}): the place, as for
   * `onHold`, whoever stands there.
   */
  readonly onPlace?: (
    hit: SurfaceHit | null,
    clientX: number,
    clientY: number,
    onWater: HoldPlace['onWater'],
  ) => void;
  /**
   * After a hold that keeps its finger ({@link onHold}, or a power that draws): it moved at time `t`
   * (of the event), and it is over: lifted, or else (`isLift` false) cancelled or joined by another.
   */
  readonly onHoldMove?: (clientX: number, clientY: number, t: number) => void;
  readonly onHoldEnd?: (t: number, isLift: boolean) => void;
  /**
   * Called at the end of every animation frame (perf HUD, M1-08) with the frame's start time and
   * the main-thread time spent in the frame callback, render submit included (ms).
   */
  readonly onFrame?: (startMs: number, workMs: number) => void;
  /**
   * Called at the start of every animation frame with the time since the previous frame
   * (seconds), before input and rendering: the app steps the sim here and calls `setTime`
   * (M2-08). Its cost counts in `onFrame`'s main-thread time.
   */
  readonly beforeFrame?: (dtSeconds: number) => void;
  /** Tick to light the planet at until the first `setTime`. Default `DEFAULT_START_TICK`. */
  readonly startTick?: Tick;
  /**
   * Called once when the terrain starts to fade in over the bare ocean globe (M3-01a): the
   * planet-aware chunks under the camera are built (or the wait timed out), or `showTerrain`; and
   * the wildlife and ambient layers are warmed up, which waits at most {@link WARM_UP_WAIT_MS} longer (M3-08).
   */
  readonly onReveal?: () => void;
  /** False: no animals will be shown, so nothing is prepared for them. Default true. */
  readonly wildlife?: boolean;
  /** False: no ambient life (insects, small fish, leaves, passing birds; M3-16). Default true. */
  readonly ambient?: boolean;
  /** The light effects at the start (M3-31, {@link PlanetScene.setQuality}). Default low. */
  readonly quality?: Quality;
}

/** Renderer and chunk counters of the last frame (perf HUD, M1-08). */
export interface PlanetScenePerf {
  /** Triangles and draw calls of the last frame, its shadow map included (`renderer.info.render`). */
  readonly triangles: number;
  readonly drawCalls: number;
  readonly chunks: ChunkLodStats;
  /** Worker pool counters, or null when chunks are built on the main thread. */
  readonly pool: WorkerChunkBuilderStats | null;
  /** Plant instances of the last frame (M3-05), null while the layer is off. */
  readonly vegetation: VegetationStats | null;
  /** Close-up shadows of the last frame (M3-32); strength 0 = none, and no pass. */
  readonly shadows: ShadowStats;
  /** Animals and group markers of the last frame (M3-08). */
  readonly wildlife: WildlifeLayerStats;
  /** Ambient life of the last frame (M3-16), null with `?ambient=0`. */
  readonly ambient: AmbientStats | null;
}

/** The running scene (see {@link createPlanetScene}). */
export interface PlanetScene {
  /**
   * The terrain being drawn (inspector queries use the same one): the M1-04 noise terrain until
   * the planet data arrives, then the planet-aware terrain (M2-07).
   */
  readonly terrain: Terrain;
  /** Terrain point under the CSS-pixel position (client coordinates), or null. */
  pick(clientX: number, clientY: number): SurfaceHit | null;
  /** `hit` moved radially onto the current terrain surface (e.g. after the terrain changed). */
  snapToSurface(hit: SurfaceHit): SurfaceHit;
  /** Moves the camera (M4-02, the opening): what `state` leaves out stays as it is. */
  setCamera(state: Partial<OrbitState>): void;
  /** Where the camera is now, for `setCamera` (saved with the world, M4-05). */
  readonly cameraState: OrbitState;
  /** What the player chose for the camera (M5-53). */
  setCameraSettings(settings: CameraSettings): void;
  /** Flies to a height (metres from the place looked at) or a heading (0 = north), or both. */
  flyTo(goal: {
    readonly at?: SurfacePoint;
    readonly rangeM?: number;
    readonly heading?: number;
    /** Where on the screen the place is to be seen, as large as in the middle; null: there. */
    readonly spot?: Spot | null;
  }): void;
  /**
   * The camera can rise no higher than this range (M5-39; metres, Infinity: no limit). From above it
   * comes down by itself, if given to a place, a heading and a tilt; `atOnce`: without a flight.
   */
  limitZoom(
    rangeM: number,
    options?: Omit<FlightGoal, 'range'> & { readonly atOnce?: boolean },
  ): void;
  /** View heading (radians, 0 = north is up, + = toward the east). */
  readonly heading: number;
  /**
   * Keeps a person in the middle of the screen (M5-53), at the door of their hut while they are in,
   * until the player moves the ground, they are gone or go under the fog. Null: no one. `spot`: where
   * on the screen instead, asked every frame; null: in the middle.
   */
  follow(person: EntityId | null, spot?: () => Spot | null): void;
  /** Whom the camera follows. */
  readonly followed: EntityId | null;
  /** Where they are at the moment drawn (unit direction); null: gone, or under the fog. */
  placeOf(person: EntityId): SurfacePoint | null;
  /** Whether it is known where they are. */
  canFollow(person: EntityId): boolean;
  /**
   * Where a person (their head) or a place on the ground is on the screen (M5-45), or which way it
   * lies; null: nobody knows where they are. The object is written anew by the next call. Ask in
   * `onFrame`, once the camera of the frame is set.
   */
  locate(target: EntityId | SurfacePoint): ScreenPlace | null;
  /**
   * How much the player has tried to rise above the limit so far (M5-45), in steps of e: it only
   * grows.
   */
  readonly heldBack: number;
  /** Who a tap on that point of the page would mean (M5-58), or null. */
  personAt(clientX: number, clientY: number): EntityId | null;
  /**
   * The ground drawn there (unit direction), but no farther than a finger can still aim at: beyond
   * that, and over the sky, the farthest known ground in view that way. Null: there is none. While
   * neither point nor camera moves it is the same object.
   */
  groundAt(clientX: number, clientY: number): SurfacePoint | null;
  /**
   * The home that is drawn within `px` of a point of the page, itself or its sign, or below it if the
   * point is in the sky, as far to the side; or null.
   */
  homeNear(clientX: number, clientY: number, px: number): SurfacePoint | null;
  /**
   * The tree that is drawn there and under no fog (M5-59), or null. Only near the camera are trees
   * drawn. The sign of a village lies over them.
   */
  treeAt(clientX: number, clientY: number): number | null;
  /** The middle of a tree on the page, wherever it stands, lies or hangs; null: it is not drawn. */
  locateTree(tree: number): ScreenPlace | null;
  /** The trees the hand has pulled up (`SimView.trees`): call it every frame. */
  setTrees(trees: Trees): void;
  /** The tree in the god's hand, or null. */
  setTreeInHand(held: HeldTree | null): void;
  /** Whom the god's hand has, and where they are drawn instead of where the sim has them (M5-58). */
  setInHand(held: NonNullable<PeopleFrame['inHand']> | null): void;
  /**
   * Moves the ground by so many CSS px while the finger is busy with something else, but by no more
   * than `mostM` metres.
   */
  panCamera(dx: number, dy: number, mostM: number): void;
  /** The press that is becoming a hold (`GestureTracker.press`), for feedback; null = none. */
  readonly press: { readonly x: number; readonly y: number; readonly progress: number } | null;
  /**
   * Marks where people live (M5-03, unit directions) and keeps the ground there free of plants. Does
   * nothing while the array is the same.
   */
  setHomes(homes: readonly Vec3[]): void;
  /** Shows the huts, stores and fires (M5-05); `burns`: whether a settlement has wood for its fire. */
  setVillages(layouts: readonly VillageLayout[], burns: (settlement: EntityId) => boolean): void;
  /** The god's showers, and where lightning has blackened ground and huts (M5-37). */
  setSkyMiracles(showers: readonly Shower[], scorches: readonly Scorch[]): void;
  /** A bolt comes down at a unit direction now, whoever sent it. */
  strikeLightning(at: Vec3): void;
  /** Shows the people where they are at the time of `setTime` (M5-04). */
  setPeople(people: People, whereabouts: readonly Whereabouts[]): void;
  /** Two people talked (`StoryTold`): shows it for a few seconds, if it was news (M5-47). */
  showTalk(talk: StoryToldEvent): void;
  /** Shows who prays for something (M5-38, `SimView.prayers`), as long as nobody has answered. */
  setPrayers(prayers: readonly OpenPrayer[]): void;
  /** Shows the god's effigies (M4-02). Does nothing while the array is the same: call it every frame. */
  setEffigies(effigies: readonly Effigy[]): void;
  /** Marks a place the player holds on (M4-02), or none. */
  setEffigyMark(mark: EffigyMark | null): void;
  /**
   * Shows the ground with the god's edits (M4-04, `SimView.terrainEdits`): chunks near a changed
   * edit are rebuilt, the old ones staying drawn meanwhile. Does nothing while the array is the
   * same: call it every frame, after the sim ran.
   */
  setTerrainEdits(edits: readonly TerrainEdit[]): void;
  /** No drawn chunk waits to be rebuilt: the last edits are on screen. */
  readonly settled: boolean;
  /**
   * What one finger does for the power that is on (null: none is): taps go to `onPlace`; with `stroke`
   * it also draws (`onHold`, `onHoldMove`, `onHoldEnd`) and no longer moves the camera.
   */
  setPowerUse(use: PowerUse | null): void;
  /** While on, the camera does not move by itself; following goes on afterwards (M5-55). */
  setCameraStill(on: boolean): void;
  /** Shows the footprint of the brush (M4-04), or none. */
  setBrush(mark: BrushMark | null): void;
  /** Shows the inspected-point marker at `hit`, or hides it (null). */
  setMarker(hit: SurfaceHit | null): void;
  /**
   * Gives the scene the generated planet: enables field overlays and switches the terrain to the
   * planet-aware one (M2-07; detail fields go to the chunk workers once, every chunk is rebuilt
   * coarse to fine while the old meshes stay drawn). `detail` is the planet worker's derived
   * detail; without it the detail is derived here (main-thread work, a fallback).
   */
  setPlanet(view: PlanetView, detail?: PlanetDetailData | null): void;
  /**
   * Until `setPlanet` the scene draws a featureless ocean globe and builds no chunks (M3-01a);
   * this shows the M1-04 noise terrain instead (e.g. when planet generation failed).
   */
  showTerrain(): void;
  /**
   * Recolors the terrain by `overlay` (null = biome colors): the chunk builders are reconfigured
   * (a field is sent to the workers the first time it is needed) and every chunk is rebuilt in the
   * background, coarse to fine, old meshes staying drawn until replaced. `live` (M3-07): the
   * overlay's values per planet cell when they are not planet data, sent every time.
   */
  setOverlay(overlay: OverlaySpec | null, live?: Float32Array | null): void;
  /**
   * Points the sunlight along `dir` (world space, toward the sun; normalized here). Visual only
   * (M1-09); `setTime` drives it from the world clock (M2-08).
   */
  setSunDirection(dir: Vec3): void;
  /**
   * Shows the planet as at `tick`, which may be fractional (the sim tick plus the driver's
   * interpolation alpha, so the sun moves smoothly between ticks): the sun direction
   * (`sunDirection(tick)`) and the season blend of snow, sea ice and vegetation
   * (`yearFraction(tick)`, M2-08). Costs a few uniform writes; no chunk rebuilds.
   */
  setTime(tick: Tick): void;
  /**
   * Shows the weather (M2-10): clouds from orbit and rain or snow near the surface, from the
   * view's last two snapshots (interpolated at the tick given to `setTime`); null hides it.
   * Uploads a texture only when the snapshots changed.
   */
  setWeather(view: WeatherView | null): void;
  /**
   * Whether the sky of the opening is held clear (M4-08): clouds and rain are thinned as drawn;
   * let go, the weather as it is closes in over `SKY_RETURN_MS`. Cheap: call it every frame.
   */
  setOpeningSky(on: boolean): void;
  /** How far the sky is cleared now, 0..1, for `clearedWeather`. */
  readonly skyClearing: number;
  /**
   * Shows the animals (M3-08) of the view, moving at the tick given to `setTime`; null fades them
   * out. Cheap: call it every frame.
   */
  setWildlife(view: WildlifeView | null): void;
  /**
   * Shows the fog of war (M4-01): hidden ground lies under dark cloud and nothing on, over or
   * under it is drawn or picked. Null: no fog. Uploads one small texture when the version changed
   * (no chunk rebuilds), else does nothing: call it every frame. After the first fog, changes lift
   * over `FOG_LIFT_MS` (M4-02).
   */
  setFog(view: FogView | null): void;
  /**
   * The quality setting (M3-31): `high` adds ripples, caustics, cloud shadows, glowing leaves and
   * shine; `low` compiles them out. Recompiles the materials that have effects, a noticeable
   * hitch.
   */
  setQuality(quality: Quality): void;
  /**
   * Raises (> 0) or lowers drawn river water by `metres` (M2-09 hook for M2-10 weather: floods and
   * droughts; global, a few uniform writes, no chunk rebuilds).
   */
  setRiverRise(metres: number): void;
  /** Latitude and longitude (radians) of the point under the camera (the view centre). */
  readonly viewCenter: { readonly lat: number; readonly lon: number };
  /** Counters for the perf HUD (a fresh object per read; read a few times a second). */
  readonly perf: PlanetScenePerf;
  /**
   * Debug and automation hooks (M3-19, headless rotation scripts; `main.ts` exposes them only with
   * `?perf`): the orbit camera state (settable) and the keys of the chunks drawn last frame,
   * whole and in parts.
   */
  readonly debug: {
    orbitState: OrbitState;
    drawnChunkKeys(): string[];
    partialChunkKeys(): string[];
    /** Plant instance counters of the last frame (M3-05), null while the layer is off. */
    vegetation(): VegetationStats | null;
    /** The vector overlay arrows (M3-23): zoom level drawn (-1 = none yet) and arrow count. */
    arrows(): { visible: boolean; level: number; count: number; building: boolean };
    /** Counters of the wildlife layer and the groups it shows (M3-08). */
    wildlife(): WildlifeLayerStats;
    herds(): ShownHerd[];
    /** Counters of the ambient life (M3-16), null while it is off. */
    ambient(): AmbientStats | null;
    /** Fog of war texture uploads (M4-01). */
    fogUploads(): number;
    /** Statues and beacons drawn last frame (M4-02). */
    effigies(): { statues: number; beacons: number; triangles: number };
    /** The people drawn last frame (M5-04). */
    people(): PeopleStats & { readonly shown: ShownPerson[] };
    /** The huts, stores and fires (M5-05). */
    buildings(): BuildingStats & { readonly shown: ShownBuilding[] };
    skyMiracles(): SkyMiracleStats;
    /**
     * The camera after the last frame (M3-06): position, tilt and ground blend, height above the
     * ground under it (metres), clip planes and the terrain leaf cap.
     */
    camera(): {
      position: [number, number, number];
      tilt: number;
      ground: number;
      clearanceM: number;
      near: number;
      far: number;
      leafCap: number;
    };
  };
  dispose(): void;
}

/** Encoded sea-level seasonal temperatures of a planet (main-thread fallback), or null. */
function encodeSeasons(view: PlanetView): Int8Array | null {
  const f = view.data.fields;
  const seasons = [
    f.temperatureSpring,
    f.temperatureSummer,
    f.temperatureAutumn,
    f.temperatureWinter,
  ];
  if (!(f.elevation instanceof Float32Array) || seasons.some((t) => !(t instanceof Float32Array))) {
    return null;
  }
  return encodeSeaLevelTemperatures(f.elevation, seasons as Float32Array[]);
}

/** The 4 seasonal precipitation fields encoded for the plants' dry-season foliage (M3-05). */
function seasonRainFor(view: PlanetView): Uint8Array | null {
  const f = view.data.fields;
  const seasons = [
    f.precipitationSpring,
    f.precipitationSummer,
    f.precipitationAutumn,
    f.precipitationWinter,
  ];
  if (seasons.some((p) => !(p instanceof Float32Array))) return null;
  return encodeSeasonRain(seasons as Float32Array[]);
}

/** Vertical field of view (degrees) on landscape screens. */
const BASE_FOV = 50;
/** Half the least size (CSS px) of what a finger can hit. */
const FINGER_PX = 22;
/** Longest `onReveal` waits (ms) for the warm-ups (wildlife, ambient life); what is left is dropped. */
const WARM_UP_WAIT_MS = 3000;
/** Around the clearing of a settlement trees stand thinly out to here (metres): the huts are seen. */
/** Ground may rise so far (m) above the line of sight before what is behind it counts as hidden. */
const SIGHT_M = 3;
/**
 * The hand aims no farther than so many times the height of the camera, or metres: beyond it a pixel is
 * worth too much ground. The next place tried is nearer by `step`, down to `leastShare` of that.
 */
const AIM = { ranges: 5, leastM: 200, step: 0.88, leastShare: 0.2 } as const;
/** How hard it rains under a shower of the god (M5-37): on the screen (0-1), and for insects (mm/day). */
const SHOWER_INTENSITY = 0.8;
const SHOWER_MM = 15;

/** The terrain planet with an orbit camera. */
export function createPlanetScene(
  canvas: HTMLCanvasElement,
  options: PlanetSceneOptions = {},
): PlanetScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  // Reset once per frame: a frame is more than one `render` (M3-32).
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  // Space; the sky pass (M1-09) shades the atmosphere rim around the planet on top of it.
  renderer.setClearColor(new THREE.Color().setRGB(...SPACE_COLOR, THREE.LinearSRGBColorSpace));

  const seed = options.seed ?? DEFAULT_WORLD_SEED;
  const baseTerrain = createTerrain(seed);
  // Replaced by the planet-aware terrain when the planet data arrives (same params, same bounds).
  let terrain: Terrain = baseTerrain;
  // Terrain heights are in units of planet radius, in [-oceanRelief, landRelief] (the
  // planet-aware terrain clamps to the same range: carving and lake beds only lower). The sea
  // floor is drawn under the analytic ocean surface at the radius (M1-09).
  const maxHeight = PLANET_RADIUS * baseTerrain.params.landRelief;
  const minHeight = -PLANET_RADIUS * baseTerrain.params.oceanRelief;

  const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 100);
  // Start-up reveal (M3-01a): ocean globe until the planet-aware chunks exist.
  const reveal = createRevealState();
  const initialView = parseViewParam(window.location.search, PLANET_RADIUS) ?? undefined;
  const orbit = new OrbitCamera(camera, PLANET_RADIUS, initialView, maxHeight);
  const heightFn = (x: number, y: number, z: number): number =>
    PLANET_RADIUS * terrain.heightAt(x, y, z);
  // Picking and the marker use the visible surface: the water over the sea floor, and (M2-09)
  // the lake and river water over their beds (full detail, like the terrain).
  const surfaceFn = (x: number, y: number, z: number): number => {
    // The bare ocean globe before the terrain is shown (M3-01a).
    if (!revealWantsChunks(reveal)) return 0;
    const h = Math.max(0, heightFn(x, y, z));
    if (!isPlanetTerrain(terrain)) return h;
    const level = terrain.waterLevelAt(x, y, z);
    return level === level ? Math.max(h, PLANET_RADIUS * level * terrain.params.landRelief) : h;
  };

  const startTick = options.startTick ?? DEFAULT_START_TICK;
  // Lighting, ocean and atmosphere (M1-09): one uniform set shared by the terrain and sky.
  const uniforms = createPlanetUniforms(PLANET_RADIUS, sunDirection(startTick));
  uniforms.setYearFraction(yearFraction(startTick));
  uniforms.quality.set(options.quality ?? 'low');
  // Fog of war (M4-01): camera, picking and marker follow the ground as drawn, flat where hidden,
  // so neither gives away the relief under the fog.
  const fog = createFogMap(uniforms);
  let fogView: FogView | null = null;
  const groundShare = (x: number, y: number, z: number): number =>
    1 - fogSink(fog.valueAt(x, y, z));
  const drawnSurfaceFn = (x: number, y: number, z: number): number => {
    const share = groundShare(x, y, z);
    return share > 0 ? surfaceFn(x, y, z) * share : 0;
  };

  /** The ground that hides what is behind it: a rise of a few metres hides no hut and no mark. */
  const sightGround = (x: number, y: number, z: number): number =>
    PLANET_RADIUS + drawnSurfaceFn(x, y, z) - (SIGHT_M / PLANET_RADIUS_M) * PLANET_RADIUS;

  // Ground view (M3-06): the camera keeps above the ground and water, and its target rides on it.
  orbit.setSurface(drawnSurfaceFn);

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pick = (clientX: number, clientY: number): SurfaceHit | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    const { origin: o, direction: d } = raycaster.ray;
    return raycastSurface(o.x, o.y, o.z, d.x, d.y, d.z, {
      radius: PLANET_RADIUS,
      maxHeight,
      heightFn: drawnSurfaceFn,
    });
  };

  const snapToSurface = (hit: SurfaceHit): SurfaceHit => {
    const r = PLANET_RADIUS + drawnSurfaceFn(hit.dirX, hit.dirY, hit.dirZ);
    return { ...hit, x: hit.dirX * r, y: hit.dirY * r, z: hit.dirZ * r };
  };

  const seen = createSurfaceSample();
  const pointing = createPointing({
    terrain: () =>
      !overlayOn && planet.object.visible && isPlanetTerrain(terrain) ? terrain : null,
    drawnAt: (x, y, z) => {
      const { uSeasonW, uRiverRise } = uniforms.values;
      const drawn = planet.surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, seen);
      return drawn ? drawnWaterKind(seen) : 'none';
    },
    isRevealed: (x, y, z) => isRevealedIn(fogView, x, y, z),
    snap: snapToSurface,
  });

  const onTap = options.onTap;
  /** The ground at a direction, as if a ray had hit it. */
  const hitAt = (at: Vec3): SurfaceHit => {
    const r = PLANET_RADIUS + drawnSurfaceFn(at.x, at.y, at.z);
    const [x, y, z] = [at.x * r, at.y * r, at.z * r];
    const t = Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z);
    return { t, x, y, z, dirX: at.x, dirY: at.y, dirZ: at.z };
  };
  /** Whether a person drawn at `at` is in sight: out of the fog and not behind a hill. */
  const isPersonSeen = ({ x, y, z }: Vec3, from: Vec3): boolean =>
    isRevealedIn(fogView, x, y, z) &&
    fogLife(fog.valueAt(x, y, z)) >= 0.5 &&
    isClearOfGround(from, camera.position, {
      radius: PLANET_RADIUS,
      maxHeight,
      heightFn: drawnSurfaceFn,
    });
  const tap = (clientX: number, clientY: number): void => {
    let hit = pick(clientX, clientY);
    const rect = canvas.getBoundingClientRect();
    const [x, y] = [clientX - rect.left, clientY - rect.top];
    const animals = wildlife.pick(x, y, hit?.t, (dx, dy, dz) => isRevealedIn(fogView, dx, dy, dz));
    const sign = effigies.signNear(x, y);
    const size = { camera, width: rect.width, height: rect.height };
    const near = people.pick(x, y, size, isPersonSeen);
    const isMeant = meansPerson(
      near?.px ?? null,
      sign?.px ?? null,
      animals?.px ?? null,
      CAMP_TAP_PX,
      near?.onSign,
    );
    const person = near && isMeant ? entityId(near.id) : null;
    const story = near && isMeant ? near.story : null;
    if (sign && meansSettlement(sign.px, animals?.px ?? null, CAMP_TAP_PX, FINGER_PX)) {
      onTap?.(hitAt(sign.home), null, person, story);
      return;
    }
    if (!animals) {
      onTap?.(pointing.tap(hit), null, person, story);
      return;
    }
    // An animal is tapped where it stands.
    const at = hit ? null : wildlife.positionOf(animals.id);
    if (at) hit = hitAt(at);
    onTap?.(hit, animals.id, person, story);
  };
  let aimed: { readonly from: readonly number[]; readonly at: SurfacePoint | null } | null = null;
  const aimAt = (clientX: number, clientY: number): SurfacePoint | null => {
    const hit = pick(clientX, clientY);
    const reachM = Math.max(AIM.leastM, AIM.ranges * orbit.altitudeRatio() * PLANET_RADIUS_M);
    const perM = PLANET_RADIUS / PLANET_RADIUS_M;
    const under = hit && { x: hit.dirX, y: hit.dirY, z: hit.dirZ };
    if (hit && hit.t <= reachM * perM) return under;
    // That way over the ground, from under the camera.
    const { direction } = raycaster.ray;
    const up = camera.position.clone().normalize();
    const on = direction.clone().addScaledVector(up, -direction.dot(up));
    if (on.lengthSq() === 0) return under;
    on.normalize();
    const p = new THREE.Vector3();
    for (let m = reachM; m > reachM * AIM.leastShare; m *= AIM.step) {
      const angle = m / PLANET_RADIUS_M;
      p.copy(up).multiplyScalar(Math.cos(angle)).addScaledVector(on, Math.sin(angle));
      if (!isRevealedIn(fogView, p.x, p.y, p.z)) continue;
      const { x, y, z } = p;
      p.multiplyScalar(sightGround(x, y, z) + 2 * SIGHT_M * perM);
      if (!isBehindGround(camera.position, p, sightGround)) return { x, y, z };
    }
    return under;
  };
  const personAt = (clientX: number, clientY: number): EntityId | null => {
    const rect = canvas.getBoundingClientRect();
    const [x, y] = [clientX - rect.left, clientY - rect.top];
    const size = { camera, width: rect.width, height: rect.height };
    const near = people.pick(x, y, size, isPersonSeen);
    if (!near) return null;
    const t = pick(clientX, clientY)?.t;
    const animals = wildlife.pick(x, y, t, (dx, dy, dz) => isRevealedIn(fogView, dx, dy, dz));
    const sign = effigies.signNear(x, y);
    return meansPerson(near.px, sign?.px ?? null, animals?.px ?? null, CAMP_TAP_PX, near.onSign)
      ? entityId(near.id)
      : null;
  };
  let inHand: NonNullable<PeopleFrame['inHand']> | null = null;
  const place = createWalkPose();
  /** Where a person is at the moment drawn, or null: gone, or under the fog. */
  const placeOf = (person: EntityId): Vec3 | null => {
    const w = whereabouts.find((x) => x.id === person);
    if (!w) return null;
    // As drawn: whoever talks stands a little behind where the sim has them.
    const at = people.placeOf(person, renderTick);
    if (!at) walkPose(w.walk, renderTick, place);
    const { x, y, z } = at ?? place;
    return isRevealedIn(fogView, x, y, z) ? { x, y, z } : null;
  };
  const clipMatrix = new THREE.Matrix4();
  const screenPlace = newScreenPlace();
  /** Where the point `overM` metres over the ground at a direction is on the screen. */
  const onScreen = (at: Vec3, overM: number): ScreenPlace => {
    const { pitch, yaw } = orbit.state;
    const lift = (overM * PLANET_RADIUS) / PLANET_RADIUS_M;
    clipMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    return toScreen(
      at,
      PLANET_RADIUS + drawnSurfaceFn(at.x, at.y, at.z) + lift,
      {
        position: camera.position,
        world: camera.matrixWorld.elements,
        clip: clipMatrix.elements,
        lookAt: latLonToVec3(pitch, yaw),
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        ground: sightGround,
      },
      screenPlace,
    );
  };
  let followed: EntityId | null = null;
  let powerUse: PowerUse | null = null;
  const input = attachOrbitInput(canvas, orbit, {
    placeAt: (x, y) => {
      const hit = pick(x, y);
      return hit && { x: hit.dirX, y: hit.dirY, z: hit.dirZ };
    },
    onIntent: (intent) => {
      if (intent.type === 'tap' && powerUse) {
        const { hit, onWater } = pointing.hold(pick(intent.x, intent.y));
        options.onPlace?.(hit, intent.x, intent.y, onWater);
      } else if (intent.type === 'tap' && onTap) tap(intent.x, intent.y);
      if (intent.type === 'doubleTap' || intent.type === 'slideZoom') options.onSecondTap?.();
      if (intent.type === 'holdMove') options.onHoldMove?.(intent.x, intent.y, intent.t);
      if (intent.type === 'holdEnd') options.onHoldEnd?.(intent.t, intent.isLift);
      if (intent.type === 'hold') {
        const { hit, onWater } = pointing.hold(pick(intent.x, intent.y));
        if (options.onHold?.(hit, intent.x, intent.y, onWater)) input.controller.tracker.keepHold();
      }
    },
  });

  // Quadtree LOD (M1-06) with chunks built in a worker pool (M1-07); the main thread only uploads.
  let planetView: PlanetView | null = null;
  const workers = options.chunkWorkers ?? parseChunkWorkers(window.location.search);
  const builder = createTerrainChunkBuilder(
    { seed, radius: PLANET_RADIUS, resolution: LOD_CHUNK_RESOLUTION },
    {
      terrain: baseTerrain,
      planetGrid: () => planetView?.grid ?? null,
      ...(workers !== undefined ? { workers } : {}),
    },
  );
  // Vegetation (M3-05): plant instances of the chunks drawn whole near the camera.
  const vegetation = createVegetationLayer({
    radius: PLANET_RADIUS,
    uniforms,
    groundAt(x, y, z) {
      const { uSeasonW, uRiverRise } = uniforms.values;
      return planet.surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, seen)
        ? seen.r
        : PLANET_RADIUS + drawnSurfaceFn(x, y, z);
    },
  });
  const planet = createPlanetLod({
    radius: PLANET_RADIUS,
    maxHeight,
    minHeight,
    heightFn,
    colorFn: baseTerrain.colorAt,
    builder,
    material: createTerrainMaterial(uniforms),
    plantMaterial: createTerrainMaterial(uniforms, true),
    onChunk: {
      created: (key, data, mesh) => vegetation.chunkCreated(key, data, mesh),
      disposed: (key, mesh) => vegetation.chunkDisposed(key, mesh),
    },
  });
  planet.object.visible = false;
  uniforms.setReveal(0);
  scene.add(planet.object);
  vegetation.object.visible = false;
  scene.add(vegetation.object);
  vegetation.compileAll(() => renderer.compile(vegetation.object, camera, scene));
  let vegetationStats: VegetationStats | null = null;
  let overlayOn = false;
  /** The overlay shows wildlife: group markers stay on over it (M3-08). */
  let wildlifeOverlayOn = false;
  // Wildlife (M3-08): animals near the camera, a dot per group from afar.
  const wildlife = createWildlifeLayer({
    radius: PLANET_RADIUS,
    uniforms,
    surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
    surfaceHeight: surfaceFn,
  });
  scene.add(wildlife.object);
  // Compiled at the start; the rest of the warm-up runs in slices while the chunks load.
  if (options.wildlife !== false) renderer.compile(wildlife.object, camera, scene);
  let wildlifeWarm = options.wildlife === false;
  let wildlifeView: WildlifeView | null = null;
  // Ambient life (M3-16): insects, small fish, leaves and passing birds right around the camera.
  const ambient =
    options.ambient === false
      ? null
      : createAmbientLayer({
          radius: PLANET_RADIUS,
          seed,
          uniforms,
          surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
          surfaceHeight: surfaceFn,
        });
  let ambientWarm = false;
  /** Sun and weather at the view centre, written by `updateWeather`. */
  const moment = { sun: 1, precipitationMm: 0, snow: 0, windMps: 3, airC: 15 };
  const wind = new THREE.Vector3();
  let ambientTick = -1;
  if (ambient) {
    scene.add(ambient.object);
    renderer.compile(ambient.object, camera, scene);
  }
  const updateAmbient = (dt: number): void => {
    if (!ambient) return;
    if (!ambientWarm) {
      if (!revealWantsChunks(reveal)) return;
      ambientWarm = ambient.warmUp(camera.position, (object, from) =>
        renderer.render(object, from),
      );
      return;
    }
    const { pitch, yaw } = orbit.state;
    const sun = uniforms.values.uSunDir.value;
    const cl = Math.cos(pitch);
    moment.sun = cl * Math.sin(yaw) * sun.x + Math.sin(pitch) * sun.y + cl * Math.cos(yaw) * sun.z;
    ambient.update({
      camera,
      height: canvas.clientHeight,
      rangeM: orbit.altitudeRatio() * PLANET_RADIUS_M,
      dt,
      paused: renderTick === ambientTick,
      yearFraction: yearFraction(renderTick),
      moment,
      wind,
      show: planet.object.visible && uniforms.values.uReveal.value >= 1 && !overlayOn,
    });
    ambientTick = renderTick;
  };
  // Huts, stores and fires (M5-05).
  const buildings = createBuildingLayer({
    radius: PLANET_RADIUS,
    uniforms,
    surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
    surfaceHeight: surfaceFn,
  });
  scene.add(buildings.object);
  renderer.compile(buildings.object, camera, scene);
  // The people (M5-04), after the effigies and before the animals.
  const people = createPeopleLayer({
    radius: PLANET_RADIUS,
    uniforms,
    surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
    surfaceHeight: surfaceFn,
    lifeAt: (x, y, z) => fogLife(fog.valueAt(x, y, z)),
  });
  scene.add(people.object);
  renderer.compile(people.object, camera, scene);
  let peopleView: People = NO_PEOPLE;
  let whereabouts: readonly Whereabouts[] = [];
  const peopleShown = (): boolean =>
    planet.object.visible && uniforms.values.uReveal.value >= 1 && !overlayOn;
  const updatePeople = (dt: number, usedTriangles: number): void => {
    people.update({
      camera,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      people: peopleView,
      whereabouts,
      inHand,
      renderTick,
      dt: Math.min(dt, 0.25),
      budget: FRAME_TRIANGLE_BUDGET - VEGETATION_TRIANGLE_RESERVE - usedTriangles,
      show: peopleShown(),
    });
  };
  const updateWildlife = (dt: number, now: number, terrainTriangles: number): void => {
    if (!wildlifeWarm) {
      // The frame's own picture is drawn over the warm-up's.
      const draw = (object: THREE.Object3D, from: THREE.Camera): void =>
        renderer.render(object, from);
      if (revealWantsChunks(reveal)) wildlifeWarm = wildlife.warmUp(camera.position, draw);
      return;
    }
    const on = planet.object.visible && uniforms.values.uReveal.value >= 1;
    wildlife.update({
      camera,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      view: wildlifeView,
      renderTick,
      nowS: now / 1000,
      dt: Math.min(dt, 0.25),
      people: people.places,
      budget: wildlifeBudget(FRAME_TRIANGLE_BUDGET, VEGETATION_TRIANGLE_RESERVE, terrainTriangles),
      ground: orbit.groundBlend(),
      show: !on ? 'none' : !overlayOn ? 'all' : wildlifeOverlayOn ? 'dots' : 'none',
    });
  };
  const noPlants: ReadonlySet<string> = new Set();
  const updateVegetation = (now: number, usedTriangles: number): void => {
    const on = planet.object.visible && uniforms.values.uReveal.value >= 1 && !overlayOn;
    vegetation.object.visible = on;
    if (!on) {
      vegetationStats = null;
      planet.setPlantChunks(noPlants);
      return;
    }
    vegetation.setGround(orbit.groundBlend());
    vegetationStats = vegetation.update(camera, planet.drawnKeys, usedTriangles, now / 1000);
    planet.setPlantChunks(vegetation.treeChunks);
    uniforms.values.uPlantFade.value.copy(vegetation.treeFade);
  };
  const sky = createSkyMesh(uniforms);
  scene.add(sky);

  // Weather (M2-10): cloud shell quad and the near-surface rain/snow pass (2 draw calls at most).
  const clouds = createCloudLayer(uniforms);
  scene.add(clouds.mesh);
  const precipitation = createPrecipitationEffect();
  scene.add(precipitation.mesh);
  // Showers, bolts and the ground they blacken (M5-37), 1 draw call.
  const skyMiracles = createSkyMiracleLayer({
    radius: PLANET_RADIUS,
    uniforms,
    surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
    surfaceHeight: surfaceFn,
    flash: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.25 : 1,
  });
  scene.add(skyMiracles.object);
  renderer.compile(skyMiracles.object, camera, scene);
  const openingSky = createOpeningSky();
  let weatherView: WeatherView | null = null;
  let renderTick = startTick;
  let precipTime = 0;
  /** It is cold enough for snow where the camera looks. */
  let snowHere = false;
  let precipTick = startTick;
  const updateWeather = (dt: number, now: number): void => {
    openingSky.update(now);
    const view = weatherView;
    if (view) {
      clouds.setClearing(openingSky.clearing);
      clouds.update(camera, displayBlend(view, renderTick), now / 1000);
    }
    const dist = camera.position.length() / PLANET_RADIUS;
    const vis = precipitationVisibility(dist);
    let intensity = 0;
    let snow = false;
    let cosSun = 1;
    if (view && vis > 0) {
      const { pitch, yaw } = orbit.state;
      const d = latLonToVec3(pitch, yaw);
      const w = clearedWeather(
        sampleWeather(view, d.x, d.y, d.z, renderTick, terrain.elevationAt(d.x, d.y, d.z)),
        openingSky.clearing,
      );
      // The rain falls at the camera: none of it over hidden ground (M4-01).
      intensity =
        precipitationIntensity(w.precipitation) * vis * fogLife(fog.valueAt(d.x, d.y, d.z));
      snow = w.snow;
      snowHere = snow;
      // Wind at the view centre sways the plants (M3-05): east / north to world space.
      const cl = Math.cos(pitch);
      const sl = Math.sin(pitch);
      const co = Math.cos(yaw);
      const so = Math.sin(yaw);
      wind.set(
        w.windEast * co - w.windNorth * sl * so,
        w.windNorth * cl,
        -w.windEast * so - w.windNorth * sl * co,
      );
      vegetation.setWind(wind.x, wind.y, wind.z);
      moment.precipitationMm = w.precipitation;
      moment.snow = w.snow && w.precipitation > VISIBLE_PRECIP_MM ? 1 : 0;
      moment.windMps = wind.length();
      moment.airC = w.temperature;
      const sun = uniforms.values.uSunDir.value;
      cosSun = d.x * sun.x + d.y * sun.y + d.z * sun.z;
    }
    // Streaks move while the world time moves (frozen when paused).
    if (renderTick !== precipTick) precipTime += Math.min(dt, 0.25);
    precipTick = renderTick;
    // A shower of the god falls where it is, not where the camera looks (M5-37).
    const shower = SHOWER_INTENSITY * skyMiracles.rainAt(camera.position);
    if (shower > intensity) {
      intensity = shower;
      snow = snowHere;
      const { x, y, z } = camera.position;
      const sun = uniforms.values.uSunDir.value;
      cosSun = (x * sun.x + y * sun.y + z * sun.z) / Math.hypot(x, y, z);
      moment.precipitationMm = Math.max(moment.precipitationMm, SHOWER_MM);
      moment.snow = snow ? 1 : 0;
    }
    const flash = uniforms.values.uFlash.value;
    precipitation.update(intensity, snow, cosSun, camera.aspect, precipTime, flash);
  };

  const marker = createSurfaceMarker();
  scene.add(marker.object);
  // The god's effigies (M4-02): statues and beacons, 2 draw calls.
  const effigies = createEffigyLayer({
    radius: PLANET_RADIUS,
    uniforms,
    surfaceHeight: surfaceFn,
    groundShare,
  });
  scene.add(effigies.object);
  renderer.compile(effigies.object, camera, scene);
  // Close-up shadows (M3-32), quality `high` only: one more pass, and blobs on the ground.
  const shadows = createShadowLayer({
    radius: PLANET_RADIUS,
    uniforms,
    casters: () =>
      [effigies, buildings, people, wildlife, vegetation].flatMap((layer) => layer.casters),
  });
  scene.add(shadows.object);
  shadows.compile(renderer, camera);
  let effigiesShown: readonly Effigy[] = [];
  let layoutsShown: readonly VillageLayout[] = [];
  /** Tells the animals what stands in their way (M5-68). */
  const updateFeet = (): void => {
    wildlife.setFeet([
      ...effigiesShown.map(({ position }) => ({ at: position, radiusM: STATUE_WIDE_M })),
      ...layoutsShown.flatMap(({ fire, fireRadiusM, store, huts }) => [
        { at: fire, radiusM: fireRadiusM },
        ...(store ? [store] : []),
        ...huts,
      ]),
    ]);
  };
  let homesShown: readonly Vec3[] = [];
  let scorchesShown: readonly Scorch[] = [];
  const clearPlants = (): void =>
    vegetation.setClearings([
      ...effigiesShown.map((e) => effigyClearing(e.position)),
      ...homesShown.map(villageClearing),
      // What stood there is burnt; it grows back.
      ...scorchesShown.map(({ at }) => ({ at, radiusM: SCORCH_M * 0.7 })),
    ]);
  const brush = createBrushRing(PLANET_RADIUS, drawnSurfaceFn, uniforms.values);
  scene.add(brush.object);
  let editsShown: readonly TerrainEdit[] = [];

  // What the chunk builders already hold (fields cross to the workers once).
  let sentGridN: number | null = null;
  const sentFields = new Set<string>();
  /** Adds the grid size and the named fields the builders do not hold yet to `update`. */
  const withPlanetData = (
    update: ChunkWorkerSharedData,
    view: PlanetView,
    names: readonly string[],
  ): ChunkWorkerSharedData => {
    const all = view.data.fields as unknown as Record<string, PlanetFieldArray | undefined>;
    let out = update;
    if (sentGridN !== view.data.gridN) {
      out = { ...out, planetGridN: view.data.gridN };
      sentGridN = view.data.gridN;
    }
    const fields: Record<string, PlanetFieldArray> = {};
    let any = false;
    for (const name of names) {
      const field = all[name];
      if (!field || sentFields.has(name)) continue;
      fields[name] = field;
      sentFields.add(name);
      any = true;
    }
    return any ? { ...out, fields } : out;
  };
  // Vector overlay arrows (M3-03), one draw call; built over frames in the frame loop (M3-23).
  // Left visible and empty until `setPlanet` hides it: three.js then prepares its line shader while
  // the planet loads, not in the frame that first shows an overlay with arrows.
  const arrows = createVectorArrows(undefined, uniforms);
  scene.add(arrows.object);
  /** What the arrows show (field pair and options), null = nothing yet. */
  let arrowsKey: string | null = null;
  let arrowsOverlay: OverlaySpec | null = null;
  const setArrows = (overlay: OverlaySpec | null): void => {
    arrowsOverlay = overlay;
    const vec = overlay?.vectors;
    const view = planetView;
    const fields = view?.data.fields as unknown as
      Record<string, PlanetFieldArray | undefined> | undefined;
    const e = vec && fields ? fields[vec.east] : undefined;
    const n = vec && fields ? fields[vec.north] : undefined;
    if (!vec || !view || !(e instanceof Float32Array) || !(n instanceof Float32Array)) {
      arrows.object.visible = false;
      // Hidden mid-build it may still hold the arrows of the overlay before: start over next time.
      if (arrows.building) arrowsKey = null;
      return;
    }
    const key = `${vec.east}|${vec.north}|${vec.minSpeed ?? ''}|${vec.refSpeed ?? ''}|${vec.overLand ?? ''}`;
    if (arrowsKey !== key) {
      const options = {
        ...(vec.minSpeed !== undefined ? { minSpeed: vec.minSpeed } : {}),
        ...(vec.refSpeed !== undefined ? { refSpeed: vec.refSpeed } : {}),
        ...(vec.overLand === true
          ? {
              lift: {
                field: view.data.fields.elevation,
                // Cell-mean elevation: 1.25 x the relief clears most local detail.
                scale: 1.25 * PLANET_RADIUS * terrain.params.landRelief,
              },
            }
          : {}),
      };
      // The previous overlay's arrows stay for the few frames the new ones take.
      arrows.setSource({ grid: view.grid, east: e, north: n, options }, arrows.object.visible);
      arrowsKey = key;
    }
    arrows.object.visible = true;
  };
  const setOverlay = (overlay: OverlaySpec | null, live?: Float32Array | null): void => {
    setArrows(overlay);
    let update: ChunkWorkerSharedData = { overlay };
    if (overlay?.field !== undefined && live && planetView) {
      // Values from the sim (M3-07) change, so they are sent every time.
      update = { ...withPlanetData(update, planetView, []), fields: { [overlay.field]: live } };
    } else if (overlay?.source === 'field' && overlay.field !== undefined) {
      const view = planetView;
      const field = view
        ? (view.data.fields as unknown as Record<string, PlanetFieldArray | undefined>)[
            overlay.field
          ]
        : undefined;
      if (!view || !field) {
        console.warn(`[overlay] no planet data for '${overlay.field}' yet`);
        return;
      }
      update = withPlanetData(update, view, [overlay.field]);
    }
    builder.configure(update);
    uniforms.setOverlay(overlay !== null);
    overlayOn = overlay !== null;
    wildlifeOverlayOn = Boolean(overlay && live) && overlay?.id !== FISH_OVERLAY_ID;
    planet.invalidate();
  };

  const resize = (): void => {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    // Keep the horizontal field of view at least BASE_FOV on portrait screens so the planet fits.
    camera.fov =
      camera.aspect >= 1
        ? BASE_FOV
        : THREE.MathUtils.radToDeg(
            2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) / camera.aspect),
          );
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();
  const halfView = (): { tanX: number; tanY: number } => {
    const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    return { tanX: tanY * camera.aspect, tanY };
  };

  const onFrame = options.onFrame;
  const beforeFrame = options.beforeFrame;
  const clock = new FrameClock();
  let revealStarted: number | null = null;
  let revealTold = false;
  renderer.setAnimationLoop((time) => {
    // Whatever moves goes by the time of the picture (M5-64); work and holds by the clock on the wall.
    const now = performance.now();
    const dt = clock.step(time);
    uniforms.setWaveTime(time / 1000);
    fog.update(time);
    if (beforeFrame) beforeFrame(dt);
    input.update(dt, now);
    orbit.update(dt);
    // Ground view (M3-06): aerial haze and the ground sky, and the terrain's share of the budget.
    const range = orbit.altitudeRatio();
    uniforms.setGround(aerialWeight(range));
    if (revealWantsChunks(reveal)) {
      planet.update(camera, canvas.clientHeight, terrainLeafCap(orbit.groundBlend()));
      const r = updateReveal(reveal, now, planet.stats);
      planet.object.visible = r.amount > 0;
      uniforms.setReveal(r.amount);
      if (r.started) revealStarted = now;
      // `onReveal` takes the loading box away: not before the animals and insects are warmed up, but a slow
      // phone does not wait longer than this for it.
      if (revealStarted !== null && !revealTold && now - revealStarted > WARM_UP_WAIT_MS) {
        if (!wildlifeWarm) wildlife.stopWarmUp();
        if (!ambientWarm) ambient?.stopWarmUp();
        wildlifeWarm = ambientWarm = true;
      }
    }
    marker.update(camera);
    camera.updateMatrixWorld();
    // Budget split: terrain first, then the ambient life's fixed share, the effigies, the buildings,
    // the people's share, the animals, the plants.
    const terrainTriangles = planet.object.visible ? planet.visibleTriangles(camera) : 0;
    if (revealStarted !== null && !revealTold && wildlifeWarm && (ambientWarm || !ambient)) {
      revealTold = true;
      options.onReveal?.();
    }
    updateWeather(dt, time);
    // Reads the moment `updateWeather` took.
    updateAmbient(dt);
    const before = terrainTriangles + (ambient?.reservedTriangles ?? 0);
    const { sight, structureSight } = orbit;
    vegetation.setSight(sight, orbit.clearance * (PLANET_RADIUS_M / PLANET_RADIUS));
    effigies.update({
      camera,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      nowS: time / 1000,
      budget: FRAME_TRIANGLE_BUDGET - VEGETATION_TRIANGLE_RESERVE - before - PEOPLE_TRIANGLES,
      ...(peopleShown() && whereabouts.length > 0
        ? { campShare: (m: number) => campSignShare(m, focalPx(camera, canvas.clientHeight)) }
        : {}),
      show: planet.object.visible && uniforms.values.uReveal.value >= 1,
      sight: structureSight,
    });
    const built = before + effigies.triangles;
    buildings.update({
      camera,
      focal: focalPx(camera, canvas.clientHeight),
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      nowS: time / 1000,
      budget: FRAME_TRIANGLE_BUDGET - VEGETATION_TRIANGLE_RESERVE - built - PEOPLE_TRIANGLES,
      show: peopleShown(),
      sight: structureSight,
    });
    skyMiracles.update({
      camera,
      focal: focalPx(camera, canvas.clientHeight),
      renderTick,
      nowS: time / 1000,
      dt: Math.min(dt, 0.25),
      rainS: precipTime,
      snow: snowHere,
      show: peopleShown(),
    });
    updatePeople(dt, built + buildings.reservedTriangles);
    const used = built + buildings.reservedTriangles + people.reservedTriangles;
    updateWildlife(dt, time, used);
    updateVegetation(time, used + wildlife.reservedTriangles);
    // Last, from what all that is drawn leaves over: the shadows (M3-32).
    shadows.update({
      target: orbit.pose.target,
      rangeM: range * PLANET_RADIUS_M,
      show: peopleShown(),
      camera: camera.position,
      dt: Math.min(dt, 0.25),
      left: () =>
        shadowsLeft({
          budget: FRAME_TRIANGLE_BUDGET,
          reserve: VEGETATION_TRIANGLE_RESERVE,
          drawn: [
            terrainTriangles,
            ambient?.stats.triangles ?? 0,
            effigies.triangles,
            buildings.stats.triangles,
            people.stats.triangles,
            wildlife.stats.triangles,
            wildlife.stats.dotTriangles,
            vegetationStats?.planned ?? 0,
          ],
        }),
    });
    updateSkyCamera(uniforms, camera);
    if (arrows.object.visible) {
      arrows.setView(camera.position.length() / PLANET_RADIUS, camera.fov, canvas.clientHeight);
    }
    // The map of the shadows and the picture count as one frame.
    renderer.info.reset();
    shadows.render(renderer, camera);
    renderer.render(scene, camera);
    if (onFrame) onFrame(now, performance.now() - now);
  });

  return {
    get terrain() {
      return terrain;
    },
    pick,
    snapToSurface,
    setMarker: (hit) => marker.set(hit),
    setCameraSettings(settings) {
      input.controller.settings = settings;
      if (!settings.glide) input.controller.inertia.stop();
    },
    flyTo: ({ at: place, rangeM: distanceM, heading, spot }) => {
      let [at, rangeM] = [place, distanceM];
      if (place && distanceM !== undefined && spot) {
        const from = {
          ...{ rangeM: distanceM, tilt: autoTilt(distanceM / PLANET_RADIUS_M) },
          ...{ heading: heading ?? orbit.state.heading ?? 0, ...halfView() },
        };
        rangeM = distanceM / Math.max(1, depthAt(spot, from));
        from.rangeM = rangeM;
        from.tilt = autoTilt(rangeM / PLANET_RADIUS_M);
        at = lookBeside(place, spot, from);
      }
      input.controller.flyTo({
        ...(at ? { at } : {}),
        ...(rangeM !== undefined ? { range: (rangeM / PLANET_RADIUS_M) * PLANET_RADIUS } : {}),
        ...(heading !== undefined ? { heading } : {}),
      });
    },
    limitZoom: (rangeM, { atOnce = false, ...toward } = {}) =>
      input.controller.limitRange((rangeM / PLANET_RADIUS_M) * PLANET_RADIUS, toward, atOnce),
    get heading() {
      return orbit.state.heading ?? 0;
    },
    follow(person, spotOf) {
      input.controller.stopFollowing();
      followed = person;
      if (person === null) return;
      input.controller.follow(() => {
        const place = placeOf(person);
        const spot = place && spotOf?.();
        if (!spot) return place;
        const { state, radius } = orbit;
        return lookBeside(place, spot, {
          ...{ rangeM: orbit.altitudeRatio() * PLANET_RADIUS_M, tilt: tiltOf(state, radius) },
          ...{ heading: state.heading ?? 0, ...halfView() },
        });
      });
    },
    get followed() {
      return input.controller.following ? followed : null;
    },
    placeOf,
    canFollow: (person) => placeOf(person) !== null,
    locate(target) {
      const isPerson = typeof target === 'number';
      const at = isPerson ? placeOf(target) : target;
      return at && onScreen(at, isPerson ? HEAD_M + people.airOf(target) : 0);
    },
    get heldBack() {
      return orbit.heldBack;
    },
    setCamera(state) {
      input.controller.stop();
      orbit.state = { ...orbit.state, ...state };
    },
    get cameraState() {
      return orbit.state;
    },
    get press() {
      return input.controller.tracker.press(performance.now());
    },
    setEffigies(next) {
      if (next === effigiesShown) return;
      effigiesShown = next;
      effigies.setEffigies(next);
      updateFeet();
      clearPlants();
    },
    setHomes(next) {
      if (next.length === homesShown.length && next.every((h, i) => h === homesShown[i])) return;
      homesShown = next;
      effigies.setHomes(next);
      clearPlants();
    },
    setVillages(layouts, burns) {
      if (layouts !== layoutsShown) {
        layoutsShown = layouts;
        updateFeet();
      }
      buildings.setVillages(layouts);
      buildings.setBurning(burns);
    },
    setPeople(all, places) {
      peopleView = all;
      whereabouts = places;
    },
    setSkyMiracles(showers, scorches) {
      skyMiracles.setShowers(showers);
      if (scorches === scorchesShown) return;
      scorchesShown = scorches;
      skyMiracles.setScorches(scorches);
      buildings.setStruck(new Set(scorches.flatMap((s) => s.house ?? [])));
      clearPlants();
    },
    strikeLightning(at) {
      // Nobody sees what a storm does under the fog.
      if (fogLife(fog.valueAt(at.x, at.y, at.z)) > 0.5) skyMiracles.strike(at);
    },
    showTalk: (talk) => people.talked(talk),
    setPrayers: (prayers) => people.setPrayers(prayers),
    setEffigyMark: (mark) => effigies.setMark(mark),
    setTerrainEdits(edits) {
      if (edits === editsShown) return;
      const changed = changedEdits(editsShown, edits);
      editsShown = edits;
      if (isPlanetTerrain(terrain)) terrain.edits.set(edits);
      const affects = (id: ChunkId): boolean =>
        chunkTouchesEdits(id, LOD_CHUNK_RESOLUTION, changed);
      builder.setTerrainEdits(packTerrainEdits(edits), affects);
      planet.invalidate(affects);
      effigies.groundChanged();
    },
    get settled() {
      return planet.staleDrawn === 0;
    },
    setPowerUse(use) {
      powerUse = use;
      input.controller.tracker.holdDrags = use === 'stroke';
    },
    setBrush: (mark) => brush.set(mark),
    personAt,
    groundAt(clientX, clientY) {
      const { x, y, z } = camera.position;
      const q = camera.quaternion;
      const now = [clientX, clientY, x, y, z, q.x, q.y, q.z, q.w];
      if (!aimed || aimed.from.some((v, i) => v !== now[i])) {
        aimed = { from: now, at: aimAt(clientX, clientY) };
      }
      return aimed.at;
    },
    homeNear(clientX, clientY, px) {
      const rect = canvas.getBoundingClientRect();
      const [x, y] = [clientX - rect.left, clientY - rect.top];
      const sign = effigies.signNear(x, y);
      if (!sign || sign.px <= px) return sign?.home ?? null;
      const { isInSight, x: homeX, y: homeY } = onScreen(sign.home, 0);
      if (!isInSight || Math.abs(homeX - x) > px || y > homeY + px) return null;
      const isThere = Math.hypot(homeX - x, homeY - y) <= px;
      return isThere || (y < homeY && !pick(clientX, clientY)) ? sign.home : null;
    },
    treeAt(clientX, clientY) {
      if (!vegetation.object.visible) return null;
      const rect = canvas.getBoundingClientRect();
      const [x, y] = [clientX - rect.left, clientY - rect.top];
      if ((effigies.signNear(x, y)?.px ?? Infinity) <= 0) return null;
      const size = { camera, width: rect.width, height: rect.height };
      return vegetation.pickTree(
        x,
        y,
        size,
        (at, heightM) => isRevealedIn(fogView, at.x, at.y, at.z) && onScreen(at, heightM).isInSight,
      );
    },
    locateTree(tree) {
      const place = vegetation.treePlace(tree);
      return place && onScreen(place.at, place.overM);
    },
    setTrees: (trees) => vegetation.setTrees(trees),
    setTreeInHand: (held) => vegetation.setHeldTree(held),
    setInHand(held) {
      inHand = held;
    },
    panCamera(dx, dy, mostM) {
      const rect = canvas.getBoundingClientRect();
      const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
      const [a, b] = [pick(x, y), pick(x - dx, y - dy)];
      const metres =
        a && b
          ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * (PLANET_RADIUS_M / PLANET_RADIUS)
          : 0;
      const share = metres > mostM ? mostM / metres : 1;
      input.controller.pan(x, y, dx * share, dy * share);
    },
    setCameraStill(on) {
      input.controller.isStill = on;
    },
    setPlanet(view, detailData) {
      planetView = view;
      sentGridN = null;
      sentFields.clear();
      // Planet-aware terrain (M2-07): the planet worker's detail, registered so the sync builder
      // reuses it; derived here only as a fallback.
      const fields = view.data.fields as unknown as Record<string, PlanetFieldArray | undefined>;
      let detail: PlanetDetail | null;
      if (detailData) {
        detail = planetDetailFromData(view.grid, detailData, seed);
        primePlanetDetail(view.grid, fields, baseTerrain, seed, detail);
      } else {
        console.warn('[planet] no terrain detail from the worker; deriving it on the main thread');
        detail = planetDetailFor(view.grid, fields, baseTerrain, seed);
      }
      if (!detail) {
        console.warn('[planet] data lacks the terrain detail fields; keeping the noise terrain');
        revealNow(reveal, performance.now());
        return;
      }
      const planetTerrain = createPlanetTerrain(baseTerrain, detail);
      planetTerrain.edits.set(editsShown);
      terrain = planetTerrain;
      effigies.groundChanged();
      ambient?.setWorld(createWorld(view, { terrain }));
      // Seasonal vertex temperatures (M2-08): encoded by the planet worker, else here.
      const seasonTemperature = detail.seasonTemperature ?? encodeSeasons(view);
      const update = withPlanetData({ planetDetail: true, seasonTemperature }, view, [
        ...PLANET_DETAIL_FIELDS,
        ...CHUNK_VEGETATION_FIELDS,
      ]);
      // Season rain for the plants' dry-season foliage (M3-05; ~1 ms here, once per planet).
      const rain = seasonRainFor(view);
      builder.configure(
        rain
          ? { ...update, fields: { ...update.fields, [CHUNK_SEASON_RAIN_FIELD]: rain } }
          : update,
      );
      // The old planet's arrows are wrong here: nothing is drawn until this planet's are built.
      arrows.setSource(null);
      arrowsKey = null;
      setArrows(arrowsOverlay);
      planet.invalidate();
      revealPlanetSet(reveal, performance.now());
    },
    showTerrain() {
      revealNow(reveal, performance.now());
    },
    setOverlay,
    setSunDirection: (dir) => uniforms.setSunDirection(dir),
    setWeather(view) {
      weatherView = view;
      clouds.setView(view);
      if (!view) precipitation.update(0, false, 1, 1, 0);
    },
    setOpeningSky: (on) => openingSky.hold(on),
    get skyClearing() {
      return openingSky.clearing;
    },
    setWildlife(view) {
      wildlifeView = view;
    },
    setFog(view) {
      fogView = view;
      fog.setView(view);
      planet.setFogged(view !== null);
    },
    setQuality: (quality) => {
      uniforms.quality.set(quality);
      shadows.compile(renderer, camera);
    },
    setRiverRise: (metres) => uniforms.setRiverRise(metres),
    setTime(tick) {
      renderTick = tick;
      uniforms.setSunDirection(sunDirection(tick));
      uniforms.setYearFraction(yearFraction(tick));
    },
    get viewCenter() {
      const { pitch, yaw } = orbit.state;
      return { lat: pitch, lon: yaw };
    },
    debug: {
      get orbitState() {
        return orbit.state;
      },
      set orbitState(next: OrbitState) {
        input.controller.stop();
        orbit.state = next;
      },
      drawnChunkKeys: () => [...planet.drawnKeys],
      partialChunkKeys: () => [...planet.partialKeys],
      vegetation: () => vegetationStats,
      arrows: () => ({
        visible: arrows.object.visible,
        level: arrows.level,
        count: arrows.count,
        building: arrows.building,
      }),
      wildlife: () => wildlife.stats,
      herds: () => wildlife.shown(),
      ambient: () => ambient?.stats ?? null,
      fogUploads: () => fog.uploads,
      effigies: () => ({ ...effigies.stats, triangles: effigies.triangles }),
      people: () => ({ ...people.stats, shown: people.shown() }),
      buildings: () => ({ ...buildings.stats, shown: buildings.shown() }),
      skyMiracles: () => skyMiracles.stats,
      camera: () => ({
        position: [camera.position.x, camera.position.y, camera.position.z],
        tilt: orbit.pose.tilt,
        ground: orbit.pose.ground,
        clearanceM: (orbit.clearance / PLANET_RADIUS) * PLANET_RADIUS_M,
        near: camera.near,
        far: camera.far,
        leafCap: terrainLeafCap(orbit.groundBlend()),
      }),
    },
    get perf(): PlanetScenePerf {
      const { triangles, calls } = renderer.info.render;
      const pool =
        'stats' in builder ? (builder as { stats: WorkerChunkBuilderStats }).stats : null;
      return {
        triangles,
        drawCalls: calls,
        chunks: planet.stats,
        pool,
        vegetation: vegetationStats,
        shadows: shadows.stats,
        wildlife: wildlife.stats,
        ambient: ambient?.stats ?? null,
      };
    },
    dispose() {
      renderer.setAnimationLoop(null);
      window.removeEventListener('resize', resize);
      input.detach();
      planet.dispose();
      vegetation.dispose();
      wildlife.dispose();
      ambient?.dispose();
      sky.geometry.dispose();
      (sky.material as THREE.Material).dispose();
      marker.dispose();
      effigies.dispose();
      shadows.dispose();
      people.dispose();
      buildings.dispose();
      brush.dispose();
      arrows.dispose();
      clouds.dispose();
      precipitation.dispose();
      skyMiracles.dispose();
      fog.dispose();
      renderer.dispose();
    },
  };
}
