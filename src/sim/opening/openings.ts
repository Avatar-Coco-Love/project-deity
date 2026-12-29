/**
 * How a world can begin (M5-40): a registry of openings. A plan is worked out from the planet and the
 * seed alone, and `Sim.begin` puts it into the empty world. Pure and deterministic. See
 * docs/systems/simulation.md, "The opening".
 */

import { EventKind, Author, type EventId, Reading } from '../../shared/chronicle';
import { type Rng, createRng } from '../../shared/rng';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import { Biome } from '../../world/biomes';
import type { World } from '../../world/worldQuery';
import { isKin } from '../beliefs';
import { sunDirection } from '../clock';
import type { Plea } from '../daily';
import { groundRefusal } from '../effigies';
import { createWalkGround } from '../movement/ground';
import { findPath, pathRequest } from '../movement/path';
import { isCutOff, waterWay } from '../movement/waterWay';
import {
  type Belief,
  type Group,
  type People,
  ReadingReason,
  ageAt,
  closeKin,
  generateGroup,
  isAdult,
  remember,
} from '../people';
import { isWithin } from '../settlements';
import { PLACES } from '../daily/params';
import { localPlane } from '../../shared/localPlane';
import { OPENING } from './params';
import { START_NEEDS, type StartNeed, type StartPlace, after } from './startNeeds';
import { findStartSites } from './startSite';

/** What a new world begins with, before anything has happened that the player sees. */
export interface OpeningPlan {
  readonly opening: OpeningId;
  /** Of straw, made at that tick. */
  readonly effigy: { readonly position: SurfacePoint; readonly tick: Tick };
  readonly place: StartPlace;
  /** Since when they live there. */
  readonly founded: Tick;
  /** Their past goes up to the first look; the ids are those of a group. */
  readonly group: Group;
  /** The one who believes, by the ids of the group. */
  readonly believer: EntityId;
  /** The one who does not find home (M5-58), a kin of the believer, likewise. */
  readonly lost: EntityId | null;
  readonly plea: Plea;
  /** Whole faith in the god's hand. */
  readonly faith: number;
}

export interface OpeningOptions {
  readonly world: World;
  readonly seed: number | string;
  /** The first tick. */
  readonly tick: Tick;
}

export type OpeningId = 'loneBeliever';

export interface OpeningInfo {
  readonly id: OpeningId;
  /** Null: this planet has no place for it. */
  readonly plan: (options: OpeningOptions) => OpeningPlan | null;
}

const WOODS: readonly number[] = [Biome.Forest, Biome.Rainforest, Biome.Taiga];

/** Open country before the woods, where the trees would hide the effigy and the village. */
function openFirst(world: World, sites: readonly SurfacePoint[]): readonly SurfacePoint[] {
  const isWood = ({ x, y, z }: SurfacePoint): boolean => WOODS.includes(world.biomeAt(x, y, z));
  return [...sites.filter((p) => !isWood(p)), ...sites.filter(isWood)];
}

/** Where it is day and stays so for a while: a world does not open in the dark. All, if none is. */
function byDay(sites: readonly SurfacePoint[], tick: Tick): readonly SurfacePoint[] {
  const { least, ticks } = OPENING.sun;
  const suns = [tick, tick + ticks].map(sunDirection);
  const lit = sites.filter((p) => suns.every((s) => p.x * s.x + p.y * s.y + p.z * s.z >= least));
  return lit.length > 0 ? lit : sites;
}

/** Where the effigy can stand at a village, the best of what a few looks find. */
function placeEffigy(world: World, { home, dab, lost }: StartPlace, rng: Rng): SurfacePoint | null {
  const { away, directions, maxSlope, clearM, eyeM, roofM, view } = OPENING.effigy;
  const { at } = localPlane(home);
  const ground = createWalkGround(world, home);
  const height = ({ x, y, z }: SurfacePoint): number => world.elevationM(x, y, z);
  const roof = height(home) + roofM;
  const turn = rng.int(0, directions - 1);
  /** Whether nothing between hides the village. */
  const isSeen = (p: SurfacePoint, m: number, angle: number): boolean => {
    const eye = height(p) + eyeM;
    return [0.2, 0.4, 0.6, 0.8].every((t) => {
      const between = at(m * t * Math.cos(angle), m * t * Math.sin(angle));
      return height(between) < roof + (eye - roof) * t;
    });
  };
  /** Whether the dab still opens their way when the effigy stands there. */
  const isOpened = (p: SurfacePoint): boolean => {
    if (!dab) return true;
    const changed = after(world, dab);
    const way = waterWay(
      createWalkGround(changed, home, () => [p]),
      changed,
      true,
    );
    return way !== null && !isCutOff(way);
  };
  /** The densest tree cover at the effigy and where the camera of the first look stands behind it. */
  const treesAt = (m: number, angle: number): number => {
    const { east, north } = { east: m * Math.cos(angle), north: m * Math.sin(angle) };
    const look = angle + Math.PI - view.aside;
    return Math.max(
      ...view.behindM.map((back) => {
        const q = at(east - back * Math.cos(look), north - back * Math.sin(look));
        return world.vegetationAt(q.x, q.y, q.z).treeCover;
      }),
    );
  };
  const spots = away.flatMap((m) =>
    Array.from({ length: directions }, (_, i) => {
      const angle = (2 * Math.PI * (i + turn)) / directions;
      const p = Object.freeze(at(m * Math.cos(angle), m * Math.sin(angle)));
      if (dab && isWithin(p, dab.center, clearM)) return [];
      if (lost && isWithin(p, lost.at, OPENING.lost.clearM)) return [];
      if (groundRefusal(world, p) !== null || world.slopeAt(p.x, p.y, p.z) > maxSlope) return [];
      const trees = Math.max(0, treesAt(m, angle) - view.trees);
      return [{ m, angle, p, worse: trees + (isSeen(p, m, angle) ? 0 : view.hidden) }];
    }).flat(),
  );
  // The sort is stable: among equals the better distance.
  for (const { m, angle, p } of spots.sort((a, b) => a.worse - b.worse)) {
    // Up to where they stand to pray, on ground nobody has to climb.
    const near = (m - (PLACES.visit[0] + PLACES.visit[1]) / 2) / m;
    const stand = at(m * near * Math.cos(angle), m * near * Math.sin(angle));
    const request = pathRequest('opening', ground, home, stand);
    const way = request && findPath(request);
    if (way && !way.by && isOpened(p)) return p;
  }
  return null;
}

/** The village as it is after the rescue: one believes, the others shrug. */
function tellRescue(
  { people, events }: Group,
  tick: Tick,
  rng: Rng,
): { readonly group: Group; readonly believer: EntityId } {
  const { persons } = people;
  const find = (id: EntityId) => persons.find((p) => p.id === id);
  const [young, old] = OPENING.age;
  const grown = persons.filter((p) => isAdult(p, tick));
  // They have somebody to be mocked by, and to win over.
  const kin = grown.filter((p) =>
    persons.some((q) => q !== p && (q.id === p.spouse || closeKin(p.id, q.id, find))),
  );
  const inTheirPrime = kin.filter((p) => ageAt(p, tick) >= young && ageAt(p, tick) <= old);
  const believer = rng.pick(inTheirPrime.length > 0 ? inTheirPrime : kin.length > 0 ? kin : grown);
  const rescuer = rng.pick(grown.filter((p) => p !== believer));
  const then = tick - OPENING.rescueTicks;
  const id = ((events[events.length - 1]?.id ?? 0) + 1) as EventId;
  const rescue = Object.freeze({
    ...{ id, tick: then, kind: EventKind.SavedLife, by: Author.People, at: null },
    ...{ who: [rescuer.id, believer.id], numbers: [], cause: null },
  });
  const known = new Map([...events, rescue].map((e) => [e.id, e]));
  const recall = (e: EventId) => known.get(e) ?? rescue;
  const belief = (reading: Reading, certainty: number, why: ReadingReason): Belief =>
    Object.freeze({
      ...{ event: id, reading, certainty, from: null, hops: 0, tick: then, grown: 0, why },
    });
  const after: People = {
    ...people,
    persons: persons.map((p) => {
      const history = p === believer || p === rescuer ? remember(p.history, id, recall) : p.history;
      if (p === believer) {
        const beliefs = [belief(Reading.Mercy, OPENING.mercy, ReadingReason.Helped)];
        return { ...p, history, feelings: OPENING.believer, beliefs };
      }
      if (ageAt(p, tick) < OPENING.chanceAge) return p;
      const [least, most] = OPENING.chance;
      const shrug = belief(Reading.Chance, rng.int(least, most), ReadingReason.Common);
      return { ...p, history, beliefs: [shrug] };
    }),
  };
  return { group: { people: after, events: [...events, rescue] }, believer: believer.id };
}

/** Somebody dear to the believer, child or grown; null: there is nobody. */
function whoIsLost(
  { group, believer }: { readonly group: Group; readonly believer: EntityId },
  tick: Tick,
  rng: Rng,
): EntityId | null {
  const { persons } = group.people;
  const one = persons.find((p) => p.id === believer);
  const kin = persons.filter(
    (p) => one && p !== one && isKin(one, p) && ageAt(p, tick) >= OPENING.lost.fromAge,
  );
  return kin.length > 0 ? rng.pick(kin).id : null;
}

/** The needs in the order in which they are looked for: by chance, the likelier ones first more often. */
export function needsInOrder(rng: Rng, needs: readonly StartNeed[] = START_NEEDS): StartNeed[] {
  const left = [...needs];
  const order: StartNeed[] = [];
  while (left.length > 0) {
    let at = rng.float(
      0,
      left.reduce((sum, n) => sum + n.share, 0),
    );
    const i = left.findIndex((n) => (at -= n.share) < 0);
    order.push(...left.splice(Math.max(0, i), 1));
  }
  return order;
}

/** The straw effigy outside a village that does not believe, and the one who has made it. */
function planLoneBeliever({ world, seed, tick }: OpeningOptions): OpeningPlan | null {
  const rng = createRng(seed).fork('opening');
  let known: readonly SurfacePoint[] | null = null;
  const sites = () =>
    (known ??= openFirst(world, byDay(findStartSites(world, OPENING.sitesKnown), tick)));
  for (const need of needsInOrder(rng.fork('need'))) {
    const place = need.find({ world, sites, tick });
    const position = place && placeEffigy(world, place, rng.fork('effigy'));
    if (!place || !position) continue;
    const group = generateGroup({
      ...{ seed, tick, feelings: OPENING.villagers, mostDoubting: OPENING.mostDoubting },
    });
    const told = tellRescue(group, tick, rng.fork('believer'));
    const lost = place.lost ? whoIsLost(told, tick, rng.fork('lost')) : null;
    // Nobody would pray for whom they do not have.
    if (place.lost && lost === null) continue;
    return Object.freeze({
      opening: 'loneBeliever',
      effigy: { position, tick: tick - OPENING.effigyTicks },
      place,
      founded: OPENING.founded,
      ...told,
      lost,
      plea: need.plea,
      faith: OPENING.faith,
    });
  }
  return null;
}

/** The first one is what a new world begins with. */
export const OPENINGS: readonly OpeningInfo[] = [{ id: 'loneBeliever', plan: planLoneBeliever }];

/** Null: the planet has no place for it; then the player raises the first effigy (M4-02). */
export function planOpening(
  options: OpeningOptions,
  id: OpeningId = 'loneBeliever',
): OpeningPlan | null {
  return OPENINGS.find((o) => o.id === id)?.plan(options) ?? null;
}
