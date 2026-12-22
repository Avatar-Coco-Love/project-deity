/**
 * Ambient life (M3-16): insects, small fish, falling leaves and passing birds in a short distance
 * of the camera. Render only and disposable: who is where follows from the seed, the cell and the
 * season (`population.ts`), when they are out from the sun and the weather (`kinds.ts`), and all
 * motion happens in the vertex shader (`materials.ts`), so the main thread only places newcomers
 * when the camera reaches new cells, a few cells per frame. One draw call, a fixed number of
 * instances. See docs/ARCHITECTURE.md, "Ambient life".
 */

import * as THREE from 'three';
import { hashString } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { seasonBlendWeights, seasonTrendWeights } from '../../shared/solar';
import type { HeightFn } from '../../world/faceMesh';
import { Biome } from '../../world/biomes';
import { CoastType } from '../../world/planet/coasts';
import type { VegetationSample } from '../../world/worldQuery';
import { InstancePool, approach } from '../instancing';
import type { PlanetUniforms } from '../planetMaterials';
import { animalGeometry } from '../wildlife/materials';
import {
  AMBIENT_KINDS,
  AMBIENT_WRAP_S,
  type AmbientKind,
  type AmbientMoment,
  momentWeight,
} from './kinds';
import { AMBIENT_ATTRIBUTES, createAmbientMaterial } from './materials';
import {
  AT_POS,
  AT_STATE,
  type AmbientWorld,
  type Brood,
  type BroodContext,
  GROUND_CELLS,
  SKY_CELLS,
  STRIDE,
  type SurfaceAt,
  cellAt,
  createBrood,
  flightNumber,
  groundBrood,
  skyBrood,
} from './population';
import { AMBIENT_TRIANGLES_EACH, AMBIENT_VERTICES_EACH } from './shapes';

const M = PLANET_RADIUS_M;

/** Individuals at most: on the ground (insects, fish, leaves) and in the sky. */
export const GROUND_LIMIT = 270;
export const SKY_LIMIT = 50;
/** The layer's fixed share of the frame's triangles (docs/ARCHITECTURE.md, "Performance budgets"). */
export const AMBIENT_TRIANGLES = (GROUND_LIMIT + SKY_LIMIT) * AMBIENT_TRIANGLES_EACH;
/** Camera range (m) over which ground life and birds fade in as the camera comes down. */
export const GROUND_RANGE_M: readonly [number, number] = [150, 260];
export const SKY_RANGE_M: readonly [number, number] = [320, 480];
/** Above this range the layer draws nothing, does nothing and reserves nothing. */
export const AMBIENT_RANGE_M = SKY_RANGE_M[1];

/** Cells within these distances (m) of a point ahead of the camera are filled, and kept. */
const GROUND_REACH: readonly [number, number] = [75, 95];
const SKY_REACH: readonly [number, number] = [330, 420];
/** How far ahead of the camera those points are when it looks along the ground, m. */
const GROUND_AHEAD: readonly [number, number] = [55, 110];
const SKY_AHEAD = 130;
/** Spacing (m) of the points looked up to find the cells: under the narrowest cell / sqrt(2). */
const GROUND_STEP = 9;
const SKY_STEP = 150;
/** Ground cells filled per frame; one filled cell in this many frames is looked at again. */
const NEW_CELLS = 2;
const REVIEW_FRAMES = 4;
/** Seconds an individual takes to appear or go, and a kind when the moment changes. */
const APPEAR_S = 0.7;
const MOMENT_S = 1.2;
/** The camera's surroundings moved this far (m) between frames: start afresh. */
const TELEPORT_M = 250;
/** The anchor of the positions follows the camera in steps of this, m. */
const ANCHOR_M = 300;
/** Wind carries leaves at this share of its speed, at most so fast (m/s). */
const DRIFT = 0.3;
const DRIFT_MAX = 2.2;

export interface AmbientFrame {
  readonly camera: THREE.PerspectiveCamera;
  /** Viewport height in CSS pixels. */
  readonly height: number;
  /** Camera distance to the point it looks at, m. */
  readonly rangeM: number;
  /** Frame time, seconds of real time. */
  readonly dt: number;
  /** The world's time stands still: what flies stays where it is, wings keep beating. */
  readonly paused: boolean;
  readonly yearFraction: number;
  /** Sun and weather at the view centre. */
  readonly moment: AmbientMoment;
  /** Wind there, world axes, m/s. */
  readonly wind: THREE.Vector3;
  /** False: nothing is shown (an overlay, the planet is still loading). */
  readonly show: boolean;
}

export interface AmbientStats {
  /** Individuals held per kind (registry order), and drawn in all. */
  readonly counts: Readonly<Record<string, number>>;
  readonly instances: number;
  readonly triangles: number;
  readonly drawCalls: number;
  /** Share of each kind that is out now. */
  readonly activity: Readonly<Record<string, number>>;
  readonly cells: number;
  readonly updateMs: number;
}

export interface AmbientLayerOptions {
  readonly radius: number;
  readonly seed: number | string;
  readonly uniforms: PlanetUniforms;
  readonly surfaceAt: SurfaceAt;
  readonly surfaceHeight: HeightFn;
  readonly kinds?: readonly AmbientKind[];
}

export interface AmbientLayer {
  readonly object: THREE.Object3D;
  /** The planet to live on; null (the start) = none. Forgets everyone. */
  setWorld(world: AmbientWorld | null): void;
  /** Once per frame, after the camera and the terrain cover are up to date. */
  update(frame: AmbientFrame): void;
  /** Triangles to take off the vegetation's budget: fixed while near the ground, else 0. */
  readonly reservedTriangles: number;
  /** Counters (a fresh object per read). */
  readonly stats: AmbientStats;
  /**
   * While the planet loads: runs the layer on a made-up place and has `draw` put its shader to use
   * once (the picture is thrown away), then forgets it all, so the first insects do not cost a slow
   * frame. Call it every frame, instead of `update`, until it returns true.
   */
  warmUp(at: THREE.Vector3, draw: (object: THREE.Object3D, camera: THREE.Camera) => void): boolean;
  /** Gives up a warm-up that takes too long; `update` may follow. */
  stopWarmUp(): void;
  dispose(): void;
}

/** Updates of the warm-up, and the main-thread time (ms) per call after which it takes a break. */
const WARM_UP_UPDATES = 12;
const WARM_UP_SLICE_MS = 3;

/** A place with a bit of everything, for the warm-up. */
const MADE_UP_WORLD: AmbientWorld = {
  biomeAt: () => Biome.Forest,
  waterAt: () => 'lake',
  coastAt: () => CoastType.Beach,
  coastExposureAt: () => 0,
  temperatureC: (_x, _y, _z, season) => 20 - 3 * (season ?? 0),
  vegetationAt: (_x, _y, _z, _season, out = {} as VegetationSample) => {
    out.grassCover = out.treeCover = 0.5;
    return out;
  },
};
const madeUpGround =
  (radius: number): SurfaceAt =>
  (x, y, z, _season, _rise, out) => {
    const depth = Math.sin(3000 * (x + y + z)) > 0 ? 1.6 : -5;
    out.r = radius * (1 - depth / M);
    out.nx = x;
    out.ny = y;
    out.nz = z;
    out.seaDepthM = depth;
    out.localDepthM = out.flow = out.ribbon = 0;
    return true;
  };

/** Points of a disc of `reach`, nearest first: x, y and distance. */
function discPoints(reach: number, step: number): Float64Array {
  const n = Math.ceil(reach / step);
  const list: number[][] = [];
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const r = step * Math.hypot(i, j);
      if (r <= reach) list.push([i * step, j * step, r]);
    }
  }
  list.sort((a, b) => (a[2] as number) - (b[2] as number));
  return Float64Array.from(list.flat());
}

const fall = (r: readonly [number, number], x: number): number => {
  const t = Math.min(1, Math.max(0, (x - r[0]) / (r[1] - r[0])));
  return 1 - t * t * (3 - 2 * t);
};

/** Individuals of one lattice, a packed list of records with their fades. `cells`: any keys. */
class Crowd {
  count = 0;
  readonly data: Float32Array;
  readonly cells: Int32Array;
  readonly ids: Int32Array;
  /** 1 = stays, 0 = is on its way out. */
  readonly wanted: Uint8Array;
  readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
    this.data = new Float32Array(limit * STRIDE);
    this.cells = new Int32Array(limit);
    this.ids = new Int32Array(limit);
    this.wanted = new Uint8Array(limit);
  }

  /** Brings a cell's records in line with its brood; newcomers start at opacity `from`. */
  settle(cell: number, brood: Brood, from: number): void {
    const { data, ids } = this;
    for (let i = 0; i < this.count; i++) {
      if (this.cells[i] !== cell) continue;
      let k = 0;
      while (k < brood.count && brood.ids[k] !== ids[i]) k++;
      if (k === brood.count) {
        this.wanted[i] = 0;
        continue;
      }
      const alpha = data[i * STRIDE + AT_STATE + 1] as number;
      data.set(brood.data.subarray(k * STRIDE, (k + 1) * STRIDE), i * STRIDE);
      data[i * STRIDE + AT_STATE + 1] = alpha;
      this.wanted[i] = 1;
      brood.ids[k] = -1;
    }
    for (let k = 0; k < brood.count && this.count < this.limit; k++) {
      if (brood.ids[k] === -1) continue;
      const i = this.count++;
      data.set(brood.data.subarray(k * STRIDE, (k + 1) * STRIDE), i * STRIDE);
      data[i * STRIDE + AT_STATE + 1] = from;
      this.cells[i] = cell;
      ids[i] = brood.ids[k] as number;
      this.wanted[i] = 1;
    }
  }

  /** Sends away everyone outside `cells`. */
  keepOnly(cells: ReadonlySet<number>): void {
    for (let i = 0; i < this.count; i++) {
      if (!cells.has(this.cells[i] as number)) this.wanted[i] = 0;
    }
  }

  dismiss(cell: number): void {
    for (let i = 0; i < this.count; i++) if (this.cells[i] === cell) this.wanted[i] = 0;
  }

  /** Drops a kind at once (it must be out of sight). */
  dropKind(row: number): void {
    for (let i = this.count - 1; i >= 0; i--) {
      if (this.data[i * STRIDE + AT_STATE] === row) this.#remove(i);
    }
  }

  /** Drops a cell's records at once (they must be out of sight). */
  drop(cell: number): void {
    for (let i = this.count - 1; i >= 0; i--) if (this.cells[i] === cell) this.#remove(i);
  }

  /** Moves the fades on by `step`; true if anything changed. */
  fade(step: number): boolean {
    let changed = false;
    for (let i = this.count - 1; i >= 0; i--) {
      const at = i * STRIDE + AT_STATE + 1;
      const alpha = this.data[at] as number;
      if (this.wanted[i] === 1) {
        if (alpha >= 1) continue;
        this.data[at] = Math.min(1, alpha + step);
      } else if (alpha - step <= 0) this.#remove(i);
      else this.data[at] = alpha - step;
      changed = true;
    }
    return changed;
  }

  shift(x: number, y: number, z: number): void {
    for (let i = 0; i < this.count; i++) {
      const at = i * STRIDE + AT_POS;
      this.data[at] = (this.data[at] as number) + x;
      this.data[at + 1] = (this.data[at + 1] as number) + y;
      this.data[at + 2] = (this.data[at + 2] as number) + z;
    }
  }

  #remove(i: number): void {
    const last = --this.count;
    if (i === last) return;
    this.data.copyWithin(i * STRIDE, last * STRIDE, (last + 1) * STRIDE);
    this.cells[i] = this.cells[last] as number;
    this.ids[i] = this.ids[last] as number;
    this.wanted[i] = this.wanted[last] as number;
  }
}

/** The cells around a point: those to fill (nearest first) and those to keep. */
class Neighbourhood {
  readonly #points: Float64Array;
  readonly #reach: number;
  readonly #n: number;
  /** Cells to fill, nearest first. */
  readonly near: number[] = [];
  readonly keep = new Set<number>();

  constructor(n: number, reach: readonly [number, number], step: number) {
    this.#n = n;
    this.#reach = reach[0];
    this.#points = discPoints(reach[1], step);
  }

  /** Around the unit direction (x, y, z). */
  look(x: number, y: number, z: number): void {
    this.near.length = 0;
    this.keep.clear();
    const l = Math.sqrt(x * x + z * z) || 1;
    const ex = z / l;
    const ez = -x / l;
    const nx = y * ez;
    const ny = z * ex - x * ez;
    const nz = -y * ex;
    const p = this.#points;
    for (let k = 0; k < p.length; k += 3) {
      const a = (p[k] as number) / M;
      const b = (p[k + 1] as number) / M;
      const dx = x + a * ex + b * nx;
      const dy = y + b * ny;
      const dz = z + a * ez + b * nz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const cell = cellAt(this.#n, dx / d, dy / d, dz / d);
      if (this.keep.has(cell)) continue;
      this.keep.add(cell);
      if ((p[k + 2] as number) <= this.#reach) this.near.push(cell);
    }
  }
}

export function createAmbientLayer(options: AmbientLayerOptions): AmbientLayer {
  const { radius, uniforms, surfaceAt, surfaceHeight } = options;
  const kinds = options.kinds ?? AMBIENT_KINDS;
  const seed = typeof options.seed === 'number' ? options.seed >>> 0 : hashString(options.seed);
  const skyRows = kinds.flatMap((k, i) => (k.motion === 'fly' ? [i] : []));

  const { material, uniforms: own, shapes } = createAmbientMaterial(kinds, uniforms);
  const geometry = animalGeometry(AMBIENT_VERTICES_EACH);
  const pool = new InstancePool({
    name: 'ambient',
    geometry,
    material,
    attributes: AMBIENT_ATTRIBUTES,
    capacity: GROUND_LIMIT + SKY_LIMIT,
  });
  pool.mesh.visible = false;
  // Over the clouds (which are far behind it), under rain and snow.
  pool.mesh.renderOrder = 25;

  const ground = new Crowd(GROUND_LIMIT);
  const sky = new Crowd(SKY_LIMIT);
  const groundCells = new Neighbourhood(GROUND_CELLS, GROUND_REACH, GROUND_STEP);
  const skyCells = new Neighbourhood(SKY_CELLS, SKY_REACH, SKY_STEP);
  /** Ground cells that have been filled, in turn for review. */
  const filled: number[] = [];
  const isFilled = new Set<number>();
  /** Flight in the air per sky cell and kind. */
  const flights = new Map<number, number>();
  const nowhere: ReadonlySet<number> = new Set();
  const brood = createBrood();
  const blend = [0, 0, 0, 0];
  const trend = [0, 0, 0, 0];
  const anchor = { x: 0, y: 0, z: 0 };
  let context: BroodContext | null = null;

  let world: AmbientWorld | null = null;
  let clock = 0;
  let live = 0;
  let rate = 1;
  let frame = 0;
  let cursor = 0;
  let active = false;
  let dirty = false;
  let lastSeason = Number.NaN;
  let updateMs = 0;
  let warmth = 0;
  let warming = false;
  /** Where the neighbourhoods were last looked up (unit directions). */
  const lookedG = new THREE.Vector3(Number.NaN);
  const lookedS = new THREE.Vector3(Number.NaN);
  const eye = new THREE.Vector3();
  const up = new THREE.Vector3();
  const facing = new THREE.Vector3();
  const spot = new THREE.Vector3();
  const drift = new THREE.Vector3();
  /** Smoothed share of each kind that is out, before the altitude fade. */
  const out = new Float32Array(kinds.length).fill(Number.NaN);
  const activity = own.uActivity.value;
  /** Kinds that are out, or about to be: only they take up places. */
  const awake = new Uint8Array(kinds.length);

  const forget = (): void => {
    ground.count = 0;
    sky.count = 0;
    filled.length = 0;
    isFilled.clear();
    flights.clear();
    lookedG.setScalar(Number.NaN);
    lookedS.setScalar(Number.NaN);
    // The moment is another one there: no easing from the old one.
    out.fill(Number.NaN);
    dirty = true;
  };
  const sleep = (): void => {
    if (active) forget();
    active = false;
    pool.mesh.visible = false;
  };
  /** Forgets the made-up place of the warm-up. */
  const endWarmUp = (): void => {
    warmth = WARM_UP_UPDATES;
    if (!warming) return;
    warming = false;
    context = null;
    clock = live = 0;
    rate = 1;
    lastSeason = Number.NaN;
    sleep();
    pack();
    dirty = false;
    pool.mesh.visible = false;
  };

  /** The unit direction `metres` ahead of the camera (less when it looks down) into `spot`. */
  const ahead = (metres: number): void => {
    spot
      .copy(up)
      .addScaledVector(facing, metres / M)
      .normalize();
  };
  const metresBetween = (a: THREE.Vector3, b: THREE.Vector3): number => a.distanceTo(b) * M;

  const fillGround = (c: BroodContext): void => {
    let left = NEW_CELLS;
    let tried = 0;
    for (const cell of groundCells.near) {
      if (left === 0 || tried > 8) break;
      if (isFilled.has(cell)) continue;
      tried++;
      // Not drawn yet: a later frame tries again, the cells behind it go first.
      if (!groundBrood(c, cell, brood)) continue;
      left--;
      isFilled.add(cell);
      filled.push(cell);
      if (brood.count === 0) continue;
      ground.settle(cell, brood, 0);
      dirty = true;
    }
  };

  /** Lets go of cells left behind and looks at one of the others again. */
  const reviewGround = (c: BroodContext, moved: boolean): void => {
    if (moved) {
      let n = 0;
      for (const cell of filled) {
        if (groundCells.keep.has(cell)) {
          filled[n++] = cell;
          continue;
        }
        isFilled.delete(cell);
      }
      filled.length = n;
      ground.keepOnly(groundCells.keep);
    }
    if (frame % REVIEW_FRAMES !== 0 || filled.length === 0) return;
    cursor = (cursor + 1) % filled.length;
    const cell = filled[cursor] as number;
    if (!groundBrood(c, cell, brood)) return;
    ground.settle(cell, brood, 0);
    dirty = true;
  };

  /** Sends the flights on their way whose time has come. */
  const updateFlights = (c: BroodContext, moved: boolean): void => {
    if (moved) {
      for (const key of flights.keys()) {
        if (skyCells.keep.has(Math.floor(key / kinds.length))) continue;
        flights.delete(key);
        sky.dismiss(key);
      }
    }
    for (const cell of skyCells.near) {
      for (const row of skyRows) {
        const key = cell * kinds.length + row;
        const flight = flightNumber(seed, kinds[row] as AmbientKind, cell, clock);
        const before = flights.get(key);
        if (before === flight) continue;
        flights.set(key, flight);
        // The end of one way and the start of the next are out of sight.
        if (before !== undefined) sky.drop(key);
        skyBrood(c, row, cell, flight, brood);
        sky.settle(key, brood, before !== undefined ? 1 : 0);
        dirty = true;
        return;
      }
    }
  };

  /** Notes which kinds are out; those that went make room, the cells are filled again for others. */
  const updateAwake = (): void => {
    let more = false;
    for (let i = 0; i < kinds.length; i++) {
      const now = (out[i] as number) > 0 ? 1 : 0;
      if (now === awake[i]) continue;
      awake[i] = now;
      if ((kinds[i] as AmbientKind).motion === 'fly') continue;
      if (now === 1) more = true;
      else {
        ground.dropKind(i);
        dirty = true;
      }
    }
    if (!more) return;
    filled.length = 0;
    isFilled.clear();
  };

  const pack = (): void => {
    pool.begin();
    const n = ground.count + sky.count;
    pool.reserve(n);
    let offset = 0;
    for (const spec of AMBIENT_ATTRIBUTES) {
      const to = pool.array(spec.name);
      const size = spec.itemSize;
      let w = 0;
      for (const crowd of [ground, sky]) {
        const { data } = crowd;
        for (let i = 0; i < crowd.count; i++) {
          for (let k = 0; k < size; k++) to[w++] = data[i * STRIDE + offset + k] as number;
        }
      }
      offset += size;
    }
    pool.end();
  };

  const update = (f: AmbientFrame): void => {
    const t0 = performance.now();
    if (!world || !f.show || !(f.rangeM < AMBIENT_RANGE_M)) {
      sleep();
      updateMs = 0;
      return;
    }
    frame++;
    const dt = Math.min(0.25, Math.max(0, f.dt));
    active = true;

    // Clocks: motion eases to a stop while the world is paused and never runs faster than real
    // time, however fast the world goes.
    rate = approach(rate, f.paused ? 0 : 1, dt, 0.25);
    clock += dt * rate;
    live += dt;
    own.uClock.value.set(
      (clock % AMBIENT_WRAP_S) / AMBIENT_WRAP_S,
      (live % AMBIENT_WRAP_S) / AMBIENT_WRAP_S,
    );

    const { camera } = f;
    eye.copy(camera.position).divideScalar(radius);
    up.copy(eye).normalize();
    camera.getWorldDirection(facing);
    // Along the ground, as long as the camera is tilted.
    facing.addScaledVector(up, -facing.dot(up));

    const inFront = Math.min(GROUND_AHEAD[1], Math.max(GROUND_AHEAD[0], 0.95 * f.rangeM));
    ahead(SKY_AHEAD);
    if (metresBetween(spot, lookedS) > TELEPORT_M) forget();

    // Who is out: eased in real time, so nothing flickers when days pass in seconds.
    const nearGround = fall(GROUND_RANGE_M, f.rangeM);
    const nearSky = fall(SKY_RANGE_M, f.rangeM);
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i] as AmbientKind;
      const to = momentWeight(kind, f.moment);
      const from = out[i] as number;
      const step = dt / MOMENT_S;
      out[i] = from === from ? Math.min(from + step, Math.max(from - step, to)) : to;
      activity[i] = (out[i] as number) * (kind.motion === 'fly' ? nearSky : nearGround);
    }

    updateAwake();

    if (seasonChanged(f.yearFraction)) {
      seasonBlendWeights(f.yearFraction, blend);
      seasonTrendWeights(f.yearFraction, trend);
    }
    const c = (context ??= {
      seed,
      kinds,
      awake,
      world,
      surfaceAt: warming ? madeUpGround(radius) : surfaceAt,
      surfaceHeight,
      radius,
      season: { blend, trend },
      seasonW: uniforms.values.uSeasonW.value,
      get riverRise() {
        return uniforms.values.uRiverRise.value;
      },
      anchor,
    });

    if (ground.count + sky.count === 0) {
      anchor.x = eye.x;
      anchor.y = eye.y;
      anchor.z = eye.z;
    } else if (Math.hypot(eye.x - anchor.x, eye.y - anchor.y, eye.z - anchor.z) * M > ANCHOR_M) {
      const [x, y, z] = [anchor.x - eye.x, anchor.y - eye.y, anchor.z - eye.z];
      for (const crowd of [ground, sky]) crowd.shift(x * M, y * M, z * M);
      anchor.x = eye.x;
      anchor.y = eye.y;
      anchor.z = eye.z;
      dirty = true;
    }

    if (nearGround > 0) {
      ahead(inFront);
      const moved = !(metresBetween(spot, lookedG) < 4);
      if (moved) {
        lookedG.copy(spot);
        groundCells.look(spot.x, spot.y, spot.z);
      }
      reviewGround(c, moved);
      fillGround(c);
    } else if (filled.length > 0) {
      ground.keepOnly(nowhere);
      filled.length = 0;
      isFilled.clear();
      lookedG.setScalar(Number.NaN);
    }
    ahead(SKY_AHEAD);
    const moved = !(metresBetween(spot, lookedS) < 30);
    if (moved) {
      lookedS.copy(spot);
      skyCells.look(spot.x, spot.y, spot.z);
    }
    updateFlights(c, moved);

    if (ground.fade(dt / APPEAR_S)) dirty = true;
    if (sky.fade(dt / APPEAR_S)) dirty = true;
    if (dirty) pack();
    dirty = false;

    own.uAnchor.value.set((anchor.x - eye.x) * M, (anchor.y - eye.y) * M, (anchor.z - eye.z) * M);
    own.uFocal.value = 0.5 * f.height * (camera.projectionMatrix.elements[5] as number);
    const blow = f.wind.length();
    const carry = blow > 0 ? Math.min(DRIFT, DRIFT_MAX / blow) : 0;
    drift.copy(f.wind).multiplyScalar(carry);
    own.uDrift.value.lerp(drift, 1 - Math.exp(-dt / 1.5));
    pool.mesh.visible = pool.count > 0 && activity.some((a) => a > 0);
    updateMs = performance.now() - t0;
  };

  const seasonChanged = (yearFraction: number): boolean => {
    if (Math.abs(yearFraction - lastSeason) < 1e-4) return false;
    lastSeason = yearFraction;
    return true;
  };

  return {
    object: pool.mesh,
    setWorld(next) {
      world = next;
      context = null;
      warming = false;
      sleep();
      forget();
    },
    update,
    get reservedTriangles() {
      return active && !warming ? AMBIENT_TRIANGLES : 0;
    },
    get stats() {
      const counts: Record<string, number> = {};
      const shares: Record<string, number> = {};
      kinds.forEach((k, i) => {
        counts[k.key] = 0;
        shares[k.key] = active ? (activity[i] as number) : 0;
      });
      for (const crowd of [ground, sky]) {
        for (let i = 0; i < crowd.count; i++) {
          const key = (kinds[crowd.data[i * STRIDE + AT_STATE] as number] as AmbientKind).key;
          counts[key] = (counts[key] as number) + 1;
        }
      }
      const drawn = pool.mesh.visible;
      return {
        counts,
        instances: drawn ? pool.count : 0,
        triangles: drawn ? pool.triangles : 0,
        drawCalls: drawn ? 1 : 0,
        activity: shares,
        cells: filled.length,
        updateMs,
      };
    },
    warmUp(at, draw) {
      if (warmth === WARM_UP_UPDATES) return true;
      const start = performance.now();
      const real = world;
      if (!warming) sleep();
      world = MADE_UP_WORLD;
      if (!warming) context = null;
      warming = true;
      const camera = new THREE.PerspectiveCamera(50, 0.5, 1e-6, 10);
      camera.up.copy(at).normalize();
      camera.position.copy(camera.up).multiplyScalar(radius * (1 + 20 / M));
      camera.lookAt(camera.up.x, camera.up.y + 0.01, camera.up.z);
      camera.updateMatrixWorld();
      do {
        update({
          camera,
          height: 800,
          rangeM: 60,
          dt: 0.1,
          paused: false,
          yearFraction: 0.5,
          moment: { sun: 0.8, precipitationMm: 0, snow: 0, windMps: 3, airC: 20 },
          wind: drift,
          show: true,
        });
        warmth++;
      } while (warmth < WARM_UP_UPDATES && performance.now() - start < WARM_UP_SLICE_MS);
      const done = warmth === WARM_UP_UPDATES;
      if (done) {
        pool.mesh.visible = true;
        draw(pool.mesh, camera);
        endWarmUp();
      }
      pool.mesh.visible = false;
      world = real;
      return done;
    },
    stopWarmUp: endWarmUp,
    dispose() {
      pool.dispose();
      geometry.dispose();
      material.dispose();
      shapes.dispose();
    },
  };
}
