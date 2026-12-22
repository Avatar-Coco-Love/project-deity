/**
 * Registry of the ambient life (M3-16): what small life there is, where (biome, plants, water,
 * temperature) and when (sun, rain, wind) it shows, and how it moves and looks. Data plus the pure
 * rules that read it; a new kind is one entry here (and a shape in `shapes.ts` if it needs one).
 * See docs/ARCHITECTURE.md, "Ambient life".
 */

import { smoothstep } from '../../shared/math';
import { Biome } from '../../world/biomes';
import type { AmbientShape } from './shapes';

/** Weight 0 at the first value, 1 at the second (either may be the larger), smooth between. */
export type Ramp = readonly [zeroAt: number, fullAt: number];

/** A place, once per ambient cell, from the `World` queries. */
export interface AmbientSite {
  biome: number;
  /** Ground covered by grass and by trees, 0..1. */
  grass: number;
  tree: number;
  /** Seasonal temperature, C, and how far the leaves have turned (`autumnAmount`), 0..1. */
  temperatureC: number;
  autumn: number;
  /** 1 in the sea, a lake or on their shore. */
  openWater: number;
  /** 1 at a lake or river. */
  freshWater: number;
  /** 1 on the sea shore, less over the open sea, 0 inland. */
  seaside: number;
  /** 1 on a marsh or delta shore (murky water). */
  marsh: number;
  /** Wave exposure of the shore, 0..1. */
  exposure: number;
}

/** The drawn surface at one individual's home. */
export interface AmbientSpot {
  /** Depth of drawn sea or lake water, m; <= 0 on dry land. */
  waterDepthM: number;
  /** Drawn as a river (or river ribbon), 0..1. */
  river: number;
  /** Rise over run. */
  slope: number;
}

/** The moment, for the whole view: sun and weather at the view centre. */
export interface AmbientMoment {
  /** Sine of the sun's elevation. */
  sun: number;
  /** Rain or snow, mm/day. */
  precipitationMm: number;
  /** 1 while it falls as snow. */
  snow: number;
  windMps: number;
  /** Air temperature, C. */
  airC: number;
}

type Rules<T> = { readonly [K in keyof T]?: Ramp | readonly Ramp[] };

/** How a kind moves (each a branch of the vertex shader). */
export const AMBIENT_MOTIONS = ['flutter', 'dart', 'swim', 'fall', 'fly', 'glow'] as const;
export type AmbientMotion = (typeof AMBIENT_MOTIONS)[number];

export interface AmbientKind {
  /** Stable: the individuals are seeded from it. */
  readonly key: string;
  readonly shape: AmbientShape;
  readonly motion: AmbientMotion;
  /** Body length or wing span, m (stylised: true insects would be far below a pixel). */
  readonly sizeM: number;
  /** Drawn at least this long (CSS px), by up to `maxBoost` times its size. */
  readonly minPx: number;
  readonly maxBoost: number;
  /** One per individual (sRGB). */
  readonly colors: readonly number[];
  /** Groups per cell where every weight is 1, and members per group. */
  readonly perCell: number;
  readonly members: readonly [number, number];
  /** Height over the ground or water, m (`swim`: depth under the surface). */
  readonly heightM: readonly [number, number];
  /** How far it wanders from its home, m (`fly`: the length of its way across the sky). */
  readonly rangeM: number;
  /** Homes tried per group before it is given up (narrow places like shallows). Default 1. */
  readonly tries?: number;
  /** Rounds, darts, falls or flights per {@link AMBIENT_WRAP_S}: whole, so the clock can wrap. */
  readonly cycles: number;
  /** Wing or tail beats per second. */
  readonly beatHz: number;
  /** Weight per biome (others: 0); omitted = any. */
  readonly biomes?: Readonly<Record<number, number>>;
  readonly site: Rules<Omit<AmbientSite, 'biome'>>;
  readonly spot: Rules<AmbientSpot>;
  readonly moment: Rules<AmbientMoment>;
}

/** The animation clocks wrap after this many seconds; every motion repeats a whole number of times. */
export const AMBIENT_WRAP_S = 240;

/**
 * How far (m, plus and minus) an insect bobs about the height it was given; the shader is built
 * from these. A kind's lowest `heightM` must leave room for it over the ground or water.
 */
export const BOB_M = { flutter: [0.16, 0.3], dart: [0.25, 0.04] } as const;

/** Insects: by day (or night), warm, dry and not in a strong wind. */
const INSECT_WEATHER: Rules<AmbientMoment> = {
  precipitationMm: [1, 0.2],
  snow: [1, 0],
  windMps: [13, 8],
  airC: [6, 12],
};
const DAY: Ramp = [0.04, 0.18];

const MEADOWS: Readonly<Record<number, number>> = {
  [Biome.Grassland]: 1,
  [Biome.Savanna]: 0.7,
  [Biome.Forest]: 0.7,
  [Biome.Rainforest]: 0.6,
  [Biome.Taiga]: 0.35,
  [Biome.Tundra]: 0.35,
  [Biome.Beach]: 0.4,
};

export const AMBIENT_KINDS: readonly AmbientKind[] = [
  {
    key: 'butterfly',
    shape: 'butterfly',
    motion: 'flutter',
    sizeM: 0.9,
    minPx: 14,
    maxBoost: 2,
    colors: [0xffffff, 0xffd23c, 0xff8a1e, 0x5fa8ff, 0xffe98a, 0xf26d8f],
    perCell: 2,
    members: [1, 1],
    heightM: [0.8, 2.6],
    rangeM: 5,
    cycles: 14,
    beatHz: 3.6,
    biomes: MEADOWS,
    site: { grass: [0.05, 0.4], temperatureC: [8, 14] },
    spot: { waterDepthM: [0.05, -0.1], river: [0.5, 0], slope: [0.9, 0.5] },
    moment: { ...INSECT_WEATHER, sun: DAY },
  },
  {
    key: 'dragonfly',
    shape: 'dragonfly',
    motion: 'dart',
    sizeM: 1.15,
    minPx: 17,
    maxBoost: 2,
    colors: [0x1fb6d6, 0x3f6bff, 0x35c46a, 0xe0452c],
    perCell: 1.6,
    members: [1, 1],
    heightM: [0.8, 1.9],
    rangeM: 5,
    cycles: 110,
    beatHz: 9,
    site: { freshWater: [0, 1], temperatureC: [9, 15] },
    // It flies level, over the highest ground of its beat: not on steep banks.
    spot: { slope: [0.6, 0.25] },
    moment: { ...INSECT_WEATHER, sun: DAY },
  },
  {
    key: 'firefly',
    shape: 'glow',
    motion: 'glow',
    sizeM: 0.5,
    minPx: 13,
    maxBoost: 3,
    colors: [0xd4ff5a, 0xb8ff4a, 0xffe75a],
    perCell: 3,
    members: [1, 1],
    heightM: [0.8, 3],
    rangeM: 3.5,
    cycles: 9,
    beatHz: 0.3,
    biomes: {
      [Biome.Grassland]: 1,
      [Biome.Forest]: 1,
      [Biome.Rainforest]: 1,
      [Biome.Savanna]: 0.6,
    },
    site: { temperatureC: [13, 18] },
    spot: { waterDepthM: [0.05, -0.1], slope: [0.9, 0.5] },
    moment: { ...INSECT_WEATHER, sun: [-0.06, -0.2], airC: [9, 14] },
  },
  {
    key: 'fish',
    shape: 'fish',
    motion: 'swim',
    sizeM: 0.55,
    minPx: 9,
    maxBoost: 1.8,
    colors: [0x36565c, 0x44563f, 0x5e5a42],
    perCell: 1,
    members: [4, 7],
    heightM: [0.22, 0.5],
    rangeM: 2,
    tries: 8,
    cycles: 13,
    beatHz: 1.7,
    // Clear water: not off a marsh or a wave-beaten shore, nor under ice.
    site: { openWater: [0, 1], marsh: [1, 0], exposure: [1, 0.6], temperatureC: [-2, 4] },
    spot: {
      waterDepthM: [
        [0.7, 1],
        [4.5, 2.8],
      ],
      river: [0.6, 0.2],
    },
    moment: { sun: [0, 0.12], precipitationMm: [10, 3], windMps: [16, 10] },
  },
  {
    key: 'leaf',
    shape: 'leaf',
    motion: 'fall',
    sizeM: 0.55,
    minPx: 7,
    maxBoost: 2,
    colors: [0xe08a1e, 0xd0561c, 0xf0b52e, 0xb5441f, 0xc97a2b],
    perCell: 7,
    members: [1, 1],
    heightM: [8, 14],
    rangeM: 2.5,
    cycles: 24,
    beatHz: 0.35,
    biomes: { [Biome.Forest]: 1, [Biome.Taiga]: 0.3, [Biome.Grassland]: 0.6 },
    site: { tree: [0.05, 0.4], autumn: [0.1, 0.6] },
    spot: { waterDepthM: [0.3, 0] },
    moment: {},
  },
  {
    key: 'bird',
    shape: 'bird',
    motion: 'fly',
    sizeM: 2.4,
    minPx: 24,
    maxBoost: 3,
    colors: [0x2b2a2e, 0x4a3a2c, 0x39414d],
    perCell: 0.7,
    members: [3, 6],
    heightM: [24, 42],
    rangeM: 390,
    cycles: 8,
    beatHz: 2.6,
    biomes: {
      [Biome.Grassland]: 1,
      [Biome.Savanna]: 1,
      [Biome.Forest]: 1,
      [Biome.Rainforest]: 1,
      [Biome.Taiga]: 0.8,
      [Biome.Tundra]: 0.5,
      [Biome.Mountain]: 0.4,
      [Biome.Desert]: 0.25,
    },
    site: { seaside: [1, 0], temperatureC: [-12, 0] },
    spot: {},
    moment: { sun: [0, 0.1], precipitationMm: [14, 5], windMps: [18, 12] },
  },
  {
    key: 'gull',
    shape: 'bird',
    motion: 'fly',
    sizeM: 2.6,
    minPx: 24,
    maxBoost: 3,
    colors: [0xf4f6f8, 0xe4e8ec],
    perCell: 0.7,
    members: [2, 5],
    heightM: [14, 28],
    rangeM: 270,
    cycles: 8,
    beatHz: 1.7,
    site: { seaside: [0, 1], temperatureC: [-12, 0] },
    spot: {},
    moment: { sun: [0, 0.1], precipitationMm: [14, 5], windMps: [22, 15] },
  },
];

/** The value of a ramp at `x`. */
export function ramp(r: Ramp, x: number): number {
  return r[0] < r[1] ? smoothstep(r[0], r[1], x) : 1 - smoothstep(r[1], r[0], x);
}

/** Product of a rule set's ramps; an unknown (NaN) value never lets anything live. */
function weigh<T>(rules: Rules<T>, values: T): number {
  let w = 1;
  for (const key in rules) {
    const r = rules[key] as Ramp | readonly Ramp[];
    const x = values[key] as number;
    if (x !== x) return 0;
    if (typeof r[0] === 'number') w *= ramp(r as Ramp, x);
    else for (const one of r as readonly Ramp[]) w *= ramp(one, x);
    if (w === 0) return 0;
  }
  return w;
}

/** Share of a kind's full density that a place can hold, 0..1. */
export function siteWeight(kind: AmbientKind, site: AmbientSite): number {
  const biome = kind.biomes ? (kind.biomes[site.biome] ?? 0) : 1;
  return biome === 0 ? 0 : biome * weigh(kind.site, site);
}

/** Chance that a home on the drawn surface suits the kind, 0..1. */
export function spotWeight(kind: AmbientKind, spot: AmbientSpot): number {
  return weigh(kind.spot, spot);
}

/** Share of the kind that is out at this moment, 0..1. */
export function momentWeight(kind: AmbientKind, moment: AmbientMoment): number {
  return weigh(kind.moment, moment);
}
