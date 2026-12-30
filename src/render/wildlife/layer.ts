/**
 * Wildlife rendering (M3-08): the herds, flocks and shoals of `SimView.wildlife` as instanced
 * low-poly animals near the camera and as small dots with a trail farther out, with a crossfade
 * between the two. Render only: it reads the view and never changes the sim. One instance pool per
 * body plan (quadruped, bird, fish) plus one for the dots: at most 4 draw calls. Animals draw
 * within a fixed triangle budget, nearest groups first; the vegetation gets what they leave. See
 * docs/ARCHITECTURE.md, "Wildlife rendering".
 */

import * as THREE from 'three';
import { hashToUnit } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { Tick } from '../../shared/types';
import type { Vec3 } from '../../shared/math';
import { HerdState } from '../../sim/wildlife/rest';
import { SPECIES, type SpeciesInfo } from '../../sim/wildlife/species';
import { hexToLinearRgb } from '../../world/biomes';
import {
  type SeasonWeights,
  type SurfaceSample,
  createSurfaceSample,
} from '../../world/chunkSurface';
import type { HeightFn } from '../../world/faceMesh';
import { coarseTable } from '../shadowShapes';
import { type ShadowCaster, drawnCaster } from '../shadows';
import { InstancePool, approach } from '../instancing';
import type { PlanetUniforms } from '../planetMaterials';
import { freshIceCover, seaIceCover } from '../seasons';
import { MEMBER_LUCK, type Place, formationRadius, memberLuck, memberPlace } from './formation';
import { type AnimalLook, BODY_PLANS, GUILD_MARKER_COLORS, drawnCount, looksFor } from './looks';
import {
  ANIMAL_ATTRIBUTES,
  MARKER_ATTRIBUTES,
  animalGeometry,
  createAnimalMaterial,
  createMarkerMaterial,
  markerGeometry,
} from './materials';
import { type MeshTable, animalHull, buildMeshTable, meshExtent } from './meshes';
import { type PickView, type Picked, addPickPoint, createPickPoints, pickNearest } from './pick';
import { FOOT, type Spot, stepAside } from './push';
import { type HerdTrack, HerdTracks, type HerdsView } from './tracks';

/** Most triangles the animals may draw (docs/ARCHITECTURE.md, "Performance budgets"). */
export const WILDLIFE_TRIANGLE_CAP = 14_000;
/**
 * The frame's triangles reserved for animals are handed to the vegetation in steps of this, so a
 * member more or less does not make plants come and go.
 */
const WILDLIFE_BUDGET_STEP = 1_000;
/** Triangles per marker; those of every group (`MAX_HERDS`) fit the frame's reserve. */
export const MARKER_TRIANGLES = 2;
/** Animals are drawn at least this many px long, by drawing them up to MAX_BOOST times larger. */
const MIN_ANIMAL_PX = 14;
const MAX_BOOST = 2.2;
/** Animals give way to a dot where they would be shorter than this (px)... */
const HANDOVER_PX = 5;
/** ...but always within the first and never beyond the second distance (m). */
const ANIMAL_RANGE_M: readonly [number, number] = [450, 1000];
/** Seconds of the crossfade between a dot and the animals. */
const HANDOVER_S = 0.7;
/** A group is drawn as animals only if the budget has room for this share of them. */
const MIN_SHARE = 0.3;
/** Lowest flight over the ground or water under a bird, m. */
export const BIRD_CLEARANCE_M = 12;
/** Water a fish needs, m. */
const FISH_DEPTH_M = 1;
/** Taps within this distance (CSS px) of an animal or dot select its group: a thumb. */
const PICK_TOLERANCE_PX = 24;

/** Group centres whose ground height is looked up again per frame (~2 us each). */
const GROUND_LOOKUPS = 12;
/** Members checked for a better place per frame: one in this many. */
const RECHECK = 8;
/** Members placed for the first time per frame (each may try several places), so none is slow. */
const NEW_MEMBERS = 10;
/** Updates per medium in the warm-up. */
const WARM_UP_FRAMES = 10;
/** Main-thread time (ms) the warm-up takes per frame before it leaves the rest for the next. */
const WARM_UP_SLICE_MS = 6;
/** How far toward the group's centre a member moves when its place is in water. */
const PULLS = [1, 0.7, 0.4, 0.15] as const;
const FLOOR_PROBES = 9;
/** Feet one group can meet at a time: the buildings first, then the people. */
const MAX_FEET = 96;
/** A person's, metres, and how near (m) a group must be for its animals to make way for people. */
const PERSON_FOOT_M = 0.7;
const PEOPLE_RANGE_M = 250;
/** Up to this time speed: faster, people are a blur that animals would only twitch at. */
const PEOPLE_SPEED = 6;
/** Body lengths kept between the middle of an animal and a foot, and the most metres of it. */
const MARGIN = 0.42;
const MAX_MARGIN_M = 3;
/** Speed (m/s at 1x) at which an animal steps aside at most, and goes back to its place. */
const ASIDE_MPS = 4;
const BACK_MPS = 1.2;
/** A group is not moved off the water to a place nearer than this (m) to a building. */
const SHIFT_CLEAR_M = 60;
/** Own time of the members while they rest: grazers go on picking, hunters lie still. */
const GRAZING_PACE = 0.6;
/** Share of the members that lie down: asleep, and of the hunters at rest. */
const LIE_ASLEEP = 0.85;
const LIE_RESTING = 0.6;
/** How far a lying body comes down, in lengths of its legs. */
const LIE_DOWN = 0.72;

/**
 * Per member: luck (4), facing a, b, slope a, b, pull, pull target, visibility, bank, steps aside
 * a, b (m), lying.
 */
const M_LUCK = 0;
const M_FACE = MEMBER_LUCK;
const M_SLOPE = M_FACE + 2;
const M_PULL = M_SLOPE + 2;
const M_VISIBLE = M_PULL + 2;
const M_BANK = M_VISIBLE + 1;
const M_ASIDE = M_BANK + 1;
const M_LIE = M_ASIDE + 2;
const M_STRIDE = M_LIE + 1;

/** Render state of a group next to its track. */
interface Stage {
  readonly track: HerdTrack;
  readonly look: AnimalLook;
  readonly pool: number;
  readonly row: number;
  /** 0 dot .. 1 animals. */
  near: number;
  /** Radius of the surface under the group (radii), NaN until looked up. */
  ground: number;
  /** Camera distance (m) this frame. */
  distance: number;
  phase: number;
  /** The members' own time (s): the animation clock at `pace`, 0 while they sleep. */
  clock: number;
  pace: number;
  /** Members drawn, easing toward what the size and the budget allow. */
  count: number;
  allowed: number;
  /** Moves a group whose centre is in water onto land (or a shoal into it), m along the axes. */
  shiftA: number;
  shiftB: number;
  shiftToA: number;
  shiftToB: number;
  members: Float32Array | null;
  ready: Uint8Array | null;
  /** Birds: ground heights around the flock (radii) and the flight level. */
  floors: Float64Array | null;
  level: number;
}

export interface WildlifeLayerStats {
  /** Groups shown (tracks), as animals and as dots. */
  readonly groups: number;
  readonly animalGroups: number;
  readonly dots: number;
  /** Animals drawn per pool (quadrupeds, birds, fish). */
  readonly animals: readonly [number, number, number];
  /** Triangles of the animals and of the dots. */
  readonly triangles: number;
  readonly dotTriangles: number;
  readonly drawCalls: number;
  readonly budget: number;
  readonly updateMs: number;
}

export interface WildlifeLayerOptions {
  readonly radius: number;
  readonly uniforms: PlanetUniforms;
  /** The drawn terrain under a direction (`PlanetLod.surfaceAt`). */
  readonly surfaceAt: (
    x: number,
    y: number,
    z: number,
    season: SeasonWeights,
    riverRise: number,
    out: SurfaceSample,
  ) => boolean;
  /** Height of the visible surface (land or water) over the radius, world units; ~2 us. */
  readonly surfaceHeight: HeightFn;
  readonly species?: readonly SpeciesInfo[];
}

/** Something animals do not walk through: the middle (unit direction) and radius of its foot. */
export interface Foot {
  readonly at: Vec3;
  readonly radiusM: number;
}

export interface WildlifeFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Viewport in CSS pixels. */
  readonly width: number;
  readonly height: number;
  readonly view: HerdsView | null;
  readonly renderTick: Tick;
  /**
   * Render clock and frame time, seconds of real time. Idle motion (heads, nibbling, tails, wing
   * beats, fins) follows it also while the world is paused, like the wind in the plants; where the
   * animals are does not.
   */
  readonly nowS: number;
  readonly dt: number;
  /** Triangles left for animals ({@link wildlifeBudget}). */
  readonly budget: number;
  /** Camera ground blend (0 orbit .. 1 ground view): the dots go. */
  readonly ground: number;
  /** `all`; `dots` = no animals (over a wildlife overlay); `none` = hidden, tracks keep going. */
  readonly show: 'all' | 'dots' | 'none';
  /** The people as drawn this frame: `count` unit directions, xyz interleaved (M5-68). */
  readonly people?: { readonly count: number; readonly at: Float64Array };
}

/** A group on screen, for debugging and tests. */
export interface ShownHerd {
  readonly id: number;
  readonly species: string;
  readonly size: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly near: number;
  readonly distanceM: number;
}

export interface WildlifeLayer {
  readonly object: THREE.Group;
  /** What of it throws shadows (M3-32). */
  readonly casters: readonly ShadowCaster[];
  /** Once per frame, after the camera and the terrain cover are up to date. */
  update(frame: WildlifeFrame): WildlifeLayerStats;
  /** Buildings and effigies (M5-68): animals go round them. Kept until the next call. */
  setFeet(feet: readonly Foot[]): void;
  readonly stats: WildlifeLayerStats;
  /** Triangles to take off the vegetation's budget this frame (rounded up). */
  readonly reservedTriangles: number;
  /**
   * The group drawn at a CSS pixel of the last frame, or null. `maxDistance`: distance (world
   * units) of the ground under the pixel; groups well behind it are not picked. `visible`: whether
   * a unit direction is out of the fog of war (M4-01); groups under it are not picked.
   */
  pick(
    x: number,
    y: number,
    maxDistance?: number,
    visible?: (x: number, y: number, z: number) => boolean,
  ): Picked | null;
  /** Displayed position of a group (unit direction), or null if it is not shown. */
  positionOf(id: number): { readonly x: number; readonly y: number; readonly z: number } | null;
  shown(): ShownHerd[];
  /**
   * While the planet loads: runs the layer on made-up groups of every kind and has `draw` put each
   * of its programs to use once (the picture is thrown away), then forgets them, so the first real
   * animals do not cost a slow frame. Works for ~{@link WARM_UP_SLICE_MS} per call; call it every
   * frame, instead of `update`, until it returns true. Between calls the made-up groups are neither
   * drawn nor in the counters, `pick` or `shown`. `at`: direction with terrain to do it at.
   */
  warmUp(at: THREE.Vector3, draw: (object: THREE.Object3D, camera: THREE.Camera) => void): boolean;
  /** Gives up a warm-up that takes too long; `update` may follow. */
  stopWarmUp(): void;
  dispose(): void;
}

/** Triangles animals may use: what terrain and reserve leave, at most the cap. */
export function wildlifeBudget(total: number, reserve: number, terrain: number): number {
  return Math.max(0, Math.min(WILDLIFE_TRIANGLE_CAP, total - reserve - terrain));
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * How well a member can be at a sampled place: 0 = never drawn there, 1 = fully. Continuous in
 * space, so animals fade at a shore instead of popping. Land animals: 0 in the sea and in drawn
 * lakes, rivers and river ribbons. Fish: 0 outside open water of their kind.
 */
export function placeQuality(medium: SpeciesInfo['medium'], s: SurfaceSample): number {
  switch (medium) {
    case 'air':
      return 1;
    case 'land': {
      const dry = Math.min(-s.seaDepthM, s.localDepthM === 0 ? Infinity : -s.localDepthM);
      return smooth(0.02, 0.3, dry) * (1 - smooth(0, 0.15, s.ribbon));
    }
    case 'sea': {
      if (s.localDepthM > 0) return 0;
      const ice = s.tempC === s.tempC ? seaIceCover(s.tempC) : 0;
      return smooth(FISH_DEPTH_M, 1.8, s.seaDepthM) * (1 - smooth(0.05, 0.4, ice));
    }
    case 'lake': {
      const ice = s.tempC === s.tempC ? freshIceCover(s.tempC, s.flow) : 0;
      return smooth(FISH_DEPTH_M, 1.8, s.localDepthM) * (1 - smooth(0.05, 0.4, ice));
    }
  }
}

const NO_STATS: WildlifeLayerStats = {
  groups: 0,
  animalGroups: 0,
  dots: 0,
  animals: [0, 0, 0],
  triangles: 0,
  dotTriangles: 0,
  drawCalls: 0,
  budget: 0,
  updateMs: 0,
};

export function createWildlifeLayer(options: WildlifeLayerOptions): WildlifeLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight } = options;
  const species = options.species ?? SPECIES;
  const M = PLANET_RADIUS_M;
  const looks = looksFor(species);
  const extents = looks.map((l) => meshExtent(l) * l.lengthM);
  const coats = looks.map((l) => {
    const base = hexToLinearRgb(l.colors.coat);
    // Colour factors per variant, relative to the coat in the mesh.
    return (l.colors.variants ?? [l.colors.coat]).map((hex) =>
      hexToLinearRgb(hex).map((v, i) => v / Math.max(base[i] as number, 0.004)),
    );
  });
  const markerColors = species.map((s) => hexToLinearRgb(GUILD_MARKER_COLORS[s.guild]));

  const group = new THREE.Group();
  group.name = 'wildlife';
  const time = { value: 0 };
  const halfViewport = { value: new THREE.Vector2(1, 1) };
  const tables: MeshTable[] = BODY_PLANS.map((plan) => buildMeshTable(plan, looks));
  const geometries = tables.map((t) => animalGeometry(t.vertexCount));
  const pools = tables.map(
    (table, i) =>
      new InstancePool({
        name: `wildlife-${table.plan}`,
        geometry: geometries[i] as THREE.BufferGeometry,
        material: createAnimalMaterial(table, uniforms, time),
        attributes: ANIMAL_ATTRIBUTES,
        capacity: 128,
      }),
  );
  // Fish swim under water, where nothing is lit so sharply.
  const casters = BODY_PLANS.flatMap((plan, i) =>
    plan === 'fish'
      ? []
      : drawnCaster(
          {
            name: `wildlife-${plan}-shadow`,
            from: [pools[i] as InstancePool],
            shape: () => {
              const table = coarseTable(tables[i] as MeshTable, animalHull(plan));
              return { geometry: animalGeometry(table.vertexCount), table };
            },
            material: (pools[i] as InstancePool).mesh.material as THREE.ShaderMaterial,
            attributes: ANIMAL_ATTRIBUTES,
            isShown: () => group.visible,
            blobM: (p, k) => (plan === 'bird' ? 0 : 0.35 * (p.array('iPos')[4 * k + 3] as number)),
          },
          radius,
        ),
  );
  const dotGeometry = markerGeometry();
  const dots = new InstancePool({
    name: 'wildlife-markers',
    geometry: dotGeometry,
    material: createMarkerMaterial(uniforms, halfViewport),
    attributes: MARKER_ATTRIBUTES,
    capacity: 512,
  });
  // After the sky, under the clouds.
  dots.mesh.renderOrder = 12;
  for (const p of [...pools, dots]) {
    p.mesh.visible = false;
    group.add(p.mesh);
  }

  let tracks = new HerdTracks();
  const stages: Stage[] = [];
  const stageOf = new Map<number, Stage>();
  const near: Stage[] = [];
  const sample = createSurfaceSample();
  const place: Place = { a: 0, b: 0, up: 0 };
  const later: Place = { a: 0, b: 0, up: 0 };
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const picks = createPickPoints();
  const pickView: {
    view: ArrayLike<number>;
    scaleX: number;
    scaleY: number;
    width: number;
    height: number;
  } = { view: new Float32Array(16), scaleX: 1, scaleY: 1, width: 1, height: 1 };
  let stats = NO_STATS;
  let reserved = 0;
  let frame = 0;
  let cursor = 0;
  let season: SeasonWeights = uniforms.values.uSeasonW.value;
  let rise = 0;

  /** Set while warming up: flat ground fit for this medium replaces the drawn one. */
  let pretend: SpeciesInfo['medium'] | null = null;
  const sampleAt = (x: number, y: number, z: number): boolean => {
    const drawn = surfaceAt(x, y, z, season, rise, sample);
    if (pretend === null) return drawn;
    sample.r = radius;
    sample.nx = x;
    sample.ny = y;
    sample.nz = z;
    sample.seaDepthM = pretend === 'sea' ? 10 : -10;
    sample.localDepthM = pretend === 'lake' ? 5 : 0;
    sample.ribbon = 0;
    sample.tempC = Number.NaN;
    return true;
  };

  const createStage = (track: HerdTrack): Stage => {
    const look = looks[track.species] as AnimalLook;
    const pool = BODY_PLANS.indexOf(look.shape.plan);
    return {
      track,
      look,
      pool,
      row: (tables[pool] as MeshTable).rowOf[track.species] as number,
      near: Number.NaN,
      ground: Number.NaN,
      distance: Infinity,
      phase: 2 * Math.PI * hashToUnit(track.id, 7),
      clock: tracks.animation,
      pace: Number.NaN,
      count: Number.NaN,
      allowed: 0,
      shiftA: 0,
      shiftB: 0,
      shiftToA: 0,
      shiftToB: 0,
      members: null,
      ready: null,
      floors: null,
      level: Number.NaN,
    };
  };

  /** Keeps one stage per track, in track order. */
  const syncStages = (): void => {
    const { list } = tracks;
    for (let i = 0; i < list.length; i++) {
      const track = list[i] as HerdTrack;
      if (stages[i]?.track === track) continue;
      let s = stageOf.get(track.id);
      if (s?.track !== track) {
        s = createStage(track);
        stageOf.set(track.id, s);
      }
      stages[i] = s;
    }
    stages.length = list.length;
    if (stageOf.size > 2 * list.length + 64) {
      stageOf.clear();
      for (const s of stages) stageOf.set(s.track.id, s);
    }
  };

  const mediumOf = (s: Stage): SpeciesInfo['medium'] =>
    (species[s.track.species] as SpeciesInfo).medium;

  // Axes of the group being placed, and its centre.
  let ax = 0;
  let ay = 0;
  let az = 0;
  let bx = 0;
  let by = 0;
  let bz = 0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  /** Points (dx, dy, dz) at `a`, `b` metres from the centre of track `t`. */
  const locate = (t: HerdTrack, a: number, b: number): void => {
    const x = t.x + (ax * a + bx * b) / M;
    const y = t.y + (ay * a + by * b) / M;
    const z = t.z + (az * a + bz * b) / M;
    const l = Math.sqrt(x * x + y * y + z * z);
    dx = x / l;
    dy = y / l;
    dz = z / l;
  };
  const setAxes = (s: Stage): void => {
    const t = s.track;
    const vee = s.look.formation === 'vee';
    ax = vee ? t.fx : t.ex;
    ay = vee ? t.fy : t.ey;
    az = vee ? t.fz : t.ez;
    bx = ay * t.z - az * t.y;
    by = az * t.x - ax * t.z;
    bz = ax * t.y - ay * t.x;
  };
  const qualityAt = (medium: SpeciesInfo['medium']): number =>
    sampleAt(dx, dy, dz) ? placeQuality(medium, sample) : -1;

  /** Every foot, xyz and radius (m) interleaved; and those the group being drawn can meet. */
  let allFeet = new Float64Array(0);
  const feet = new Float64Array(FOOT * MAX_FEET);
  let feetCount = 0;
  const spot: Spot = { a: 0, b: 0 };
  /** Adds a foot to `feet` if it is within `reach` of the middle of the group. */
  const offerFoot = (
    t: HerdTrack,
    x: number,
    y: number,
    z: number,
    r: number,
    reach: number,
  ): void => {
    const px = (x - t.x) * M;
    const py = (y - t.y) * M;
    const pz = (z - t.z) * M;
    if (feetCount === MAX_FEET || px * px + py * py + pz * pz > (reach + r) ** 2) return;
    feet[FOOT * feetCount] = px * ax + py * ay + pz * az;
    feet[FOOT * feetCount + 1] = px * bx + py * by + pz * bz;
    feet[FOOT * feetCount + 2] = r;
    feetCount++;
  };
  const findFeet = (s: Stage, f: WildlifeFrame, reach: number): void => {
    const t = s.track;
    feetCount = 0;
    for (let i = 0; i < allFeet.length; i += 4) {
      const x = allFeet[i] as number;
      const y = allFeet[i + 1] as number;
      offerFoot(t, x, y, allFeet[i + 2] as number, allFeet[i + 3] as number, reach);
    }
    // The buildings have the last word in `stepAside`, so the people go before them.
    const buildings = feetCount;
    if (!f.people || s.distance > PEOPLE_RANGE_M || tracks.speed > PEOPLE_SPEED) return;
    const { count, at } = f.people;
    for (let i = 0; i < 3 * count; i += 3) {
      offerFoot(t, at[i] as number, at[i + 1] as number, at[i + 2] as number, PERSON_FOOT_M, reach);
    }
    for (let i = 0, j = feetCount - 1; i < buildings && j > i; i++, j--) {
      for (let k = 0; k < FOOT; k++) {
        const v = feet[FOOT * i + k] as number;
        feet[FOOT * i + k] = feet[FOOT * j + k] as number;
        feet[FOOT * j + k] = v;
      }
    }
  };
  /** Whether a point is too near to a building to move a group there. */
  const isBuilt = (): boolean => {
    for (let i = 0; i < allFeet.length; i += 4) {
      const x = dx - (allFeet[i] as number);
      const y = dy - (allFeet[i + 1] as number);
      const z = dz - (allFeet[i + 2] as number);
      const d2 = x * x + y * y + z * z;
      if (d2 < ((SHIFT_CLEAR_M + (allFeet[i + 3] as number)) / M) ** 2) return true;
    }
    return false;
  };

  /** Finds dry ground (or water, for fish) near a centre that has none. */
  const recentre = (s: Stage, medium: SpeciesInfo['medium']): void => {
    locate(s.track, 0, 0);
    if (qualityAt(medium) !== 0) {
      s.shiftToA = 0;
      s.shiftToB = 0;
      return;
    }
    locate(s.track, s.shiftToA, s.shiftToB);
    if ((s.shiftToA !== 0 || s.shiftToB !== 0) && qualityAt(medium) >= 0.99) return;
    for (const r of [18, 36, 60, 95, 140]) {
      for (let k = 0; k < 8; k++) {
        const a = r * Math.cos((k * Math.PI) / 4);
        const b = r * Math.sin((k * Math.PI) / 4);
        locate(s.track, a, b);
        if (qualityAt(medium) < 0.99 || (medium === 'land' && isBuilt())) continue;
        s.shiftToA = a;
        s.shiftToB = b;
        return;
      }
    }
  };

  /** Keeps the flight level of a flock above the ground around it, looking one place per frame. */
  const updateLevel = (s: Stage, dt: number): void => {
    const floors = (s.floors ??= new Float64Array(FLOOR_PROBES).fill(Number.NaN));
    const probe = (k: number): void => {
      const reach = k === 0 ? 0 : k % 2 === 0 ? 90 : 45;
      const angle = (2 * Math.PI * k) / (FLOOR_PROBES - 1);
      locate(s.track, reach * Math.cos(angle), reach * Math.sin(angle));
      floors[k] = 1 + surfaceHeight(dx, dy, dz) / radius;
    };
    if (floors[0] !== floors[0]) for (let k = 0; k < FLOOR_PROBES; k++) probe(k);
    else probe(frame % FLOOR_PROBES);
    let top = 0;
    for (let k = 0; k < FLOOR_PROBES; k++) top = Math.max(top, floors[k] as number);
    const to = top + s.look.altitudeM / M;
    s.level = approach(s.level, to, dt, to > s.level ? 0.6 : 2.5);
  };

  let camX = 0;
  let camY = 0;
  let camZ = 0;
  let animals = 0;
  let newLeft = 0;

  /** Places, animates and packs up to `room` members of a group; returns how many it drew. */
  const pack = (s: Stage, f: WildlifeFrame, room: number, focal: number): number => {
    const t = s.track;
    const { look } = s;
    const { dt } = f;
    const medium = mediumOf(s);
    const cap = look.maxDrawn;
    const members = (s.members ??= new Float32Array(cap * M_STRIDE));
    const ready = (s.ready ??= new Uint8Array(cap));
    setAxes(s);
    const bird = medium === 'air';
    const fish = medium === 'sea' || medium === 'lake';
    if (bird) updateLevel(s, dt);
    else if ((frame + t.id) % 24 === 0 || ready[0] === 0) recentre(s, medium);
    const first = ready[0] === 0;
    const shiftedA = s.shiftA;
    const shiftedB = s.shiftB;
    s.shiftA = first ? s.shiftToA : approach(s.shiftA, s.shiftToA, dt, 0.8);
    s.shiftB = first ? s.shiftToB : approach(s.shiftB, s.shiftToB, dt, 0.8);

    /** How far the whole group was moved this frame, off the water. */
    const swept = Math.hypot(s.shiftA - shiftedA, s.shiftB - shiftedB);

    const px = focal / Math.max(s.distance, 1);
    const boost = Math.min(
      MAX_BOOST,
      Math.max(1, MIN_ANIMAL_PX / ((extents[t.species] as number) * px)),
    );
    const size = look.lengthM * boost;
    // Larger animals stand farther apart. The places are scaled as a whole: in `memberPlace` the
    // spacing sets angular speeds, so changing it would send members round their circles.
    const spacing = look.spacing * look.lengthM;
    const spread = Math.sqrt(boost);
    // Herd velocity along the axes, m/s of real time.
    const va = (t.vx * ax + t.vy * ay + t.vz * az) * M;
    const vb = (t.vx * bx + t.vy * by + t.vz * bz) * M;
    const speed = Math.sqrt(va * va + vb * vb);
    const life = Math.min(1, tracks.rate);
    const { shape } = look;
    // Rest and sleep: the members' own time slows down and stops.
    const land = medium === 'land';
    const restless = shape.plan === 'quadruped' && shape.grazes;
    const still = !land || t.state === HerdState.Moving ? 1 : 0;
    const paceTo = still || (t.state === HerdState.Resting && restless ? GRAZING_PACE : 0);
    s.pace = s.pace === s.pace ? approach(s.pace, paceTo, tracks.paused ? 0 : dt, 1.2) : paceTo;
    const ownRate = tracks.rate * s.pace;
    s.clock += ownRate * dt;
    const lying =
      !land || speed > 0.1 || s.pace > 0.15
        ? 0
        : t.state === HerdState.Sleeping
          ? LIE_ASLEEP
          : t.state === HerdState.Resting
            ? LIE_RESTING
            : 0;
    feetCount = 0;
    if (land) {
      const reach = formationRadius(look.formation, cap, spacing) * spread;
      const shifted = Math.sqrt(s.shiftA * s.shiftA + s.shiftB * s.shiftB);
      findFeet(s, f, reach + shifted + 2 * MAX_MARGIN_M);
    }
    const margin = Math.min(MAX_MARGIN_M, MARGIN * size);
    const aside = (ASIDE_MPS * Math.max(1, tracks.speed) + 2 * speed) * dt;
    const back = tracks.paused ? 0 : (BACK_MPS * Math.max(1, tracks.rate) + 0.5 * speed) * dt;
    if (shape.plan === 'quadruped') {
      // One stride covers about twice the leg; never faster than a brisk trot, whatever the speed.
      const stride = 2.6 * shape.leg[0] * size;
      s.phase += 2 * Math.PI * dt * Math.min(1.9, (speed + 0.25 * ownRate) / stride);
    } else if (shape.plan === 'bird') {
      s.phase += 2 * Math.PI * dt * shape.beat * (0.55 + 0.45 * life);
    } else s.phase += 2 * Math.PI * dt * (0.35 + 0.75 * life);
    if (s.phase > 2e3 * Math.PI) s.phase -= 2e3 * Math.PI;

    const pool = pools[s.pool] as InstancePool;
    const tints = coats[t.species] as readonly number[][];
    const n = Math.min(cap, room, Math.ceil(s.count));
    const fadeAll = t.fade * smooth(0, 1, s.near);
    const turn = 1 - Math.exp(-dt / 0.35);
    let drawn = 0;
    for (let k = 0; k < n; k++) {
      const m = k * M_STRIDE;
      const fresh = ready[k] === 0;
      if (fresh) {
        if (newLeft === 0) continue;
        newLeft--;
        ready[k] = 1;
        memberLuck(t.id, k, members, m + M_LUCK);
        members[m + M_PULL] = 1;
        members[m + M_PULL + 1] = 1;
        members[m + M_VISIBLE] = 0;
        members[m + M_ASIDE] = 0;
        members[m + M_ASIDE + 1] = 0;
        members[m + M_LIE] = (members[m + M_LUCK] as number) < lying ? 1 : 0;
      }
      memberPlace(look.formation, k, spacing, members, m, s.clock, place);
      memberPlace(look.formation, k, spacing, members, m, s.clock + 0.1, later);
      // Own movement, m/s of animation time.
      const oa = (later.a - place.a) * 10 * spread;
      const ob = (later.b - place.b) * 10 * spread;
      place.a *= spread;
      place.b *= spread;
      if (bird) place.up *= spread;

      // The place, and whether it can be stood on (or swum in).
      let quality = 1;
      if (!bird && (fresh || (frame + k) % RECHECK === 0)) {
        let to = 1;
        const asideA = members[m + M_ASIDE] as number;
        const asideB = members[m + M_ASIDE + 1] as number;
        for (const pull of PULLS) {
          locate(t, s.shiftA + place.a * pull + asideA, s.shiftB + place.b * pull + asideB);
          const q = qualityAt(medium);
          if (q < 0) break;
          if (q < 0.9) continue;
          to = pull;
          break;
        }
        members[m + M_PULL + 1] = to;
        if (fresh) members[m + M_PULL] = to;
      }
      const pulled = members[m + M_PULL] as number;
      const pull = (members[m + M_PULL] = approach(
        members[m + M_PULL] as number,
        members[m + M_PULL + 1] as number,
        dt,
        0.7,
      ));
      const wantA = s.shiftA + place.a * pull;
      const wantB = s.shiftB + place.b * pull;
      // Aside for what is in the way: from where it was drawn, never faster than it could run, so
      // it goes round and does not jump. Its speed on that way (m/s of real time):
      let goA = 0;
      let goB = 0;
      const wasA = members[m + M_ASIDE] as number;
      const wasB = members[m + M_ASIDE + 1] as number;
      if (feetCount > 0 || wasA !== 0 || wasB !== 0) {
        const off = Math.sqrt(wasA * wasA + wasB * wasB);
        const left = off > back ? 1 - back / off : 0;
        const fromA = wantA + wasA * left;
        const fromB = wantB + wasB * left;
        spot.a = fromA;
        spot.b = fromB;
        const side = (members[m + M_LUCK + 1] as number) < 0.5 ? 1 : -1;
        stepAside(spot, feet, feetCount, margin, wantA, wantB, side);
        const ma = spot.a - fromA;
        const mb = spot.b - fromB;
        const far = Math.sqrt(ma * ma + mb * mb);
        // Whoever is swept off the water goes round as fast.
        const most =
          aside +
          swept +
          Math.abs(pull - pulled) * Math.sqrt(place.a * place.a + place.b * place.b);
        const share = fresh || far <= most ? 1 : most / far;
        const isA = fromA + ma * share - wantA;
        const isB = fromB + mb * share - wantB;
        members[m + M_ASIDE] = isA;
        members[m + M_ASIDE + 1] = isB;
        if (!fresh && dt > 0) {
          goA = (isA - wasA) / dt;
          goB = (isB - wasB) / dt;
        }
      }
      locate(
        t,
        wantA + (members[m + M_ASIDE] as number),
        wantB + (members[m + M_ASIDE + 1] as number),
      );
      const onScreen = sampleAt(dx, dy, dz);
      if (!onScreen && !bird) continue;
      if (onScreen) quality = placeQuality(medium, sample);

      // Facing: the way it moves, turning smoothly; kept while paused.
      if (!tracks.paused || fresh) {
        const rate = Math.max(tracks.rate, 0.05);
        const own = fresh ? 1 : rate * s.pace;
        let wa = va + oa * own + goA;
        let wb = vb + ob * own + goB;
        if (fresh && speed < 0.05 && look.formation !== 'circle' && look.formation !== 'swarm') {
          wa += t.fx * ax + t.fy * ay + t.fz * az;
          wb += t.fx * bx + t.fy * by + t.fz * bz;
        }
        const l = Math.sqrt(wa * wa + wb * wb);
        if (l > 0.02) {
          wa /= l;
          wb /= l;
          const g = fresh ? 1 : turn;
          const fa = members[m + M_FACE] as number;
          const fb = members[m + M_FACE + 1] as number;
          // Sideways part of the turn: birds lean into it.
          const lean = fresh ? 0 : fa * wb - fb * wa;
          members[m + M_BANK] = approach(members[m + M_BANK] as number, lean, dt, 0.25);
          let na = fa + (wa - fa) * g;
          let nb = fb + (wb - fb) * g;
          const nl = Math.sqrt(na * na + nb * nb);
          if (nl > 0.05) {
            na /= nl;
            nb /= nl;
          } else {
            // About-turn: go round by the side instead of flipping over.
            na = -fb;
            nb = fa;
          }
          members[m + M_FACE] = na;
          members[m + M_FACE + 1] = nb;
        }
      }
      const fa = members[m + M_FACE] as number;
      const fb = members[m + M_FACE + 1] as number;

      // Fades in when first drawn (its group may be near already, just turned to), and out as it
      // comes too near the water (or, a fish, the shore) and is gone at once where
      // it may not be; never left half faded.
      const change = 2.5 * dt;
      const before = members[m + M_VISIBLE] as number;
      const visible =
        quality === 0 ? 0 : Math.min(1, Math.max(0, before + (quality > 0.4 ? change : -change)));
      members[m + M_VISIBLE] = visible;

      // Height, slope and water.
      let r: number;
      let slopeA = 0;
      let slopeB = 0;
      let depth = 0;
      if (bird) {
        r = s.level + place.up / M;
        if (onScreen) {
          const ground = Math.max(sample.r / radius, 1, sample.r / radius + sample.localDepthM / M);
          r = Math.max(r, ground + BIRD_CLEARANCE_M / M);
        }
      } else {
        r = sample.r / radius;
        if (fish) {
          const water = medium === 'lake' ? sample.localDepthM : sample.seaDepthM;
          depth = Math.min(0.35 + 0.9 * place.up, 0.45 * water);
          r += (water - depth) / M;
        } else {
          const lie = (members[m + M_LIE] = approach(
            members[m + M_LIE] as number,
            (members[m + M_LUCK] as number) < lying ? 1 : 0,
            tracks.paused ? 0 : dt,
            lying > 0 ? 0.9 : 0.35,
          ));
          if (shape.plan === 'quadruped') r -= (LIE_DOWN * lie * shape.leg[0] * size) / M;
          const up = Math.max(0.3, sample.nx * dx + sample.ny * dy + sample.nz * dz);
          const ga = -(sample.nx * ax + sample.ny * ay + sample.nz * az) / up;
          const gb = -(sample.nx * bx + sample.ny * by + sample.nz * bz) / up;
          const g = fresh ? 1 : 1 - Math.exp(-dt / 0.15);
          slopeA = members[m + M_SLOPE] =
            (members[m + M_SLOPE] as number) + (ga - (members[m + M_SLOPE] as number)) * g;
          slopeB = members[m + M_SLOPE + 1] =
            (members[m + M_SLOPE + 1] as number) + (gb - (members[m + M_SLOPE + 1] as number)) * g;
        }
      }
      const rx = (dx * r - camX) * M;
      const ry = (dy * r - camY) * M;
      const rz = (dz * r - camZ) * M;
      // The last member of a changing count, and animals right in front of the camera, fade.
      const eye = Math.sqrt(rx * rx + ry * ry + rz * rz);
      const fade = fadeAll * visible * Math.min(1, s.count - k) * smooth(1.2 * size, 3 * size, eye);
      if (fade <= 0.01) continue;

      const wa = va + oa * ownRate + goA;
      const wb = vb + ob * ownRate + goB;
      const walk = Math.sqrt(wa * wa + wb * wb);
      const l0 = members[m + M_LUCK] as number;
      const l1 = members[m + M_LUCK + 1] as number;
      const l3 = members[m + M_LUCK + 3] as number;
      let stride: number;
      let low = 0;
      const phase = s.phase + 2 * Math.PI * l0;
      if (shape.plan === 'quadruped') {
        stride = smooth(0.03, 0.7, walk) * (0.75 + 0.45 * smooth(1, 6, walk));
        if (shape.grazes) {
          const hungry = smooth(-0.3, 0.1, Math.sin(f.nowS * (0.12 + 0.1 * l1) + 6.3 * l3) + 0.35);
          low = hungry * (1 - smooth(0.25, 0.9, walk));
        }
        low *= 1 - (members[m + M_LIE] as number);
      } else if (shape.plan === 'bird') {
        const flap = Math.sin(f.nowS * (0.5 + 0.3 * l1) + 6.3 * l3) * 0.5 + 0.5;
        stride =
          (0.12 + 0.88 * smooth(shape.glide - 0.12, shape.glide + 0.12, flap)) * (0.6 + 0.4 * life);
      } else stride = 0.6 + 0.4 * life;

      const i = pool.reserve(1);
      const iPos = pool.array('iPos');
      iPos[4 * i] = rx;
      iPos[4 * i + 1] = ry;
      iPos[4 * i + 2] = rz;
      iPos[4 * i + 3] = size * (0.88 + 0.24 * l1);
      // Facing as a tangent at the member's own place.
      let hx = ax * fa + bx * fb;
      let hy = ay * fa + by * fb;
      let hz = az * fa + bz * fb;
      const h = hx * dx + hy * dy + hz * dz;
      hx -= h * dx;
      hy -= h * dy;
      hz -= h * dz;
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
      const iFacing = pool.array('iFacing');
      iFacing[4 * i] = hx / hl;
      iFacing[4 * i + 1] = hy / hl;
      iFacing[4 * i + 2] = hz / hl;
      iFacing[4 * i + 3] = fade;
      const iAnim = pool.array('iAnim');
      iAnim[4 * i] = phase;
      iAnim[4 * i + 1] = stride;
      iAnim[4 * i + 2] = low;
      iAnim[4 * i + 3] = depth;
      const tint = tints[Math.min(tints.length - 1, Math.floor(l3 * tints.length))] as number[];
      const iTint = pool.array('iTint');
      iTint[4 * i] = tint[0] as number;
      iTint[4 * i + 1] = tint[1] as number;
      iTint[4 * i + 2] = tint[2] as number;
      iTint[4 * i + 3] = s.row;
      const iTilt = pool.array('iTilt');
      const clampSlope = (v: number): number => Math.min(1, Math.max(-1, v));
      iTilt[4 * i] = clampSlope(slopeA * fa + slopeB * fb);
      iTilt[4 * i + 1] = clampSlope(slopeB * fa - slopeA * fb);
      iTilt[4 * i + 2] = bird
        ? Math.max(-0.8, Math.min(0.8, 1.6 * (members[m + M_BANK] as number)))
        : 0;
      iTilt[4 * i + 3] = l0;
      if (fade > 0.25) addPickPoint(picks, rx, ry, rz, 0.5 * size, t.id);
      drawn++;
    }
    // Members beyond the count start afresh when they come back.
    for (let k = Math.max(n, Math.ceil(s.count)); k < cap; k++) ready[k] = 0;
    return drawn;
  };

  /** Adds the dot of a group unless it is hidden; positions as for the animals. */
  const packDot = (s: Stage, alpha: number): boolean => {
    const t = s.track;
    if (alpha <= 0.01 || !(s.ground > 0)) return false;
    const r = s.ground;
    const rx = t.x * r - camX;
    const ry = t.y * r - camY;
    const rz = t.z * r - camZ;
    const l = Math.sqrt(rx * rx + ry * ry + rz * rz);
    // Gone toward the limb, never seen through the planet.
    const facing = -(rx * t.x + ry * t.y + rz * t.z) / l;
    const limb = smooth(0.04, 0.22, facing);
    if (limb <= 0.01) return false;
    const sun = uniforms.values.uSunDir.value;
    const day = 0.4 + 0.6 * smooth(-0.12, 0.2, sun.x * t.x + sun.y * t.y + sun.z * t.z);
    const half = 1.5 + 0.32 * Math.log2(1 + Math.max(0, t.size) / 4);
    const i = dots.reserve(1);
    const iPos = dots.array('iPos');
    iPos[4 * i] = rx * M;
    iPos[4 * i + 1] = ry * M;
    iPos[4 * i + 2] = rz * M;
    iPos[4 * i + 3] = half;
    const iTrail = dots.array('iTrail');
    iTrail[3 * i] = (t.bx - t.x) * r * M;
    iTrail[3 * i + 1] = (t.by - t.y) * r * M;
    iTrail[3 * i + 2] = (t.bz - t.z) * r * M;
    const rgb = markerColors[t.species] as readonly number[];
    const iColor = dots.array('iColor');
    iColor[4 * i] = (rgb[0] as number) * day;
    iColor[4 * i + 1] = (rgb[1] as number) * day;
    iColor[4 * i + 2] = (rgb[2] as number) * day;
    iColor[4 * i + 3] = alpha * limb;
    if (alpha * limb > 0.3) addPickPoint(picks, rx * M, ry * M, rz * M, 0, t.id);
    return true;
  };

  /** Fresh ground heights for groups without one, then for the rest in turn. */
  const lookUpGround = (): void => {
    const look = (s: Stage): void => {
      const { x, y, z } = s.track;
      s.ground = 1 + surfaceHeight(x, y, z) / radius;
    };
    let left = GROUND_LOOKUPS;
    for (const s of stages) {
      if (left === 0) return;
      if (s.ground === s.ground) continue;
      look(s);
      left--;
    }
    for (; left > 0 && stages.length > 0; left--) {
      cursor = (cursor + 1) % stages.length;
      look(stages[cursor] as Stage);
    }
  };

  const byDistance = (a: Stage, b: Stage): number => a.distance - b.distance;

  const update = (f: WildlifeFrame): WildlifeLayerStats => {
    const t0 = performance.now();
    frame++;
    time.value = f.nowS % 3600;
    tracks.update(f.view, f.renderTick, f.dt);
    const known = stages.length;
    syncStages();
    group.visible = f.show !== 'none' && stages.length > 0;
    picks.count = 0;
    if (!group.visible) {
      reserved = 0;
      stats = { ...NO_STATS, groups: stages.length, updateMs: performance.now() - t0 };
      return stats;
    }
    const { camera, dt } = f;
    season = uniforms.values.uSeasonW.value;
    rise = uniforms.values.uRiverRise.value;
    camX = camera.position.x / radius;
    camY = camera.position.y / radius;
    camZ = camera.position.z / radius;
    const projection = camera.projectionMatrix.elements;
    const focal = 0.5 * f.height * (projection[5] as number);
    halfViewport.value.set(0.5 * f.width, 0.5 * f.height);
    pickView.view = camera.matrixWorldInverse.elements;
    pickView.scaleX = projection[0] as number;
    pickView.scaleY = projection[5] as number;
    pickView.width = f.width;
    pickView.height = f.height;
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(matrix);
    // Not in a frame that takes over new groups: they still fade in.
    if (stages.length <= known || frame % 2 === 0) lookUpGround();

    near.length = 0;
    for (const s of stages) {
      const t = s.track;
      const r = s.ground > 0 ? s.ground : 1;
      const x = t.x * r - camX;
      const y = t.y * r - camY;
      const z = t.z * r - camZ;
      s.distance = Math.sqrt(x * x + y * y + z * z) * M;
      const reach = Math.min(
        ANIMAL_RANGE_M[1],
        Math.max(
          ANIMAL_RANGE_M[0],
          ((extents[t.species] as number) * MAX_BOOST * focal) / HANDOVER_PX,
        ),
      );
      const close = f.show === 'all' && s.distance < reach * (s.near > 0 ? 1 : 0.92);
      s.allowed = close ? 1 : 0;
      if (s.near !== s.near) s.near = close ? 1 : 0;
      if (close || s.near > 0) near.push(s);
    }
    near.sort(byDistance);

    for (const p of pools) p.begin();
    dots.begin();
    let left = f.show === 'all' ? f.budget : 0;
    newLeft = NEW_MEMBERS;
    let animalGroups = 0;
    const spacingRoom = Math.sqrt(MAX_BOOST);
    for (const s of near) {
      const t = s.track;
      const { look } = s;
      const tris = (pools[s.pool] as InstancePool).trianglesPerInstance;
      const reach =
        formationRadius(look.formation, look.maxDrawn, look.spacing * look.lengthM) * spacingRoom +
        look.altitudeM +
        200 * Number(s.shiftA !== 0 || s.shiftB !== 0);
      const r = s.ground > 0 ? s.ground : 1;
      sphere.center.set(t.x * r * radius, t.y * r * radius, t.z * r * radius);
      sphere.radius = ((reach + 10) / M) * radius;
      const inView = frustum.intersectsSphere(sphere);
      const want = Math.round(drawnCount(t.size, look.maxDrawn));
      const room = Math.floor(left / tris);
      // Out of view a group costs nothing and stays as it is.
      const fits = !inView || room >= MIN_SHARE * want;
      const to = s.allowed === 1 && fits ? 1 : 0;
      const step = dt / HANDOVER_S;
      s.near = to === 1 ? Math.min(1, s.near + step) : Math.max(0, s.near - step);
      // A group just seen for the first time waits a moment: taking over a snapshot and placing
      // its animals then fall into different frames.
      if (!t.gone && t.fade < 0.1) continue;
      if (!inView || s.near === 0) {
        if (s.near === 0 && s.ready) s.ready.fill(0);
        continue;
      }
      const members = Math.min(want, Math.max(1, room));
      s.count = approach(s.count, members, dt, 0.5);
      // Whole animals once it has settled.
      if (Math.abs(s.count - members) < 0.03) s.count = members;
      const n = pack(s, f, room, focal);
      left -= n * tris;
      if (n > 0) animalGroups++;
    }
    for (const p of pools) p.end();

    let shownDots = 0;
    const dotsLeft = 1 - smooth(0.55, 0.95, f.ground);
    if (dotsLeft > 0) {
      for (const s of stages) {
        if (packDot(s, s.track.fade * (1 - smooth(0, 1, s.near)) * dotsLeft * 0.9)) shownDots++;
      }
    }
    dots.end();

    animals = pools.reduce((sum, p) => sum + p.triangles, 0);
    reserved = Math.ceil(animals / WILDLIFE_BUDGET_STEP) * WILDLIFE_BUDGET_STEP;
    stats = {
      groups: stages.length,
      animalGroups,
      dots: shownDots,
      animals: [pools[0]?.count ?? 0, pools[1]?.count ?? 0, pools[2]?.count ?? 0],
      triangles: animals,
      dotTriangles: dots.triangles,
      drawCalls: [...pools, dots].filter((p) => p.mesh.visible).length,
      budget: f.budget,
      updateMs: performance.now() - t0,
    };
    return stats;
  };

  /** Nothing on screen, to pick or to count until the next `update`. */
  const conceal = (): void => {
    group.visible = false;
    picks.count = 0;
    stats = NO_STATS;
    reserved = 0;
  };

  /** Forgets every group. */
  const reset = (): void => {
    tracks = new HerdTracks();
    stages.length = 0;
    stageOf.clear();
    near.length = 0;
    for (const p of [...pools, dots]) {
      p.begin();
      p.end();
    }
    conceal();
    frame = cursor = 0;
  };

  function* warmUpSteps(
    at: THREE.Vector3,
    draw: (object: THREE.Object3D, camera: THREE.Camera) => void,
  ): Generator<void, void> {
    const up = at.clone().normalize();
    const camera = new THREE.PerspectiveCamera(50, 0.5, 1e-6, 10);
    const side = new THREE.Vector3(up.z, up.x, up.y).cross(up).normalize();
    camera.up.copy(up);
    camera.position
      .copy(up)
      .multiplyScalar(radius * (1 + 60 / M))
      .addScaledVector(side, (radius * 80) / M);
    camera.lookAt(up.clone().multiplyScalar(radius));
    camera.updateMatrixWorld();
    const count = 24;
    for (const medium of ['land', 'air', 'sea', 'lake'] as const) {
      const kinds = species.flatMap((s, i) => (s.medium === medium ? [i] : []));
      if (kinds.length === 0) continue;
      pretend = medium;
      const herds = {
        count,
        ids: Int32Array.from({ length: count }, (_, i) => i + 1),
        species: Uint8Array.from({ length: count }, (_, i) => kinds[i % kinds.length] as number),
        sizes: new Float32Array(count).fill(20),
        positions: new Float32Array(3 * count),
        headings: new Float32Array(3 * count),
        states: new Uint8Array(count),
      };
      for (let i = 0; i < count; i++) {
        up.clone()
          .addScaledVector(side, (i * 5) / M)
          .normalize()
          .toArray(herds.positions, 3 * i);
        side.toArray(herds.headings, 3 * i);
      }
      const snapshot = { step: 0, tick: 0, populations: new Float32Array(0), herds };
      const view = { previous: snapshot, current: snapshot };
      const dt = 1 / 30;
      for (let i = 0; i < WARM_UP_FRAMES; i++) {
        update({
          camera,
          width: 400,
          height: 800,
          view,
          renderTick: 10 * dt * i,
          nowS: dt * i,
          dt,
          budget: WILDLIFE_TRIANGLE_CAP,
          ground: 0,
          show: 'all',
        });
        // Halfway into the crossfade there are dots as well.
        if (i === WARM_UP_FRAMES - 1) for (const s of stages) s.near = 0.4;
        yield;
      }
      update({
        camera,
        width: 400,
        height: 800,
        view,
        renderTick: 0,
        nowS: 0,
        dt,
        budget: WILDLIFE_TRIANGLE_CAP,
        ground: 0,
        show: 'all',
      });
      yield;
      group.visible = true;
      draw(group, camera);
      reset();
      yield;
    }
    pretend = null;
  }
  let steps: Generator<void, void> | null = null;
  let warm = false;
  const warmUp: WildlifeLayer['warmUp'] = (at, draw) => {
    if (warm) return true;
    steps ??= warmUpSteps(at, draw);
    const start = performance.now();
    do warm = steps.next().done === true;
    while (!warm && performance.now() - start < WARM_UP_SLICE_MS);
    conceal();
    return warm;
  };
  const stopWarmUp = (): void => {
    if (warm) return;
    warm = true;
    pretend = null;
    reset();
  };
  /** The groups held are the warm-up's. */
  const warming = (): boolean => steps !== null && !warm;

  return {
    object: group,
    casters,
    get stats() {
      return stats;
    },
    get reservedTriangles() {
      return reserved;
    },
    update,
    setFeet(next) {
      allFeet = Float64Array.from(next.flatMap(({ at, radiusM }) => [at.x, at.y, at.z, radiusM]));
    },
    warmUp,
    stopWarmUp,
    pick(x, y, maxDistance, visible) {
      const far = maxDistance === undefined ? Infinity : (maxDistance / radius) * M * 1.05 + 60;
      return pickNearest(picks, pickView as PickView, x, y, PICK_TOLERANCE_PX, far, (id) => {
        const t = tracks.get(id);
        return !visible || (t !== undefined && visible(t.x, t.y, t.z));
      });
    },
    positionOf(id) {
      const t = warming() ? undefined : tracks.get(id);
      return t ? { x: t.x, y: t.y, z: t.z } : null;
    },
    shown() {
      return (warming() ? [] : stages).map((s) => ({
        id: s.track.id,
        species: (species[s.track.species] as SpeciesInfo).key,
        size: s.track.size,
        x: s.track.x,
        y: s.track.y,
        z: s.track.z,
        near: s.near,
        distanceM: s.distance,
      }));
    },
    dispose() {
      for (const [i, p] of pools.entries()) {
        p.dispose();
        (geometries[i] as THREE.BufferGeometry).dispose();
        const material = p.mesh.material as THREE.ShaderMaterial;
        (material.uniforms.uMesh?.value as THREE.DataTexture).dispose();
        material.dispose();
      }
      dots.dispose();
      dotGeometry.dispose();
      (dots.mesh.material as THREE.Material).dispose();
      stages.length = 0;
      stageOf.clear();
    },
  };
}
