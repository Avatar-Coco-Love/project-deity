/**
 * The groups as shown (M3-08): follows `SimView.wildlife` and turns its snapshots into smooth
 * tracks. The sim hands over a new snapshot every 100 ticks or more; a track moves between the last
 * two like `herdPoses`, through a critically damped spring that hides late or skipped snapshots at
 * 100x, and fades and eases what the sim changes in steps: groups that appear or go, and sizes.
 * Pure: reads the view, never writes it. See docs/ARCHITECTURE.md, "Wildlife rendering".
 */

import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { Tick } from '../../shared/types';
import type { HerdState } from '../../sim/wildlife/rest';
import { type WildlifeSnapshot, type WildlifeView, wildlifeBlend } from '../../sim/wildlife/view';

/** Seconds a group takes to fade in or out. */
export const GROUP_FADE_S = 1.2;
/** Time constant (s) of a changing size. */
const SIZE_TAU_S = 1.2;
/** Spring time (s) of the displayed position. */
const POSITION_SMOOTH_S = 0.35;
/** Time constant (s) of the direction a group faces. */
const TURN_TAU_S = 0.8;
/** A group farther than this from where it should be (m) starts afresh instead of racing there. */
const LOST_M = 2500;
/** Sim seconds of the way behind a group that its trail covers. */
const TRAIL_SIM_S = 140;
/**
 * New groups taken over per update: the first snapshot brings hundreds, spread over some frames
 * (they fade in, so nobody sees the order).
 */
export const NEW_TRACKS_PER_UPDATE = 24;
/** Fastest animation, in times real time: at 10x and 100x animals do not move their legs faster. */
export const MAX_ANIMATION_RATE = 2;

/** The snapshots a display needs. */
export type HerdsView = Pick<WildlifeView, 'previous' | 'current'>;

/** One group on screen. Written by {@link HerdTracks}; unit vectors and radii as in the sim. */
export interface HerdTrack {
  readonly id: number;
  readonly species: number;
  /** Displayed position (unit direction). */
  x: number;
  y: number;
  z: number;
  /** Velocity of the displayed position, radii per second of real time. */
  vx: number;
  vy: number;
  vz: number;
  /** Unit tangent it faces; kept while paused. */
  fx: number;
  fy: number;
  fz: number;
  /** A tangent axis of the formation, carried along without turning. */
  ex: number;
  ey: number;
  ez: number;
  /** Where its trail ends (unit direction, a while behind the group). */
  bx: number;
  by: number;
  bz: number;
  /** Displayed size, easing toward the sim's. */
  size: number;
  /** Latest size in the sim. */
  target: number;
  /** 0 absent .. 1 there. */
  fade: number;
  /** The sim no longer has it: fades out where it was last seen. */
  gone: boolean;
  /** What it does on its way to the sim's latest position. */
  state: HerdState;
}

interface Track extends HerdTrack {
  ax: number;
  ay: number;
  az: number;
  cx: number;
  cy: number;
  cz: number;
  seen: number;
}

/** Fraction of the way to a target after `dt` with time constant `tau`. */
const ease = (dt: number, tau: number): number => (dt > 0 ? 1 - Math.exp(-dt / tau) : 0);

export class HerdTracks {
  /** Every group shown, the fading ones included. */
  readonly list: Track[] = [];
  readonly #byId = new Map<number, Track>();
  readonly #before = new Map<number, number>();
  #snapshot: WildlifeSnapshot | null = null;
  #syncs = 0;
  /** Groups of the snapshot are still to be taken over. */
  #pending = false;
  #tick = Number.NaN;
  /** Animation clock (s): real time while the sim runs, stopped while it is paused. */
  animation = 0;
  /** Its current rate; eases to 0 on pause. */
  rate = 0;
  /** Sim time over real time in the last update, not capped. */
  speed = 0;
  /** True if the sim's time did not move in the last update. */
  paused = true;

  get(id: number): HerdTrack | undefined {
    return this.#byId.get(id);
  }

  /** Follows `view` (null: everything fades out) to `renderTick`, `dt` real seconds later. */
  update(view: HerdsView | null, renderTick: Tick, dt: number): void {
    const ticks = Number.isFinite(this.#tick) ? Math.max(0, renderTick - this.#tick) : 0;
    this.#tick = renderTick;
    if (dt > 0) {
      this.paused = ticks === 0;
      this.speed = ticks / SIM_TICKS_PER_SECOND / dt;
      const rate = Math.min(MAX_ANIMATION_RATE, this.speed);
      this.rate += (rate - this.rate) * ease(dt, 0.3);
      if (this.rate < 1e-3) this.rate = 0;
      this.animation += this.rate * dt;
    }
    if (view && (this.#pending || view.current !== this.#snapshot)) this.#sync(view);
    if (!view && this.#snapshot) {
      this.#snapshot = null;
      this.#pending = false;
      for (const t of this.list) t.gone = true;
    }
    const w = view ? wildlifeBlend(view, renderTick) : 1;
    const trail = ease(ticks / SIM_TICKS_PER_SECOND, TRAIL_SIM_S);
    let kept = 0;
    for (const t of this.list) {
      const step = dt / GROUP_FADE_S;
      t.fade = Math.min(1, Math.max(0, t.fade + (t.gone ? -step : step)));
      if (t.gone && t.fade === 0) {
        if (this.#byId.get(t.id) === t) this.#byId.delete(t.id);
        continue;
      }
      this.list[kept++] = t;
      t.size += (t.target - t.size) * ease(dt, SIZE_TAU_S);
      this.#move(t, w, dt, trail);
    }
    this.list.length = kept;
  }

  /** Takes over a new snapshot. */
  #sync(view: HerdsView): void {
    this.#snapshot = view.current;
    this.#syncs++;
    this.#pending = false;
    let room = NEW_TRACKS_PER_UPDATE;
    const before = view.previous.herds;
    const now = view.current.herds;
    this.#before.clear();
    for (let i = 0; i < before.count; i++) this.#before.set(before.ids[i] as number, i);
    for (let j = 0; j < now.count; j++) {
      const id = now.ids[j] as number;
      const i = this.#before.get(id);
      const from = i === undefined ? now.positions : before.positions;
      const a = 3 * (i ?? j);
      const ax = from[a] as number;
      const ay = from[a + 1] as number;
      const az = from[a + 2] as number;
      const size = now.sizes[j] as number;
      let t = this.#byId.get(id);
      if (!t || t.gone) {
        if (room-- <= 0) {
          this.#pending = true;
          continue;
        }
        const fx = now.headings[3 * j] as number;
        const fy = now.headings[3 * j + 1] as number;
        const fz = now.headings[3 * j + 2] as number;
        t = {
          id,
          species: now.species[j] as number,
          x: ax,
          y: ay,
          z: az,
          vx: 0,
          vy: 0,
          vz: 0,
          fx,
          fy,
          fz,
          ex: fx,
          ey: fy,
          ez: fz,
          bx: ax,
          by: ay,
          bz: az,
          size,
          target: size,
          fade: 0,
          gone: false,
          state: now.states[j] as HerdState,
          ax,
          ay,
          az,
          cx: ax,
          cy: ay,
          cz: az,
          seen: 0,
        };
        this.#byId.set(id, t);
        this.list.push(t);
      }
      t.ax = ax;
      t.ay = ay;
      t.az = az;
      t.cx = now.positions[3 * j] as number;
      t.cy = now.positions[3 * j + 1] as number;
      t.cz = now.positions[3 * j + 2] as number;
      t.target = size;
      t.state = now.states[j] as HerdState;
      t.seen = this.#syncs;
    }
    for (const t of this.list) if (t.seen !== this.#syncs) t.gone = true;
  }

  #move(t: Track, w: number, dt: number, trail: number): void {
    if (!(dt > 0)) return;
    let gx = t.ax + (t.cx - t.ax) * w;
    let gy = t.ay + (t.cy - t.ay) * w;
    let gz = t.az + (t.cz - t.az) * w;
    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    gx /= gl;
    gy /= gl;
    gz /= gl;
    const dx = t.x - gx;
    const dy = t.y - gy;
    const dz = t.z - gz;
    if (dx * dx + dy * dy + dz * dz > (LOST_M / PLANET_RADIUS_M) ** 2) {
      t.x = t.bx = gx;
      t.y = t.by = gy;
      t.z = t.bz = gz;
      t.vx = t.vy = t.vz = 0;
      t.fade = 0;
    } else {
      // Critically damped spring (exact step, so any frame rate gives the same path).
      const o = 2 / POSITION_SMOOTH_S;
      const e = Math.exp(-o * dt);
      const jx = (t.vx + o * dx) * dt;
      const jy = (t.vy + o * dy) * dt;
      const jz = (t.vz + o * dz) * dt;
      t.vx = (t.vx - o * jx) * e;
      t.vy = (t.vy - o * jy) * e;
      t.vz = (t.vz - o * jz) * e;
      t.x = gx + (dx + jx) * e;
      t.y = gy + (dy + jy) * e;
      t.z = gz + (dz + jz) * e;
      const l = Math.sqrt(t.x * t.x + t.y * t.y + t.z * t.z);
      t.x /= l;
      t.y /= l;
      t.z /= l;
    }
    // Face the way it goes; while paused, or as good as still, keep facing the same way.
    let { fx, fy, fz } = t;
    const v = Math.sqrt(t.vx * t.vx + t.vy * t.vy + t.vz * t.vz);
    if (!this.paused && v * PLANET_RADIUS_M > 0.02) {
      const k = ease(dt, TURN_TAU_S);
      fx += (t.vx / v - fx) * k;
      fy += (t.vy / v - fy) * k;
      fz += (t.vz / v - fz) * k;
    }
    const f = fx * t.x + fy * t.y + fz * t.z;
    fx -= f * t.x;
    fy -= f * t.y;
    fz -= f * t.z;
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
    // A full about-turn passes through 0: turn aside from it.
    if (fl > 1e-3) {
      t.fx = fx / fl;
      t.fy = fy / fl;
      t.fz = fz / fl;
    } else {
      const { fx: ox, fy: oy, fz: oz } = t;
      t.fx = t.y * oz - t.z * oy;
      t.fy = t.z * ox - t.x * oz;
      t.fz = t.x * oy - t.y * ox;
    }
    const d = t.ex * t.x + t.ey * t.y + t.ez * t.z;
    const ex = t.ex - d * t.x;
    const ey = t.ey - d * t.y;
    const ez = t.ez - d * t.z;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    t.ex = ex / el;
    t.ey = ey / el;
    t.ez = ez / el;
    t.bx += (t.x - t.bx) * trail;
    t.by += (t.y - t.by) * trail;
    t.bz += (t.z - t.bz) * trail;
  }
}
