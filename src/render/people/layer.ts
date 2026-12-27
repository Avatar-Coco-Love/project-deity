/**
 * People on the ground (M5-04): everyone who is near enough to be seen, at the place the sim gives
 * for the moment (`walkPose`), on the drawn terrain. Two draw calls, one for the full and one for
 * the far version of the models. Render only. See docs/ARCHITECTURE.md, "People rendering".
 */

import * as THREE from 'three';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { PERSON_LOOKS } from '../../shared/models/settlement';
import type { Vec3 } from '../../shared/math';
import type { EntityId } from '../../shared/types';
import { type Whereabouts, createWalkPose, isIndoors, walkPose } from '../../sim/movement';
import { type People, type Person, ageAt } from '../../sim/people';
import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import {
  type SeasonWeights,
  type SurfaceSample,
  createSurfaceSample,
} from '../../world/chunkSurface';
import { InstancePool, approach } from '../instancing';
import { type Picked, addPickPoint, createPickPoints, pickNearest } from '../wildlife/pick';
import type { PlanetUniforms } from '../planetMaterials';
import { animalGeometry } from '../wildlife/materials';
import { type PersonStyle, styleOf } from './looks';
import { CYCLE_LEGS, PERSON_ATTRIBUTES, createPeopleMaterial } from './material';
import { type PeopleMeshes, peopleMeshes } from './meshes';

/**
 * The most triangles kept for people ahead of the animals and plants: 150 in their far version, 40 of
 * them in full. Less is kept where those in range need less: a forest seen from 400 m up would lose
 * all its trees to the full share.
 */
export const PEOPLE_TRIANGLES = 12_000;

/** Height of a grown person (metres), for sizes on screen. */
const PERSON_M = 1.65;
/** People are drawn at least this high (CSS px), by drawing them up to `MAX_BOOST` times larger. */
const MIN_PERSON_PX = 16;
const MAX_BOOST = 2.2;
/** Height on screen (CSS px) at which they are gone, and fully there. */
const GONE_PX = 2.6;
const THERE_PX = 4;
/** From this height on in the full version, as far as the triangles go. */
const FULL_PX = 10;
/**
 * From this height on (CSS px) they can be tapped: ~200 m off on a phone, from where the sign of
 * their settlement stands for all of them. Smaller ones would cover the ground of the village.
 */
export const TAP_PERSON_PX = 8;
/** A tap this near to their body (CSS px) means them: a thumb. */
const PICK_TOLERANCE_PX = 24;
/** No faster than this, however fast the time runs (cycles of two steps per second). */
const MAX_CADENCE = 2.2;
/** A jump longer than this (metres) between two frames is another place, not a walk. */
const JUMP_M = 60;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Pixels per metre at 1 m of a camera on a canvas `height` CSS px high. */
export function focalPx(camera: THREE.PerspectiveCamera, height: number): number {
  return 0.5 * height * (camera.projectionMatrix.elements[5] as number);
}

const boostAt = (distanceM: number, focal: number): number =>
  Math.min(MAX_BOOST, Math.max(1, (MIN_PERSON_PX * distanceM) / (PERSON_M * focal)));

/** Height (CSS px) a person is drawn with. */
export function personPx(distanceM: number, focal: number): number {
  return (PERSON_M * boostAt(distanceM, focal) * focal) / Math.max(1, distanceM);
}

export interface PeopleFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Canvas height, CSS px. */
  readonly height: number;
  readonly people: People;
  readonly whereabouts: readonly Whereabouts[];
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
}

export interface PeopleLayer {
  readonly object: THREE.Group;
  readonly stats: PeopleStats;
  /** What the animals and plants have to leave: what those in range can use, in view or not. */
  readonly reservedTriangles: number;
  update(frame: PeopleFrame): void;
  shown(): ShownPerson[];
  /**
   * The person drawn last frame at or nearest to a CSS pixel of a canvas `width` px wide and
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
  ): Picked | null;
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
  boost: number;
  px: number;
}

const NO_STATS: PeopleStats = { near: 0, far: 0, walking: 0, triangles: 0, updateMs: 0 };

export function createPeopleLayer(options: PeopleLayerOptions): PeopleLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight } = options;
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

  const figures = new Map<EntityId, Figure>();
  let persons = new Map<EntityId, Person>();
  let seenPeople: People | null = null;
  let seenPlaces: readonly Whereabouts[] | null = null;
  const seen: Figure[] = [];
  const pose = createWalkPose();
  const sample = createSurfaceSample();
  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  let frame = 0;
  let lastTick = Number.NaN;
  let reserved = 0;
  let stats = NO_STATS;
  const picks = createPickPoints();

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
      ...{ x: 0, y: 0, z: 1, r: Number.NaN, fx: 0, fy: 0, fz: 0, gx: 0, gy: 0, gz: 0 },
      ...{ phase: 2 * Math.PI * style.luck, walk: 0, distance: 0, boost: 1, px: 0 },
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

  const place = (w: Whereabouts, f: PeopleFrame, focal: number, rate: number): Figure | null => {
    const c = figureOf(w.id, f.renderTick);
    if (!c) return null;
    c.age += f.dt;
    walkPose(w.walk, f.renderTick, pose);
    const { x, y, z } = pose;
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
    reserved = Math.min(PEOPLE_TRIANGLES, reserved + pool.trianglesPerInstance);
    c.boost = boostAt(c.distance, focal);
    sphere.center.set(x, y, z).multiplyScalar(near * radius);
    // Before the ground is known they may be some hundred metres higher up.
    sphere.radius = ((c.r > 0 ? 4 * c.boost : 400) / M) * radius;
    if (!frustum.intersectsSphere(sphere)) return null;

    const moved = Math.hypot(x - c.x, y - c.y, z - c.z) * M;
    const fresh = c.frame !== frame - 1 || moved > JUMP_M * Math.max(1, rate / 10);
    c.frame = frame;
    c.x = x;
    c.y = y;
    c.z = z;
    // Ground: height as drawn, slope a little smoothed, so that nobody nods at every facet.
    const { uSeasonW, uRiverRise } = uniforms.values;
    if (surfaceAt(x, y, z, uSeasonW.value, uRiverRise.value, sample)) {
      c.r = sample.r / radius;
      const up = Math.max(0.3, sample.nx * x + sample.ny * y + sample.nz * z);
      const tau = fresh ? 0 : 0.15;
      c.gx = ease(c.gx, x - sample.nx / up, f.dt, tau);
      c.gy = ease(c.gy, y - sample.ny / up, f.dt, tau);
      c.gz = ease(c.gz, z - sample.nz / up, f.dt, tau);
    } else if (!(c.r > 0)) c.r = 1 + surfaceHeight(x, y, z) / radius;

    // Where they look: ahead as they walk, then at what they came for.
    let hx = pose.hx;
    let hy = pose.hy;
    let hz = pose.hz;
    if (!pose.moving && w.faces) {
      hx = w.faces.x - x;
      hy = w.faces.y - y;
      hz = w.faces.z - z;
    }
    const lift = hx * x + hy * y + hz * z;
    hx -= lift * x;
    hy -= lift * y;
    hz -= lift * z;
    const h = Math.sqrt(hx * hx + hy * hy + hz * hz);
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

    // Steps: by the ground covered, so that the feet do not slide.
    if (fresh) c.walk = pose.moving ? 1 : 0;
    else if (rate > 0) {
      c.walk = approach(c.walk, pose.moving ? 1 : 0, f.dt, 0.12);
      const legs = full.meshes.legs[c.row] as number;
      const cycles = moved / (CYCLE_LEGS * legs * c.style.size * c.boost);
      c.phase = (c.phase + 2 * Math.PI * Math.min(cycles, MAX_CADENCE * f.dt)) % (2 * Math.PI);
    }
    return c;
  };

  const pack = (pool: InstancePool, c: Figure, f: PeopleFrame): void => {
    const cam = f.camera.position;
    const rx = (c.x * c.r - cam.x / radius) * M;
    const ry = (c.y * c.r - cam.y / radius) * M;
    const rz = (c.z * c.r - cam.z / radius) * M;
    const size = c.style.size * c.boost;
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
    get stats() {
      return stats;
    },
    get reservedTriangles() {
      return reserved;
    },
    update(f) {
      const t0 = performance.now();
      frame++;
      reserved = 0;
      seen.length = 0;
      const { camera, people, whereabouts, renderTick, dt } = f;
      const rate = dt > 0 ? Math.max(0, renderTick - lastTick) / (dt * SIM_TICKS_PER_SECOND) : 0;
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
        return;
      }
      time.value = (time.value + dt * Math.min(1, rate || 0)) % 3600;
      const focal = focalPx(camera, f.height);
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      for (const w of whereabouts) {
        // In their huts they are not seen, and take nothing from the plants.
        if (isIndoors(w, renderTick)) continue;
        const c = place(w, f, focal, rate || 0);
        if (c) seen.push(c);
      }
      seen.sort((a, b) => a.distance - b.distance);
      const [fullT, farT] = pools.map((p) => p.trianglesPerInstance) as [number, number];
      const budget = Math.max(0, Math.min(PEOPLE_TRIANGLES, f.budget));
      const n = Math.min(seen.length, Math.floor(budget / farT));
      const most = Math.floor((budget - n * farT) / (fullT - farT));
      let walking = 0;
      for (const p of pools) p.begin();
      for (let i = 0; i < n; i++) {
        const c = seen[i] as Figure;
        if (c.walk > 0.5) walking++;
        pack(i < most && c.px >= FULL_PX ? full.pool : far.pool, c, f);
      }
      for (const p of pools) p.end();
      stats = {
        near: full.pool.count,
        far: far.pool.count,
        walking,
        triangles: full.pool.triangles + far.pool.triangles,
        updateMs: performance.now() - t0,
      };
    },
    shown: () =>
      (object.visible ? seen : []).map((c) => ({
        id: c.person.id,
        look: c.style.look,
        at: [c.x, c.y, c.z],
        px: c.px,
        walking: c.walk,
        distanceM: c.distance,
      })),
    pick(x, y, { camera, width, height }, isSeen) {
      if (!object.visible) return null;
      picks.count = 0;
      const cam = camera.position;
      // The nearest are drawn first, as far as the triangles go.
      const drawn = seen.slice(0, stats.near + stats.far).filter((c) => c.px >= TAP_PERSON_PX);
      for (const [i, c] of drawn.entries()) {
        const half = 0.5 * PERSON_M * c.style.size * c.boost;
        const up = c.r + half / M;
        const rel = [cam.x, cam.y, cam.z].map((v, k) => {
          const at = [c.x, c.y, c.z][k] as number;
          return (at * up - v / radius) * M;
        }) as [number, number, number];
        addPickPoint(picks, ...rel, half, i);
      }
      const e = camera.projectionMatrix.elements;
      const view = {
        view: camera.matrixWorldInverse.elements,
        scaleX: e[0] as number,
        scaleY: e[5] as number,
        width,
        height,
      };
      const picked = pickNearest(picks, view, x, y, PICK_TOLERANCE_PX, Infinity, (i) => {
        const c = drawn[i] as Figure;
        const [px, py, pz] = picks.data.subarray(4 * i, 4 * i + 3) as unknown as [
          number,
          number,
          number,
        ];
        return isSeen({ x: c.x, y: c.y, z: c.z }, { x: px, y: py, z: pz });
      });
      return picked && { id: (drawn[picked.id] as Figure).person.id, px: picked.px };
    },
    dispose() {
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
