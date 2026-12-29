/**
 * Herds, packs, flocks and shoals (M3-07): a bounded set of moving groups derived from the region
 * populations. Every populated region belongs to the nearest group of its species that can reach
 * it (its range), and a group's size is the sum of the animals in its range, so the groups always
 * add up to the region numbers. Groups walk toward well-populated regions of their range, and the
 * range follows the animals as they migrate. Land animals rest and sleep, and keep clear of the
 * settlements (M5-68). See docs/ARCHITECTURE.md, "Wildlife".
 */

import { localEastNorth } from '../../shared/cubeSphere';
import type { Vec3 } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { PlanetGrid } from '../../world/planetGrid';
import { type SpeciesHabitat, regionSizeM } from './habitat';
import type { KeepOut } from './keepOut';
import type { Navigation } from './navigation';
import { HerdState, herdStateAt } from './rest';
import type { SpeciesInfo } from './species';

/** One group. Mutable, owned by the model; snapshots copy it. */
export interface Herd {
  /** Unique for the life of the world, increasing. */
  readonly id: number;
  readonly species: number;
  /** Animals (fractional; round for display). */
  size: number;
  /** Unit direction of the position. */
  x: number;
  y: number;
  z: number;
  /** Unit tangent: the direction last walked. */
  hx: number;
  hy: number;
  hz: number;
  /** Goal: active region index of the species (-1 none), kept until `goalUntil` (step). */
  goal: number;
  goalUntil: number;
  /** Where it is heading now: the next region on the way to the goal, as a unit direction. */
  readonly way: Float64Array;
  /** Which region of that way it is heading for: 1 = the first after the one it stood in. */
  leg: number;
  /** 1 while travelling, 0 when grazing around the goal. */
  travelling: boolean;
  /** What it did in the last step. */
  state: HerdState;
}

/** Distance (m) from the goal within which a group stops travelling and grazes. */
const ARRIVE_M = 60;
/** Share of the travel speed while grazing. */
const GRAZE_PACE = 0.25;
/** A goal is kept for 2 to 8 population steps. */
const GOAL_MIN_STEPS = 2;
const GOAL_VARY_STEPS = 6;
/** Turns (radians) tried in order when the way ahead is blocked. */
const TURNS = [0, 0.4, -0.4, 0.9, -0.9, 1.6, -1.6, 2.4, -2.4, Math.PI];

/** Owner mark of an area without a group while {@link HerdKeeper.regroup} shares regions. */
const SCATTERED = -2;

const EN = new Float64Array(6);

/** Turns the heading of `h` by `angle` (radians) about its position. */
function turn(h: Herd, angle: number): void {
  const { x, y, z, hx, hy, hz } = h;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  h.hx = hx * c + (y * hz - z * hy) * s;
  h.hy = hy * c + (z * hx - x * hz) * s;
  h.hz = hz * c + (x * hy - y * hx) * s;
}

/** Points the heading along the tangent part of (x, y, z); unchanged if that is ~0. */
function aim(h: Herd, x: number, y: number, z: number): void {
  const d = x * h.x + y * h.y + z * h.z;
  const tx = x - d * h.x;
  const ty = y - d * h.y;
  const tz = z - d * h.z;
  const l = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (l < 1e-9) return;
  h.hx = tx / l;
  h.hy = ty / l;
  h.hz = tz / l;
}

/** The groups of one species. */
export interface HerdKeeper {
  readonly herds: Herd[];
  /** Index into {@link herds} owning each active region, -1 = no group (scattered animals). */
  readonly owner: Int32Array;
  /**
   * After a population step: splits large groups, drops small ones, shares out the regions, sets
   * the sizes and picks goals. `step` = the movement step index. Returns how many were founded.
   */
  regroup(step: number): number;
  /** One movement step of `seconds`, with the sun (unit direction) as it is at its end. */
  move(step: number, seconds: number, sun: Vec3): void;
  /** The homes of `keepOut` changed: goals and ways lead round them from now on. */
  villagesChanged(step: number): void;
}

export function createHerdKeeper(options: {
  readonly species: SpeciesInfo;
  readonly speciesId: number;
  readonly habitat: SpeciesHabitat;
  readonly counts: Float64Array;
  readonly grid: PlanetGrid;
  readonly nav: Navigation;
  /** The ground of the settlements, shared by all species; only land animals keep out of it. */
  readonly keepOut: KeepOut;
  /** Stream seed (`rng.fork('wildlife').seed`); every draw is a hash of it, the id and the step. */
  readonly seed: number;
  /** Movement steps per population step. */
  readonly populationEvery: number;
  /** Length of a movement step in sim seconds. */
  readonly stepSeconds: number;
  readonly nextId: () => number;
}): HerdKeeper {
  const { species, speciesId, habitat, counts, grid, nav, keepOut, seed, nextId } = options;
  const { populationEvery, stepSeconds } = options;
  const { count, regions, indexOf, neighbours } = habitat;
  const { centers } = grid;
  // How far from the middle of its animals a group picks goals: about what it walks while it keeps
  // one, and at least two regions.
  const goalSeconds = (GOAL_MIN_STEPS + GOAL_VARY_STEPS / 2) * populationEvery * stepSeconds;
  const reachM = Math.max(species.speedMps * goalSeconds, 2 * regionSizeM(grid.n));
  const perReach2 = (PLANET_RADIUS_M / reachM) ** 2;
  const [minSize, maxSize] = species.group;
  const owner = new Int32Array(count).fill(-1);
  const hops = new Int32Array(count);
  const from = new Int32Array(count);
  const queue = new Int32Array(count);
  const point = new Float64Array(3);
  let herds: Herd[] = [];
  const onLand = species.medium === 'land';
  /** Active regions that are no goal: a settlement is where a group would stand. */
  const shut = new Uint8Array(count);
  const shutRegions = (): void => {
    if (!onLand) return;
    shut.fill(0);
    if (keepOut.homes.length === 0) return;
    for (let i = 0; i < count; i++) {
      if (!nav.anchor(species.medium, regions[i] as number, point)) continue;
      const [x, y, z] = point as unknown as [number, number, number];
      if (keepOut.at(x, y, z) >= 0) shut[i] = 1;
    }
  };
  shutRegions();

  /** Active region a group stands in, or beside; -1 when it left its habitat. */
  const homeOf = (h: Herd): number => {
    const r = grid.cellOf(h.x, h.y, h.z);
    const i = indexOf[r] as number;
    if (i >= 0) return i;
    for (let k = 0; k < 8; k++) {
      const m = grid.neighbours[8 * r + k] as number;
      if (m >= 0 && (indexOf[m] as number) >= 0) return indexOf[m] as number;
    }
    return -1;
  };

  const found = (region: number): Herd | null => {
    if (!nav.anchor(species.medium, regions[region] as number, point)) return null;
    if (onLand) {
      const [x, y, z] = point as unknown as [number, number, number];
      if (!keepOut.beside(point, { x, y, z }, { x, y, z })) return null;
    }
    const [x, y, z] = point as unknown as [number, number, number];
    const h: Herd = {
      id: nextId(),
      species: speciesId,
      size: 0,
      x,
      y,
      z,
      hx: 0,
      hy: 0,
      hz: 0,
      goal: -1,
      goalUntil: 0,
      way: Float64Array.of(x, y, z),
      leg: 1,
      travelling: false,
      state: HerdState.Moving,
    };
    localEastNorth(x, y, z, EN);
    aim(h, EN[3] as number, EN[4] as number, EN[5] as number);
    turn(h, 2 * Math.PI * hashToUnit(seed, h.id, 1));
    return h;
  };

  /** Breadth-first from every queued region over unowned ones; returns the queue length. */
  const flood = (tail: number): number => {
    for (let head = 0; head < tail; head++) {
      const i = queue[head] as number;
      for (let k = 0; k < 8; k++) {
        const j = neighbours[8 * i + k] as number;
        if (j < 0 || (owner[j] as number) !== -1) continue;
        owner[j] = owner[i] as number;
        hops[j] = (hops[i] as number) + 1;
        from[j] = i;
        queue[tail++] = j;
      }
    }
    return tail;
  };

  /** Makes `region` (unowned) the home of group `k` and starts a flood from it. */
  const settle = (region: number, k: number, tail: number): number => {
    owner[region] = k;
    hops[region] = 0;
    from[region] = region;
    queue[tail] = region;
    return tail + 1;
  };

  /** New groups next to the largest ones above `maxSize` (uses the last ranges). */
  const split = (): number => {
    const room = species.maxGroups - herds.length;
    if (room <= 0) return 0;
    const large = herds
      .map((h, k) => ({ h, k }))
      .filter(({ h }) => h.size > maxSize)
      .sort((a, b) => b.h.size - a.h.size || a.h.id - b.h.id)
      .slice(0, room);
    if (large.length === 0) return 0;
    // Its best-populated region some way off.
    const best = new Int32Array(herds.length).fill(-1);
    const top = new Float64Array(herds.length);
    for (let i = 0; i < count; i++) {
      const k = owner[i] as number;
      const v = (counts[i] as number) * Math.min(4, hops[i] as number);
      if (k >= 0 && v > (top[k] as number)) {
        top[k] = v;
        best[k] = i;
      }
    }
    let founded = 0;
    for (const { k } of large) {
      const h = (best[k] as number) >= 0 ? found(best[k] as number) : null;
      if (!h) continue;
      herds.push(h);
      founded++;
    }
    return founded;
  };

  /** Gives every region to its nearest group (founding ones where none reach) and sets sizes. */
  const share = (): number => {
    owner.fill(-1);
    const kept: Herd[] = [];
    let tail = 0;
    for (const h of herds) {
      const home = homeOf(h);
      // Of two groups in one region the older takes it over; fish leave water that froze.
      if (home < 0 || owner[home] !== -1 || !nav.canStand(species.medium, h.x, h.y, h.z)) continue;
      tail = settle(home, kept.length, tail);
      kept.push(h);
    }
    flood(tail);
    // Areas no group reaches (an island, a lake): found one where enough animals live.
    let founded = 0;
    for (let i = 0; i < count; i++) {
      if (owner[i] !== -1) continue;
      const end = flood(settle(i, SCATTERED, 0));
      if (kept.length >= species.maxGroups) continue;
      let sum = 0;
      let best = i;
      for (let q = 0; q < end; q++) {
        const j = queue[q] as number;
        sum += counts[j] as number;
        if ((counts[j] as number) > (counts[best] as number)) best = j;
      }
      if (sum < minSize) continue;
      let h = found(best);
      for (let q = 0; !h && q < end; q++) h = found((best = queue[q] as number));
      if (!h) continue;
      for (let q = 0; q < end; q++) owner[queue[q] as number] = -1;
      flood(settle(best, kept.length, 0));
      kept.push(h);
      founded++;
    }
    for (const h of kept) h.size = 0;
    for (let i = 0; i < count; i++) {
      const h = kept[owner[i] as number];
      if (h) h.size += counts[i] as number;
    }
    // Groups that shrank below half the minimum disperse; neighbours take their range next time.
    const index = new Int32Array(kept.length);
    herds = [];
    kept.forEach((h, k) => {
      const stays = h.size >= 0.5 * minSize;
      index[k] = stays ? herds.length : -1;
      if (stays) herds.push(h);
    });
    for (let i = 0; i < count; i++) {
      const k = owner[i] as number;
      owner[i] = k >= 0 ? (index[k] as number) : -1;
    }
    return founded;
  };

  /** Points a group with a goal to region `leg` of the way there. */
  const head = (h: Herd, leg: number): void => {
    h.leg = leg;
    let next = h.goal;
    if (species.medium !== 'air') {
      // Back along the flood path, which begins where the group stood at the population step.
      while ((hops[next] as number) > leg) next = from[next] as number;
    }
    if (!nav.anchor(species.medium, regions[next] as number, h.way)) {
      for (let a = 0; a < 3; a++) {
        h.way[a] = centers[3 * (regions[next] as number) + a] as number;
      }
    }
    if (!onLand) return;
    const c = 3 * (regions[h.goal] as number);
    const [x, y, z] = centers.subarray(c, c + 3) as unknown as [number, number, number];
    keepOut.beside(h.way, h, { x, y, z });
  };

  /** New goals where due, and the next point on the way to every goal. */
  const plan = (step: number): void => {
    const due = herds.map(
      (h, k) => h.goal < 0 || owner[h.goal] !== k || step >= h.goalUntil || shut[h.goal] === 1,
    );
    const best = new Int32Array(herds.length).fill(-1);
    const top = new Float64Array(herds.length);
    // Goals lie around the middle of the animals of the range, so groups move as those do.
    const middle = new Float64Array(3 * herds.length);
    for (let i = 0; i < count; i++) {
      const k = owner[i] as number;
      if (k < 0 || !due[k]) continue;
      for (let a = 0; a < 3; a++) {
        middle[3 * k + a] =
          (middle[3 * k + a] as number) +
          (counts[i] as number) * (centers[3 * (regions[i] as number) + a] as number);
      }
    }
    for (let k = 0; k < herds.length; k++) {
      const [x, y, z] = middle.subarray(3 * k, 3 * k + 3) as unknown as [number, number, number];
      const l = Math.hypot(x, y, z);
      // No middle (no animals, or spread evenly around the planet): the group's own place.
      const h = herds[k] as Herd;
      const clear = l > 1e-6 * h.size;
      middle[3 * k] = clear ? x / l : h.x;
      middle[3 * k + 1] = clear ? y / l : h.y;
      middle[3 * k + 2] = clear ? z / l : h.z;
    }
    for (let i = 0; i < count; i++) {
      const k = owner[i] as number;
      if (k < 0 || !due[k] || shut[i] === 1) continue;
      const c = 3 * (regions[i] as number);
      // Squared chord to the middle.
      let d2 = 0;
      for (let a = 0; a < 3; a++) {
        d2 += ((centers[c + a] as number) - (middle[3 * k + a] as number)) ** 2;
      }
      const luck = hashToUnit(seed, (herds[k] as Herd).id, regions[i] as number, step);
      const v = (counts[i] as number) * (0.2 + 0.8 * luck) * Math.exp(-d2 * perReach2);
      if (v > (top[k] as number)) {
        top[k] = v;
        best[k] = i;
      }
    }
    herds.forEach((h, k) => {
      if (due[k]) {
        h.goal = best[k] as number;
        const stay = GOAL_MIN_STEPS + Math.floor(GOAL_VARY_STEPS * hashToUnit(seed, h.id, step, 2));
        h.goalUntil = step + stay * populationEvery;
        h.travelling = true;
      }
      if (h.goal >= 0) head(h, 1);
    });
  };

  /** One step out of the ground of a settlement, awake or not; false if there is no way out. */
  const leave = (h: Herd, home: number, seconds: number): boolean => {
    const { x, y, z } = h;
    if (!keepOut.leave(home, h, species.speedMps * seconds)) return false;
    aim(h, h.x - x, h.y - y, h.z - z);
    h.state = HerdState.Moving;
    return true;
  };

  const walk = (h: Herd, step: number, seconds: number, sun: Vec3): void => {
    // Only a settlement founded around it has a herd in its ground.
    const inside = onLand ? keepOut.at(h.x, h.y, h.z) : -1;
    if (inside >= 0 && leave(h, inside, seconds)) return;
    h.state = herdStateAt(species, seed, h.id, step, sun, h, h.travelling);
    if (h.state !== HerdState.Moving) return;
    const isBarred = (x: number, y: number, z: number): boolean =>
      onLand && inside < 0 && keepOut.at(x, y, z) >= 0;
    const farM = (): number =>
      Math.hypot(
        (h.way[0] as number) - h.x,
        (h.way[1] as number) - h.y,
        (h.way[2] as number) - h.z,
      ) * PLANET_RADIUS_M;
    let away = farM();
    if (onLand && h.travelling && away < ARRIVE_M && h.leg < (hops[h.goal] as number)) {
      // On to the next region at once: herds that rest have no time to dawdle on the way (M5-68).
      head(h, h.leg + 1);
      away = farM();
    }
    const [wx, wy, wz] = h.way as unknown as [number, number, number];
    const wobble = 2 * hashToUnit(seed, h.id, step, 3) - 1;
    if (away < ARRIVE_M) h.travelling = false;
    if (h.goal >= 0 && (h.travelling || away > 3 * ARRIVE_M)) {
      const { hx, hy, hz } = h;
      aim(h, wx - h.x, wy - h.y, wz - h.z);
      aim(h, h.hx + 0.5 * hx, h.hy + 0.5 * hy, h.hz + 0.5 * hz);
      turn(h, 0.4 * wobble);
    } else {
      turn(h, 1.2 * wobble);
    }
    const pace = h.travelling ? 1 : GRAZE_PACE;
    const d = (species.speedMps * pace * seconds) / PLANET_RADIUS_M;
    let turned = 0;
    for (const angle of TURNS) {
      turn(h, angle - turned);
      turned = angle;
      const { x, y, z, hx, hy, hz } = h;
      const at = (a: number): boolean => {
        const c = Math.cos(a);
        const s = Math.sin(a);
        const px = x * c + hx * s;
        const py = y * c + hy * s;
        const pz = z * c + hz * s;
        return nav.canStand(species.medium, px, py, pz) && !isBarred(px, py, pz);
      };
      if (!at(0.5 * d) || !at(d)) continue;
      const c = Math.cos(d);
      const s = Math.sin(d);
      const px = x * c + hx * s;
      const py = y * c + hy * s;
      const pz = z * c + hz * s;
      const l = Math.sqrt(px * px + py * py + pz * pz);
      h.x = px / l;
      h.y = py / l;
      h.z = pz / l;
      aim(h, hx * c - x * s, hy * c - y * s, hz * c - z * s);
      return;
    }
  };

  return {
    get herds() {
      return herds;
    },
    owner,
    regroup(step) {
      const founded = split() + share();
      plan(step);
      return founded;
    },
    move(step, seconds, sun) {
      for (const h of herds) walk(h, step, seconds, sun);
    },
    villagesChanged(step) {
      if (!onLand) return;
      shutRegions();
      plan(step);
    },
  };
}
