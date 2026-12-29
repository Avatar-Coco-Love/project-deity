/**
 * Wildlife species (M3-07): a typed data registry, like the plant palettes
 * (`world/vegetation/palette.ts`). Adding a species means adding an entry here: habitat,
 * populations, herds, queries, inspector rows and overlays all read this list. Pure data, no
 * randomness; the rules that use it are in `habitat.ts`, `populations.ts` and `herds.ts`. See
 * docs/ARCHITECTURE.md, "Wildlife".
 */

import { Biome } from '../../world/biomes';
import { FISH } from '../../world/fish';

/** Broad role. A `const` object rather than an enum (isolatedModules). */
export const Guild = { Grazer: 0, Predator: 1, Bird: 2, Fish: 3 } as const;
export type Guild = (typeof Guild)[keyof typeof Guild];

/** Plural display names indexed by {@link Guild}. */
export const GUILD_NAMES: readonly string[] = ['grazers', 'predators', 'birds', 'fish'];

/**
 * Where a group can be. `land`: dry ground, never the sea, lakes or ice caps; `sea`: open salt
 * water; `lake`: open lake water; `air`: anywhere.
 */
export type Medium = 'land' | 'sea' | 'lake' | 'air';

/**
 * What limits the species: `forage` (seasonal `forageIndex` of the vegetation), `canopy` (tree
 * cover), `sea` (shelf and upwelling productivity), `freshwater` (lakes, less in rivers) or
 * `prey` (the biomass of {@link SpeciesInfo.prey} in the region).
 */
export type FoodKind = 'forage' | 'canopy' | 'sea' | 'freshwater' | 'prey';

export interface SpeciesInfo {
  /** Stable key (saves, prey references). */
  readonly key: string;
  readonly name: string;
  /** Plural display name. */
  readonly plural: string;
  readonly guild: Guild;
  readonly medium: Medium;
  readonly food: FoodKind;
  /** Affinity in (0, 1] per biome id; absent biomes are not habitat. */
  readonly biomes: Readonly<Partial<Record<Biome, number>>>;
  /** Only shore cells (`coast` field) are habitat. */
  readonly shoreOnly?: boolean;
  /** Sea species: preferred water depth range in metres (soft edges, see `depthFactor`). */
  readonly depthM?: readonly [number, number];
  /** Season temperatures (C): 0 at or below [0], full from [1] to [2], 0 at or above [3]. */
  readonly comfortC: readonly [number, number, number, number];
  /** 0 = does not need fresh water nearby, 1 = absent without it. */
  readonly waterNeed: number;
  /** Animals per km2 of perfect habitat (unused by `prey` species). */
  readonly densityPerKm2: number;
  /** Mean adult mass, kg (predation, and food value for M5). */
  readonly bodyKg: number;
  /** Maximum growth rate per game year (logistic). */
  readonly growthPerYear: number;
  /**
   * Starting numbers as a share of the yearly mean capacity (`prey` species: of the capacity the
   * starting prey gives). Set to the balance measured over long runs, so worlds start settled.
   */
  readonly startShare: number;
  /**
   * `true`: moves with the seasons, toward the habitat that is good now. `false`: resident, spread
   * over the habitat that is good on average over the year. `prey` species follow the living prey
   * either way.
   */
  readonly migratory: boolean;
  /**
   * How far (m, root mean square) an animal roams in a season when nothing draws it anywhere; sets
   * how fast the species spreads and follows its habitat, on any region grid and step length. At
   * most {@link MAX_ROAM_M}.
   */
  readonly roamM: number;
  /** Season-following strength: exponent on habitat quality (1 = spread out, 3 = gather). */
  readonly gathering: number;
  /** How far (m) better habitat is sensed; under half a region = only next door. */
  readonly senseM: number;
  /** Typical group (herd, pack, flock, shoal) size [min, max]. */
  readonly group: readonly [number, number];
  /** At most this many groups exist; the largest then exceed the range. */
  readonly maxGroups: number;
  readonly groupName: string;
  /**
   * Travel speed over a long way, m/s of sim time. Land animals, that also rest and sleep, go
   * faster while they are on it (`TRAVEL_PACE` in `rest.ts`).
   */
  readonly speedMps: number;
  /**
   * When its groups sleep (M5-68); they also rest for stretches in between. Null: always on the
   * move, as flocks in the air and shoals are drawn.
   */
  readonly sleeps: 'night' | 'day' | null;
  /** `prey` species: keys of the species hunted. */
  readonly prey?: readonly string[];
  /** `prey` species: standing prey (kg) that supports one animal. */
  readonly preyKg?: number;
}

/** Upper bound of {@link SpeciesInfo.roamM}: bounds the exchanges per population step. */
export const MAX_ROAM_M = 6000;

/** Species indexed by id. Ids are stable: append new entries at the end. */
export const SPECIES: readonly SpeciesInfo[] = [
  {
    key: 'deer',
    name: 'deer',
    plural: 'deer',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'forage',
    biomes: { [Biome.Forest]: 1, [Biome.Taiga]: 0.4, [Biome.Grassland]: 0.25 },
    comfortC: [-25, -5, 26, 36],
    waterNeed: 0.4,
    densityPerKm2: 60,
    bodyKg: 80,
    growthPerYear: 1.2,
    startShare: 0.63,
    migratory: false,
    roamM: 800,
    gathering: 1.5,
    senseM: 300,
    group: [4, 14],
    maxGroups: 40,
    groupName: 'herd',
    speedMps: 0.8,
    sleeps: 'night',
  },
  {
    key: 'bison',
    name: 'bison',
    plural: 'bison',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'forage',
    biomes: { [Biome.Grassland]: 1, [Biome.Tundra]: 0.1 },
    comfortC: [-25, -5, 24, 34],
    waterNeed: 0.6,
    densityPerKm2: 210,
    bodyKg: 500,
    growthPerYear: 0.7,
    startShare: 0.18,
    migratory: true,
    roamM: 3800,
    gathering: 1.8,
    senseM: 600,
    group: [15, 60],
    maxGroups: 32,
    groupName: 'herd',
    speedMps: 2,
    sleeps: 'night',
  },
  {
    key: 'antelope',
    name: 'antelope',
    plural: 'antelope',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'forage',
    biomes: { [Biome.Savanna]: 1, [Biome.Desert]: 0.6, [Biome.Grassland]: 0.2 },
    comfortC: [2, 12, 36, 46],
    waterNeed: 0.7,
    densityPerKm2: 115,
    bodyKg: 50,
    growthPerYear: 1.3,
    startShare: 0.49,
    migratory: true,
    roamM: 4200,
    gathering: 1.8,
    senseM: 600,
    group: [12, 50],
    maxGroups: 40,
    groupName: 'herd',
    speedMps: 2.2,
    sleeps: 'night',
  },
  {
    key: 'reindeer',
    name: 'reindeer',
    plural: 'reindeer',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'forage',
    biomes: { [Biome.Tundra]: 1, [Biome.Taiga]: 0.6 },
    comfortC: [-45, -25, 10, 20],
    waterNeed: 0.3,
    densityPerKm2: 360,
    bodyKg: 120,
    growthPerYear: 0.9,
    startShare: 0.28,
    migratory: true,
    roamM: 4200,
    gathering: 1.8,
    senseM: 600,
    group: [15, 70],
    maxGroups: 32,
    groupName: 'herd',
    speedMps: 2.2,
    sleeps: 'night',
  },
  {
    key: 'goat',
    name: 'mountain goat',
    plural: 'mountain goats',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'forage',
    biomes: { [Biome.Mountain]: 1, [Biome.Tundra]: 0.2 },
    comfortC: [-35, -15, 20, 32],
    waterNeed: 0.1,
    densityPerKm2: 250,
    bodyKg: 60,
    growthPerYear: 0.9,
    startShare: 0.47,
    migratory: false,
    roamM: 730,
    gathering: 1.5,
    senseM: 300,
    group: [5, 16],
    maxGroups: 24,
    groupName: 'herd',
    speedMps: 0.6,
    sleeps: 'night',
  },
  {
    key: 'tapir',
    name: 'tapir',
    plural: 'tapirs',
    guild: Guild.Grazer,
    medium: 'land',
    food: 'canopy',
    biomes: { [Biome.Rainforest]: 1, [Biome.Savanna]: 0.1 },
    comfortC: [12, 18, 34, 42],
    waterNeed: 0.6,
    densityPerKm2: 45,
    bodyKg: 200,
    growthPerYear: 0.6,
    startShare: 0.55,
    migratory: false,
    roamM: 730,
    gathering: 1.5,
    senseM: 300,
    group: [2, 7],
    maxGroups: 24,
    groupName: 'herd',
    speedMps: 0.6,
    sleeps: 'night',
  },
  {
    key: 'wolf',
    name: 'wolf',
    plural: 'wolves',
    guild: Guild.Predator,
    medium: 'land',
    food: 'prey',
    biomes: {
      [Biome.Forest]: 1,
      [Biome.Taiga]: 1,
      [Biome.Grassland]: 0.8,
      [Biome.Tundra]: 0.8,
      [Biome.Mountain]: 0.5,
    },
    comfortC: [-50, -30, 24, 34],
    waterNeed: 0,
    densityPerKm2: 0,
    bodyKg: 40,
    growthPerYear: 0.6,
    startShare: 0.95,
    migratory: false,
    roamM: 1130,
    gathering: 1,
    senseM: 0,
    group: [4, 10],
    maxGroups: 24,
    groupName: 'pack',
    speedMps: 1.5,
    sleeps: 'day',
    prey: ['deer', 'bison', 'reindeer', 'goat'],
    preyKg: 2500,
  },
  {
    key: 'lion',
    name: 'lion',
    plural: 'lions',
    guild: Guild.Predator,
    medium: 'land',
    food: 'prey',
    biomes: { [Biome.Savanna]: 1, [Biome.Desert]: 0.5, [Biome.Grassland]: 0.3 },
    comfortC: [2, 12, 38, 48],
    waterNeed: 0,
    densityPerKm2: 0,
    bodyKg: 150,
    growthPerYear: 0.5,
    startShare: 0.92,
    migratory: false,
    roamM: 1130,
    gathering: 1,
    senseM: 0,
    group: [4, 12],
    maxGroups: 20,
    groupName: 'pride',
    speedMps: 1.3,
    sleeps: 'day',
    prey: ['antelope', 'bison', 'tapir'],
    preyKg: 1500,
  },
  {
    key: 'jaguar',
    name: 'jaguar',
    plural: 'jaguars',
    guild: Guild.Predator,
    medium: 'land',
    food: 'prey',
    biomes: { [Biome.Rainforest]: 1, [Biome.Savanna]: 0.2 },
    comfortC: [12, 18, 34, 42],
    waterNeed: 0,
    densityPerKm2: 0,
    bodyKg: 80,
    growthPerYear: 0.5,
    startShare: 0.98,
    migratory: false,
    roamM: 920,
    gathering: 1,
    senseM: 0,
    group: [1, 3],
    maxGroups: 16,
    groupName: 'group',
    speedMps: 1,
    sleeps: 'day',
    prey: ['tapir', 'antelope'],
    preyKg: 1200,
  },
  {
    key: 'goose',
    name: 'goose',
    plural: 'geese',
    guild: Guild.Bird,
    medium: 'air',
    food: 'forage',
    biomes: {
      [Biome.Tundra]: 1,
      [Biome.Taiga]: 0.6,
      [Biome.Grassland]: 0.8,
      [Biome.Forest]: 0.4,
      [Biome.Beach]: 0.4,
    },
    comfortC: [-4, 3, 18, 27],
    waterNeed: 0.9,
    densityPerKm2: 120,
    bodyKg: 4,
    growthPerYear: 1.5,
    startShare: 0.57,
    migratory: true,
    roamM: 5000,
    gathering: 2,
    senseM: 650,
    group: [15, 60],
    maxGroups: 32,
    groupName: 'flock',
    speedMps: 6,
    sleeps: null,
  },
  {
    key: 'gull',
    name: 'gull',
    plural: 'gulls',
    guild: Guild.Bird,
    medium: 'air',
    food: 'sea',
    biomes: { [Biome.Ocean]: 1, [Biome.Beach]: 1, [Biome.Tundra]: 0.6, [Biome.Forest]: 0.6 },
    shoreOnly: true,
    comfortC: [-10, 0, 26, 36],
    waterNeed: 0,
    densityPerKm2: 100,
    bodyKg: 1,
    growthPerYear: 1.5,
    startShare: 0.66,
    migratory: false,
    roamM: 1030,
    gathering: 1.5,
    senseM: 300,
    group: [12, 40],
    maxGroups: 40,
    groupName: 'flock',
    speedMps: 4,
    sleeps: null,
  },
  {
    key: 'parrot',
    name: 'parrot',
    plural: 'parrots',
    guild: Guild.Bird,
    medium: 'air',
    food: 'canopy',
    biomes: { [Biome.Rainforest]: 1, [Biome.Savanna]: 0.3 },
    comfortC: [12, 18, 34, 42],
    waterNeed: 0.2,
    densityPerKm2: 120,
    bodyKg: 1,
    growthPerYear: 1.2,
    startShare: 0.75,
    migratory: false,
    roamM: 800,
    gathering: 1.5,
    senseM: 300,
    group: [10, 35],
    maxGroups: 24,
    groupName: 'flock',
    speedMps: 4,
    sleeps: null,
  },
  {
    key: 'starling',
    name: 'starling',
    plural: 'starlings',
    guild: Guild.Bird,
    medium: 'air',
    food: 'forage',
    biomes: { [Biome.Grassland]: 1, [Biome.Forest]: 0.5, [Biome.Savanna]: 0.6 },
    comfortC: [-5, 6, 28, 38],
    waterNeed: 0.2,
    densityPerKm2: 200,
    bodyKg: 0.1,
    growthPerYear: 2,
    startShare: 0.74,
    migratory: false,
    roamM: 1130,
    gathering: 2,
    senseM: 500,
    group: [40, 150],
    maxGroups: 32,
    groupName: 'flock',
    speedMps: 5,
    sleeps: null,
  },
  {
    key: 'herring',
    name: 'herring',
    plural: 'herring',
    guild: Guild.Fish,
    ...FISH.herring,
    medium: 'sea',
    waterNeed: 0,
    growthPerYear: 2,
    startShare: 0.77,
    migratory: true,
    roamM: 2300,
    gathering: 2.5,
    senseM: 500,
    group: [100, 400],
    maxGroups: 40,
    groupName: 'shoal',
    speedMps: 1.2,
    sleeps: null,
  },
  {
    key: 'tuna',
    name: 'tuna',
    plural: 'tuna',
    guild: Guild.Fish,
    ...FISH.tuna,
    medium: 'sea',
    waterNeed: 0,
    growthPerYear: 0.9,
    startShare: 0.81,
    migratory: true,
    roamM: 4500,
    gathering: 2,
    senseM: 600,
    group: [10, 40],
    maxGroups: 32,
    groupName: 'shoal',
    speedMps: 2.5,
    sleeps: null,
  },
  {
    key: 'reef-fish',
    name: 'reef fish',
    plural: 'reef fish',
    guild: Guild.Fish,
    ...FISH.reefFish,
    medium: 'sea',
    waterNeed: 0,
    growthPerYear: 1.8,
    startShare: 0.87,
    migratory: false,
    roamM: 650,
    gathering: 1.5,
    senseM: 300,
    group: [60, 250],
    maxGroups: 32,
    groupName: 'shoal',
    speedMps: 0.5,
    sleeps: null,
  },
  {
    key: 'trout',
    name: 'trout',
    plural: 'trout',
    guild: Guild.Fish,
    ...FISH.trout,
    medium: 'lake',
    waterNeed: 0,
    growthPerYear: 1.5,
    startShare: 0.79,
    migratory: false,
    roamM: 730,
    gathering: 1.5,
    senseM: 300,
    group: [20, 80],
    maxGroups: 24,
    groupName: 'shoal',
    speedMps: 0.6,
    sleeps: null,
  },
];

/** Upper bound on the number of groups in a snapshot. */
export const MAX_HERDS = SPECIES.reduce((n, s) => n + s.maxGroups, 0);

/** Id of a species key, -1 if unknown. */
export function speciesId(key: string, species: readonly SpeciesInfo[] = SPECIES): number {
  return species.findIndex((s) => s.key === key);
}
