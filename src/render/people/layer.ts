/**
 * People on the ground (M5-04): everyone who is near enough to be seen, at the place the sim gives
 * for the moment (`walkPose`), on the drawn terrain. Two draw calls, one for the full and one for
 * the far version of the models, and one for the signs of their talk. Two who talk stand still for a
 * moment and face each other: drawn a little behind the sim, never elsewhere than on their way.
 * They are as large against huts and trees at any height of the camera; from afar a dot over each
 * stands for them (M5-65, `marks.ts`).
 * Render only. See docs/ARCHITECTURE.md, "People rendering" and "Signs of talk".
 */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { EventId } from '../../shared/chronicle';
import type { StoryToldEvent } from '../../shared/events';
import { PERSON_LOOKS } from '../../shared/models/settlement';
import type { Vec3 } from '../../shared/math';
import type { EntityId } from '../../shared/types';
import {
  type Whereabouts,
  arrivalTick,
  createWalkPose,
  isIndoors,
  walkPose,
} from '../../sim/movement';
import { type People, type Person, ageAt } from '../../sim/people';
import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import {
  type SeasonWeights,
  type SurfaceSample,
  createSurfaceSample,
} from '../../world/chunkSurface';
import { InstancePool, approach } from '../instancing';
import { type ShadowCaster, drawnCaster } from '../shadows';
import { type Picked, addPickPoint, createPickPoints, pickNearest } from '../wildlife/pick';
import type { PlanetUniforms } from '../planetMaterials';
import { animalGeometry } from '../wildlife/materials';
import { type PersonStyle, styleOf } from './looks';
import { MARK_TRIANGLES, createPersonMarks, markStrength } from './marks';
import { CYCLE_LEGS, PERSON_ATTRIBUTES, createPeopleMaterial } from './material';
import { type PeopleMeshes, peopleMeshes, personShape } from './meshes';
import { LEAST_S, type SignedPrayer, type TalkSign, createTalkSigns, isTold } from './signs';

/**
 * The most triangles kept for people ahead of the animals and plants: 150 in their far version, 40 of
 * them in full. Less is kept where those in range need less: a forest seen from 400 m up would lose
 * all its trees to the full share.
 */
export const PEOPLE_TRIANGLES = 12_000;

/** Height of a grown person (metres), for sizes on screen. */
const PERSON_M = 1.65;
/** Height on screen (CSS px) at which they are gone, and fully there: ~450 and ~300 m. */
const GONE_PX = 1.6;
const THERE_PX = 2.4;
/** From this height on in the full version, as far as the triangles go. */
const FULL_PX = 10;
/**
 * From this height on (CSS px) they can be tapped: ~200 m off on a phone, from where the sign of
 * their settlement stands for all of them. Smaller ones would cover the ground of the village.
 */
export const TAP_PERSON_PX = 3.6;
/** A tap this near to their body (CSS px) means them: a thumb. */
const PICK_TOLERANCE_PX = 24;
/** No faster than this, however fast the time runs (cycles of two steps per second). */
const MAX_CADENCE = 2.2;
/** A jump longer than this (metres) between two frames is another place, not a walk. */
const JUMP_M = 60;
/** In the god's hand (M5-58) they hang over the ground by a share of the distance, within limits (m). */
const AIR_SHARE = 0.05;
const MIN_AIR_M = 1.2;
const MAX_AIR_M = 6;
/** They kick so often (per second). */
const KICKS = 1.1;
/** Put back no farther than this (metres) they come down where they hang. */
const PUT_BACK_M = 8;

/**
 * Whoever walks when a talk begins stands still for so long (s of real time while the world runs),
 * but falls no farther behind the sim than this (m on their way; ticks: less than a step of the
 * sim, so that at most one walk is waiting), and then makes up for it by going faster.
 */
const HOLD_S = 1.5;
const HOLD_M = 3;
const HOLD_TICKS = 40;
const CATCH_UP = 0.6;
/** Whoever stands anyway faces the other for so long (s), and only as near as this (m). */
const FACE_S = 5;
const FACE_M = 20;
/** Faster than this (times real time) nobody stops or turns for a talk; there is the sign alone. */
const TALK_RATE = 5;
/** Radius of a sign (CSS px) by the height of the person, between a readable least and a most. */
const SIGN_SIZE = 0.72;
const MIN_SIGN_PX = 10;
const MAX_SIGN_PX = 14;
/** Height of a person (CSS px) from which their sign is in full: ~150 m; at `TAP_PERSON_PX` it is gone. */
const SIGN_FULL_PX = 4.8;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Pixels per metre at 1 m of a camera on a canvas `height` CSS px high. */
export function focalPx(camera: THREE.PerspectiveCamera, height: number): number {
  return 0.5 * height * (camera.projectionMatrix.elements[5] as number);
}

/** Height (CSS px) a person is drawn with. */
export function personPx(distanceM: number, focal: number): number {
  return (PERSON_M * focal) / Math.max(1, distanceM);
}

export interface PeopleFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Canvas size, CSS px. */
  readonly width: number;
  readonly height: number;
  readonly people: People;
  readonly whereabouts: readonly Whereabouts[];
  /**
   * Whom the god's hand has (M5-58): drawn over `at` (unit direction), not where the sim has them;
   * `isDown`: they come down there now. Null or left out: nobody.
   */
  readonly inHand?: {
    readonly person: EntityId;
    readonly at: Vec3;
    readonly isDown: boolean;
  } | null;
  /** The moment to draw, a fraction of a tick included. */
  readonly renderTick: number;
  /** Real seconds since the last frame. */
  readonly dt: number;
  /** Triangles left in the frame; at most {@link PEOPLE_TRIANGLES} are used. */
  readonly budget: number;
  readonly show: boolean;
}

export interface PeopleStats {
  /** Drawn in full, and in the far version. */
  readonly near: number;
  readonly far: number;
  /** Of those how many walk. */
  readonly walking: number;
  /** Signs of talk drawn. */
  readonly signs: number;
  /** Dots over those who are far away. */
  readonly marks: number;
  /** The signs and dots included. */
  readonly triangles: number;
  /** Main-thread time of the last update. */
  readonly updateMs: number;
}

/** A person as drawn last frame, for scripts. */
export interface ShownPerson {
  readonly id: number;
  readonly look: string;
  readonly at: readonly [number, number, number];
  readonly px: number;
  readonly walking: number;
  readonly distanceM: number;
  /** Where the sim has them farther along: ticks they are drawn behind. */
  readonly lag: number;
  /** The sign over them: `turned` if they changed their mind. */
  readonly sign: { readonly reading: number | string; readonly turned: boolean } | null;
}

/** Somebody the finger may mean. */
export interface PickedPerson extends Picked {
  /** The finger is on the sign over them, which is drawn on top of everything around. */
  readonly onSign: boolean;
  /** The story of that sign, wherever on them the finger is. */
  readonly story: EventId | null;
}

export interface PeopleLayer {
  readonly object: THREE.Group;
  /** What of it throws shadows (M3-32). */
  readonly casters: readonly ShadowCaster[];
  readonly stats: PeopleStats;
  /**
   * Where those drawn last frame stand (M5-68): `count` unit directions, xyz interleaved. Without
   * whom the god's hand has. The same object, written anew every frame.
   */
  readonly places: { readonly count: number; readonly at: Float64Array };
  /** What the animals and plants have to leave: what those in range can use, in view or not. */
  readonly reservedTriangles: number;
  update(frame: PeopleFrame): void;
  /** Two people talked; shown from the next `update` on if it was news to the listener. */
  talked(talk: StoryToldEvent): void;
  /** Whose prayers are open (M5-38): they have a sign over them. The same array: nothing changed. */
  setPrayers(prayers: readonly SignedPrayer[]): void;
  shown(): ShownPerson[];
  /** Where somebody drawn last frame will be drawn at `tick` (unit direction); null: is not drawn. */
  placeOf(id: EntityId, tick: number): Vec3 | null;
  /** How far over the ground they are drawn (metres): 0 but in the god's hand (M5-58). */
  airOf(id: EntityId): number;
  /**
   * The person, themselves or the sign over them, drawn last frame at or nearest to a CSS pixel of a canvas `width` px wide and
   * `height` high, or null. `isSeen` has the last word on each: their unit direction and the middle
   * of their body from the camera (metres). Costs nothing until asked.
   */
  pick(
    x: number,
    y: number,
    view: {
      readonly camera: THREE.PerspectiveCamera;
      readonly width: number;
      readonly height: number;
    },
    isSeen: (at: Vec3, from: Vec3) => boolean,
  ): PickedPerson | null;
  dispose(): void;
}

export interface PeopleLayerOptions {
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
  /** How much of what lives there is seen under the fog, 0..1 (as the shader has it). Default 1. */
  readonly lifeAt?: (x: number, y: number, z: number) => number;
}

/** What is remembered of a person from frame to frame. */
interface Figure {
  readonly person: Person;
  /** Year their style is of: children grow. */
  readonly year: number;
  readonly style: PersonStyle;
  readonly row: number;
  /** Seconds they are there: they fade in. */
  age: number;
  /** The frame they were last placed in; after a gap nothing is smoothed. */
  frame: number;
  // Unit direction, distance from the middle of the planet (radii), facing, slope of the ground.
  x: number;
  y: number;
  z: number;
  r: number;
  fx: number;
  fy: number;
  fz: number;
  gx: number;
  gy: number;
  gz: number;
  phase: number;
  walk: number;
  // Of this frame.
  distance: number;
  px: number;
  /** Whom they talk with, and seconds since that began. */
  partner: EntityId | null;
  talk: number;
  /** Ticks they are drawn behind the sim; of what: they finish the walk they are on. */
  lag: number;
  drawn: Whereabouts | null;
  /** The way they go is held. */
  held: boolean;
  /** The ground under them (as `r`), and how far over it the god's hand has them (metres). */
  ground: number;
  air: number;
}

const NO_STATS: PeopleStats = {
  near: 0,
  far: 0,
  walking: 0,
  signs: 0,
  marks: 0,
  triangles: 0,
  updateMs: 0,
};

export function createPeopleLayer(options: PeopleLayerOptions): PeopleLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight, lifeAt = () => 1 } = options;
  const M = PLANET_RADIUS_M;
  const time = { value: 0 };
  const object = new THREE.Group();
  object.name = 'people';
  const table = (far: boolean): { meshes: PeopleMeshes; pool: InstancePool } => {
    const meshes = peopleMeshes(far);
    const name = far ? 'people-far' : 'people';
    const pool = new InstancePool({
      name,
      geometry: animalGeometry(meshes.vertexCount),
      material: createPeopleMaterial(name, meshes, uniforms, time),
      attributes: PERSON_ATTRIBUTES,
      capacity: far ? 160 : 48,
    });
    object.add(pool.mesh);
    return { meshes, pool };
  };
  const full = table(false);
  const far = table(true);
  const pools = [full.pool, far.pool];
  for (const p of pools) p.mesh.visible = false;

  const caster = drawnCaster(
    {
      ...{ name: 'people-shadow', from: pools },
      shape: () => {
        const table = personShape(far.meshes);
        return { geometry: animalGeometry(table.vertexCount), table };
      },
      material: far.pool.mesh.material as THREE.ShaderMaterial,
      attributes: PERSON_ATTRIBUTES,
      isShown: () => object.visible,
      blobM: (p, i) => 0.3 * PERSON_M * (p.array('iPos')[4 * i + 3] as number),
    },
    radius,
  );

  const signs = createTalkSigns(uniforms);
  object.add(signs.mesh);
  const marks = createPersonMarks(uniforms);
  object.add(marks.mesh);
  /** Talks since the last update. */
  const talks: StoryToldEvent[] = [];

  const figures = new Map<EntityId, Figure>();
  let persons = new Map<EntityId, Person>();
  let seenPeople: People | null = null;
  let seenPlaces: readonly Whereabouts[] | null = null;
  const seen: Figure[] = [];
  const places = { count: 0, at: new Float64Array(3 * 256) };
  const pose = createWalkPose();
  const sample = createSurfaceSample();
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  let frame = 0;
  let inHandBefore: EntityId | null = null;
  let lastTick = Number.NaN;
  let reserved = 0;
  let stats = NO_STATS;
  const picks = createPickPoints();
  const signPick = createPickPoints();

  const figureOf = (id: EntityId, tick: number): Figure | null => {
    const person = persons.get(id);
    if (!person) return null;
    const old = figures.get(id);
    const year = ageAt(person, tick);
    if (old?.person === person && old.year === year) return old;
    const style = styleOf(person, tick);
    const fresh = {
      age: 0,
      frame: -1,
      ...{ x: 0, y: 0, z: 0, r: Number.NaN, fx: 0, fy: 0, fz: 0, gx: 0, gy: 0, gz: 0 },
      ...{ phase: 2 * Math.PI * style.luck, walk: 0, distance: 0, px: 0 },
      ...{ partner: null, talk: Infinity, lag: 0, drawn: null, held: false },
      ...{ ground: Number.NaN, air: 0 },
    };
    const figure = {
      ...(old ?? fresh),
      person,
      year,
      style,
      row: PERSON_LOOKS.indexOf(style.look),
    };
    figures.set(id, figure);
    return figure;
  };

  /** Both turn to each other, and get their signs. */
  const begin = (talk: StoryToldEvent, tick: number): void => {
    const teller = figureOf(talk.teller, tick);
    const listener = figureOf(talk.listener, tick);
    if (!teller || !listener) return;
    teller.partner = talk.listener;
    listener.partner = talk.teller;
    teller.talk = listener.talk = 0;
    signs.add(talk.teller, talk.reading, false, talk.event);
    if (talk.heard !== 'turned') return;
    // What they think now is in their record.
    const belief = listener.person.beliefs.find((b) => b.event === talk.event);
    if (belief) signs.add(talk.listener, belief.reading, true, talk.event);
  };

  /** Chooses the moment of their way that is drawn: writes `pose`, returns false for who is indoors. */
  const follow = (
    c: Figure,
    w: Whereabouts,
    tick: number,
    passed: number,
    rate: number,
  ): boolean => {
    c.held = false;
    const old = c.drawn;
    const holds = c.talk < HOLD_S && rate <= TALK_RATE;
    if (!holds && c.lag > 0) c.lag = Math.max(0, c.lag - CATCH_UP * passed);
    // The next walk begins where this one is left.
    const late = c.lag > 0 && old !== null && old.walk !== w.walk;
    const from = late && tick - c.lag < w.walk.startTick ? old : w;
    c.drawn = from;
    walkPose(from.walk, tick - c.lag, pose);
    if (holds && pose.moving) {
      if (
        c.lag + passed <=
        Math.min(HOLD_TICKS, (HOLD_M * SIM_TICKS_PER_SECOND) / from.walk.speed)
      ) {
        c.lag += passed;
        c.held = true;
        walkPose(from.walk, tick - c.lag, pose);
      } else c.talk = HOLD_S;
    }
    return !isIndoors(from, tick - c.lag);
  };

  const place = (c: Figure, f: PeopleFrame, focal: number, rate: number): Figure | null => {
    const w = c.drawn as Whereabouts;
    const inHand = f.inHand?.person === c.person.id ? f.inHand : null;
    if (inHand) Object.assign(pose, inHand.at, { moving: false });
    const moving = pose.moving && !c.held;
    const { x, y, z } = pose;
    const moved = Math.hypot(x - c.x, y - c.y, z - c.z) * M;
    c.x = x;
    c.y = y;
    c.z = z;
    const cam = f.camera.position;
    const near = c.r > 0 ? c.r : 1;
    const ex = x * near - cam.x / radius;
    const ey = y * near - cam.y / radius;
    const ez = z * near - cam.z / radius;
    c.distance = Math.sqrt(ex * ex + ey * ey + ez * ez) * M;
    c.px = personPx(c.distance, focal);
    if (c.px <= GONE_PX) return null;
    // From here on they count, whether the camera turns to them or not.
    const pool = c.px >= FULL_PX ? full.pool : far.pool;
    const dot = markStrength(c.px) > 0 ? MARK_TRIANGLES : 0;
    reserved = Math.min(PEOPLE_TRIANGLES, reserved + pool.trianglesPerInstance + dot);
    sphere.center.set(x, y, z).multiplyScalar(near * radius);
    // Before the ground is known they may be some hundred metres higher up.
    sphere.radius = ((c.r > 0 ? 4 : 400) / M) * radius;
    if (!frustum.intersectsSphere(sphere)) return null;

    const fresh = c.frame !== frame - 1 || moved > JUMP_M * Math.max(1, rate / 10);
    c.frame = frame;
    // Ground: height as drawn, slope a little smoothed, so that nobody nods at every facet.
    const { uSeasonW, uRiverRise } = uniforms.values;
    if (surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, sample)) {
      c.ground = sample.r / radius;
      const up = Math.max(0.3, sample.nx * x + sample.ny * y + sample.nz * z);
      const tau = fresh ? 0 : 0.15;
      c.gx = ease(c.gx, x - sample.nx / up, f.dt, tau);
      c.gy = ease(c.gy, y - sample.ny / up, f.dt, tau);
      c.gz = ease(c.gz, z - sample.nz / up, f.dt, tau);
    } else if (!(c.ground > 0)) c.ground = 1 + surfaceHeight(x, y, z) / radius;
    const isUp = inHand !== null && !inHand.isDown;
    if (isUp || c.air > 0) {
      const over = isUp ? Math.min(MAX_AIR_M, Math.max(MIN_AIR_M, AIR_SHARE * c.distance)) : 0;
      c.air = ease(c.air, over, f.dt, isUp ? 0.14 : 0.1);
      if (!isUp && c.air < 0.02) c.air = 0;
    }
    // Put back far away: there they appear like somebody who comes into view.
    if (inHand === null && inHandBefore === c.person.id && moved > PUT_BACK_M) {
      c.age = 0;
      c.air = 0;
    }
    c.r = c.ground + c.air / M;

    // Where they look: ahead as they walk, then at what they came for.
    let hx = pose.hx;
    let hy = pose.hy;
    let hz = pose.hz;
    const other = !moving && c.talk < FACE_S && rate <= TALK_RATE ? partnerOf(c) : null;
    if (other) {
      hx = other.x - x;
      hy = other.y - y;
      hz = other.z - z;
    } else if (!moving && w.faces) {
      hx = w.faces.x - x;
      hy = w.faces.y - y;
      hz = w.faces.z - z;
    }
    const lift = hx * x + hy * y + hz * z;
    hx -= lift * x;
    hy -= lift * y;
    hz -= lift * z;
    let h = Math.sqrt(hx * hx + hy * hy + hz * hz);
    if (h <= 1e-7 && c.fx === 0 && c.fy === 0 && c.fz === 0) {
      // Whoever stands there with nothing to look at still looks somewhere.
      const angle = 2 * Math.PI * c.style.luck;
      hx = z * Math.cos(angle) - x * y * Math.sin(angle);
      hy = (1 - y * y) * Math.sin(angle);
      hz = -x * Math.cos(angle) - z * y * Math.sin(angle);
      h = Math.sqrt(hx * hx + hy * hy + hz * hz);
    }
    if (h > 1e-7) {
      hx /= h;
      hy /= h;
      hz /= h;
      // Quicker when the time runs faster; not at all while it stands still.
      const g = fresh ? 1 : 1 - Math.exp((-f.dt * Math.min(rate, 6)) / 0.22);
      let nx = c.fx + (hx - c.fx) * g;
      let ny = c.fy + (hy - c.fy) * g;
      let nz = c.fz + (hz - c.fz) * g;
      if (g > 0 && c.fx * hx + c.fy * hy + c.fz * hz < -0.95 && !fresh) {
        // About-turn: round by the side.
        nx = c.fx + (y * c.fz - z * c.fy) * g;
        ny = c.fy + (z * c.fx - x * c.fz) * g;
        nz = c.fz + (x * c.fy - y * c.fx) * g;
      }
      const n = Math.hypot(nx, ny, nz) || 1;
      c.fx = nx / n;
      c.fy = ny / n;
      c.fz = nz / n;
    }

    // Steps: by the ground covered, so that the feet do not slide; in the air they kick.
    if (c.air > 0) {
      c.walk = approach(c.walk, isUp ? 0.6 : 0, f.dt, 0.12);
      c.phase = (c.phase + 2 * Math.PI * KICKS * f.dt) % (2 * Math.PI);
    } else if (fresh) c.walk = moving ? 1 : 0;
    else if (rate > 0) {
      c.walk = approach(c.walk, moving ? 1 : 0, f.dt, 0.12);
      const legs = full.meshes.legs[c.row] as number;
      const cycles = moved / (CYCLE_LEGS * legs * c.style.size);
      c.phase = (c.phase + 2 * Math.PI * Math.min(cycles, MAX_CADENCE * f.dt)) % (2 * Math.PI);
    }
    return c;
  };

  /** Whom they talk with, if near; off the screen too. */
  const partnerOf = (c: Figure): Figure | null => {
    const other = c.partner === null ? undefined : figures.get(c.partner);
    if (!other) return null;
    return Math.hypot(other.x - c.x, other.y - c.y, other.z - c.z) * M <= FACE_M ? other : null;
  };

  /** Room for a sign over them. */
  const offerSign = (c: Figure, rate: number): void => {
    const id = c.person.id;
    // Not to somebody who is as good as in their hut.
    if (signs.isWaiting(id) && c.drawn?.indoors) {
      const ticks = arrivalTick(c.drawn.walk) - (lastTick - c.lag);
      if (ticks < LEAST_S * SIM_TICKS_PER_SECOND * rate) return;
    }
    const near = smooth(TAP_PERSON_PX, SIGN_FULL_PX, c.px);
    const strength = near > 0 ? near * lifeAt(c.x, c.y, c.z) : 0;
    const height = full.meshes.tops[c.row] as number;
    const top = c.r + (height * c.style.size) / M;
    signs.offer(
      id,
      c.x * top * M,
      c.y * top * M,
      c.z * top * M,
      Math.min(MAX_SIGN_PX, Math.max(MIN_SIGN_PX, SIGN_SIZE * c.px)),
      strength,
    );
  };

  /** A dot over them, unless a sign is there. */
  const offerMark = (c: Figure, f: PeopleFrame): void => {
    let strength = markStrength(c.px);
    if (strength === 0) return;
    // The sign of a talk takes over as it fades in.
    if (signs.of(c.person.id)) strength *= 1 - smooth(TAP_PERSON_PX, SIGN_FULL_PX, c.px);
    strength *= Math.min(1, c.age / 0.6) * lifeAt(c.x, c.y, c.z);
    if (strength <= 0) return;
    const { x, y, z } = f.camera.position;
    const top = c.r + ((full.meshes.tops[c.row] as number) * c.style.size) / M;
    marks.add(
      (c.x * top - x / radius) * M,
      (c.y * top - y / radius) * M,
      (c.z * top - z / radius) * M,
      strength,
    );
  };

  const pack = (pool: InstancePool, c: Figure, f: PeopleFrame): void => {
    const cam = f.camera.position;
    const rx = (c.x * c.r - cam.x / radius) * M;
    const ry = (c.y * c.r - cam.y / radius) * M;
    const rz = (c.z * c.r - cam.z / radius) * M;
    const { size } = c.style;
    const eye = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const fade = smooth(GONE_PX, THERE_PX, c.px) * Math.min(1, c.age / 0.6) * smooth(2, 4, eye);
    const i = pool.reserve(1);
    pool.array('iPos').set([rx, ry, rz, size], 4 * i);
    // A tangent also where they have got to since they turned.
    const lift = c.fx * c.x + c.fy * c.y + c.fz * c.z;
    let fx = c.fx - lift * c.x;
    let fy = c.fy - lift * c.y;
    let fz = c.fz - lift * c.z;
    const n = Math.hypot(fx, fy, fz) || 1;
    fx /= n;
    fy /= n;
    fz /= n;
    pool.array('iFacing').set([fx, fy, fz, fade], 4 * i);
    const clamp = (v: number): number => Math.min(0.8, Math.max(-0.8, v));
    const ahead = c.gx * fx + c.gy * fy + c.gz * fz;
    const right =
      c.gx * (fy * c.z - fz * c.y) + c.gy * (fz * c.x - fx * c.z) + c.gz * (fx * c.y - fy * c.x);
    pool.array('iMotion').set([c.phase, c.walk, clamp(ahead), clamp(right)], 4 * i);
    const { skin, cloth, hair, luck, shade } = c.style;
    pool.array('iLook').set([c.row, skin, cloth, hair], 4 * i);
    pool.array('iOwn').set([luck, shade], 2 * i);
  };

  return {
    object,
    casters: [caster],
    get stats() {
      return stats;
    },
    places,
    get reservedTriangles() {
      return reserved;
    },
    talked(talk) {
      if (isTold(talk)) talks.push(talk);
    },
    setPrayers: (prayers) => signs.setPrayers(prayers),
    update(f) {
      const t0 = performance.now();
      frame++;
      reserved = 0;
      seen.length = 0;
      places.count = 0;
      const { camera, people, whereabouts, renderTick, dt } = f;
      const passed = Math.max(0, renderTick - lastTick) || 0;
      const rate = dt > 0 ? passed / (dt * SIM_TICKS_PER_SECOND) : 0;
      lastTick = renderTick;
      if (people !== seenPeople) {
        seenPeople = people;
        persons = new Map(people.persons.map((p) => [p.id, p]));
      }
      if (whereabouts !== seenPlaces) {
        seenPlaces = whereabouts;
        if (figures.size > whereabouts.length) {
          const here = new Set(whereabouts.map((w) => w.id));
          for (const id of figures.keys()) if (!here.has(id)) figures.delete(id);
        }
      }
      object.visible = f.show && whereabouts.length > 0;
      if (!object.visible) {
        stats = NO_STATS;
        talks.length = 0;
        signs.clear();
        // A way that was stopped before is long over when they are shown again.
        for (const c of figures.values()) {
          c.lag = 0;
          c.drawn = null;
          c.talk = Infinity;
        }
        return;
      }
      time.value = (time.value + dt * Math.min(1, rate)) % 3600;
      const focal = focalPx(camera, f.height);
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      // Signs and talks last by the clock of the player, but wait while the world is paused.
      const lived = rate > 0 ? dt : 0;
      for (const talk of talks) begin(talk, renderTick);
      talks.length = 0;
      for (const w of whereabouts) {
        const c = figureOf(w.id, renderTick);
        if (!c) continue;
        c.age += dt;
        c.talk += lived;
        // In their huts they are not seen, and take nothing from the plants.
        if (follow(c, w, renderTick, passed, rate) && place(c, f, focal, rate)) seen.push(c);
        // Out of sight there is nothing to make up for.
        else c.lag = 0;
      }
      inHandBefore = f.inHand?.person ?? null;
      seen.sort((a, b) => a.distance - b.distance);
      const [fullT, farT] = pools.map((p) => p.trianglesPerInstance) as [number, number];
      const budget = Math.max(0, Math.min(PEOPLE_TRIANGLES, f.budget));
      const n = Math.min(seen.length, Math.floor(budget / (farT + MARK_TRIANGLES)));
      const most = Math.floor((budget - n * (farT + MARK_TRIANGLES)) / (fullT - farT));
      let walking = 0;
      for (const p of pools) p.begin();
      for (let i = 0; i < n; i++) {
        const c = seen[i] as Figure;
        if (c.walk > 0.5) walking++;
        if (c.air === 0 && 3 * places.count < places.at.length) {
          const at = 3 * places.count++;
          places.at[at] = c.x;
          places.at[at + 1] = c.y;
          places.at[at + 2] = c.z;
        }
        pack(i < most && c.px >= FULL_PX ? full.pool : far.pool, c, f);
      }
      for (const p of pools) p.end();
      signs.begin(dt, lived);
      for (let i = 0; i < n; i++) offerSign(seen[i] as Figure, rate);
      signs.end(camera, focal, radius, f);
      marks.begin();
      for (let i = 0; i < n; i++) offerMark(seen[i] as Figure, f);
      marks.end(f.width, f.height);
      stats = {
        near: full.pool.count,
        far: far.pool.count,
        walking,
        signs: signs.count,
        marks: marks.count,
        triangles: full.pool.triangles + far.pool.triangles + signs.triangles + marks.triangles,
        updateMs: performance.now() - t0,
      };
    },
    shown: () =>
      (object.visible ? seen : []).map((c) => {
        const sign = signs.of(c.person.id);
        return {
          id: c.person.id,
          look: c.style.look,
          at: [c.x, c.y, c.z],
          px: c.px,
          walking: c.walk,
          distanceM: c.distance,
          lag: c.lag,
          sign: sign && { reading: sign.mark, turned: sign.turned },
        };
      }),
    placeOf(id, tick) {
      const c = figures.get(id);
      if (!object.visible || c?.frame !== frame || !c.drawn) return null;
      if (id === inHandBefore) return { x: c.x, y: c.y, z: c.z };
      walkPose(c.drawn.walk, tick - c.lag, pose);
      return { x: pose.x, y: pose.y, z: pose.z };
    },
    airOf: (id) => figures.get(id)?.air ?? 0,
    pick(x, y, { camera, width, height }, isSeen) {
      if (!object.visible) return null;
      picks.count = 0;
      const cam = camera.position;
      // The nearest are drawn first, as far as the triangles go.
      const drawn = seen.slice(0, stats.near + stats.far).filter((c) => c.px >= TAP_PERSON_PX);
      for (const [i, c] of drawn.entries()) {
        const half = 0.5 * PERSON_M * c.style.size;
        const up = c.r + half / M;
        const rel = [cam.x, cam.y, cam.z].map((v, k) => {
          const at = [c.x, c.y, c.z][k] as number;
          return (at * up - v / radius) * M;
        }) as [number, number, number];
        addPickPoint(picks, ...rel, half, i);
      }
      for (const s of signs.shown) {
        const i = s.left ? -1 : drawn.findIndex((c) => c.person.id === s.id);
        if (i >= 0) addPickPoint(picks, s.x, s.y, s.z, s.radiusM, i);
      }
      const e = camera.projectionMatrix.elements;
      const view = {
        view: camera.matrixWorldInverse.elements,
        scaleX: e[0] as number,
        scaleY: e[5] as number,
        width,
        height,
      };
      const answer = (id: EntityId, px: number, onSign: boolean): PickedPerson => {
        return { id, px, onSign, story: signs.of(id)?.event ?? null };
      };
      // The signs lie over everybody, the nearest on top.
      let picked: Picked | null = null;
      for (let i = signs.shown.length - 1; i >= 0 && !picked; i--) {
        const s = signs.shown[i] as TalkSign;
        const who = figures.get(s.id as EntityId);
        if (!who || s.left || s.opacity * s.strength < 0.3 || !isSeen(who, s)) continue;
        signPick.count = 0;
        addPickPoint(signPick, s.x, s.y, s.z, s.radiusM, 0);
        picked = pickNearest(signPick, view, x, y, 0);
        if (picked) return answer(who.person.id, picked.px, true);
      }
      picked = pickNearest(picks, view, x, y, PICK_TOLERANCE_PX, Infinity, (i) => {
        const c = drawn[i] as Figure;
        const [px, py, pz] = picks.data.subarray(4 * i, 4 * i + 3) as unknown as [
          number,
          number,
          number,
        ];
        return isSeen({ x: c.x, y: c.y, z: c.z }, { x: px, y: py, z: pz });
      });
      return picked && answer((drawn[picked.id] as Figure).person.id, picked.px, false);
    },
    dispose() {
      signs.dispose();
      marks.dispose();
      for (const p of pools) {
        const material = p.mesh.material as THREE.ShaderMaterial;
        (material.uniforms.uMesh?.value as THREE.DataTexture).dispose();
        material.dispose();
        p.dispose();
      }
    },
  };
}

/** {@link approach}, at once without a time constant. */
function ease(value: number, target: number, dt: number, tau: number): number {
  return tau > 0 ? approach(value, target, dt, tau) : target;
}
