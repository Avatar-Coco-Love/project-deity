/**
 * Wildlife species (M3-07): a typed data registry, like the plant palettes
 * (`world/vegetation/palette.ts`). Adding a species means adding an entry here: habitat,
 * populations, herds, queries, inspector rows and overlays all read this list. Pure data, no
 * randomness; the rules that use it are in `habitat.ts`, `populations.ts` and `herds.ts`. See
 * docs/ARCHITECTURE.md, "Wildlife".
 */

import { Biome } from '../../world/biomes';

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
   * Share of a region's animals that may leave toward one better neighbouring region per
   * population step, at most {@link MAX_MOBILITY}.
   */
  readonly mobility: number;
  /** Season-following strength: exponent on habitat quality (1 = spread out, 3 = gather). */
  readonly gathering: number;
  /** How far better habitat is sensed: smoothing passes on the region grid (~1 region each). */
  readonly perception: number;
  /** Typical group (herd, pack, flock, shoal) size [min, max]. */
  readonly group: readonly [number, number];
  /** At most this many groups exist; the largest then exceed the range. */
  readonly maxGroups: number;
  readonly groupName: string;
  /** Travel speed, m/s of sim time. */
  readonly speedMps: number;
  /** `prey` species: keys of the species hunted. */
  readonly prey?: readonly string[];
  /** `prey` species: standing prey (kg) that supports one animal. */
  readonly preyKg?: number;
}

/** Upper bound of {@link SpeciesInfo.mobility}: total outflow (4 + 4 x 0.5 slots) stays < 1. */
export const MAX_MOBILITY = 0.15;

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
    mobility: 0.06,
    gathering: 1.5,
    perception: 1,
    group: [4, 14],
    maxGroups: 40,
    groupName: 'herd',
    speedMps: 0.8,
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
    densityPerKm2: 120,
    bodyKg: 500,
    growthPerYear: 0.7,
    mobility: 0.12,
    gathering: 2.5,
    perception: 4,
    group: [15, 60],
    maxGroups: 32,
    groupName: 'herd',
    speedMps: 1.2,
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
    densityPerKm2: 100,
    bodyKg: 50,
    growthPerYear: 1.3,
    mobility: 0.13,
    gathering: 2.5,
    perception: 4,
    group: [12, 50],
    maxGroups: 40,
    groupName: 'herd',
    speedMps: 1.4,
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
    densityPerKm2: 300,
    bodyKg: 120,
    growthPerYear: 0.9,
    mobility: 0.14,
    gathering: 2.5,
    perception: 4,
    group: [15, 70],
    maxGroups: 32,
    groupName: 'herd',
    speedMps: 1.4,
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
    mobility: 0.05,
    gathering: 1.5,
    perception: 1,
    group: [5, 16],
    maxGroups: 24,
    groupName: 'herd',
    speedMps: 0.6,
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
    mobility: 0.05,
    gathering: 1.5,
    perception: 1,
    group: [2, 7],
    maxGroups: 24,
    groupName: 'herd',
    speedMps: 0.6,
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
    mobility: 0.12,
    gathering: 1,
    perception: 0,
    group: [4, 10],
    maxGroups: 24,
    groupName: 'pack',
    speedMps: 1.5,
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
    mobility: 0.12,
    gathering: 1,
    perception: 0,
    group: [4, 12],
    maxGroups: 20,
    groupName: 'pride',
    speedMps: 1.3,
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
    mobility: 0.08,
    gathering: 1,
    perception: 0,
    group: [1, 3],
    maxGroups: 16,
    groupName: 'group',
    speedMps: 1,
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
    mobility: 0.15,
    gathering: 3,
    perception: 5,
    group: [15, 60],
    maxGroups: 32,
    groupName: 'flock',
    speedMps: 6,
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
    mobility: 0.1,
    gathering: 1.5,
    perception: 1,
    group: [12, 40],
    maxGroups: 40,
    groupName: 'flock',
    speedMps: 4,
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
    mobility: 0.06,
    gathering: 1.5,
    perception: 1,
    group: [10, 35],
    maxGroups: 24,
    groupName: 'flock',
    speedMps: 4,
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
    mobility: 0.12,
    gathering: 2,
    perception: 3,
    group: [40, 150],
    maxGroups: 32,
    groupName: 'flock',
    speedMps: 5,
  },
  {
    key: 'herring',
    name: 'herring',
    plural: 'herring',
    guild: Guild.Fish,
    medium: 'sea',
    food: 'sea',
    biomes: { [Biome.Ocean]: 1, [Biome.DeepOcean]: 0.3 },
    depthM: [4, 60],
    comfortC: [-5, 1, 14, 20],
    waterNeed: 0,
    densityPerKm2: 700,
    bodyKg: 0.3,
    growthPerYear: 2,
    mobility: 0.12,
    gathering: 2.5,
    perception: 3,
    group: [100, 400],
    maxGroups: 40,
    groupName: 'shoal',
    speedMps: 1.2,
  },
  {
    key: 'tuna',
    name: 'tuna',
    plural: 'tuna',
    guild: Guild.Fish,
    medium: 'sea',
    food: 'sea',
    biomes: { [Biome.DeepOcean]: 1, [Biome.Ocean]: 0.8 },
    depthM: [25, 300],
    comfortC: [12, 18, 29, 36],
    waterNeed: 0,
    densityPerKm2: 60,
    bodyKg: 60,
    growthPerYear: 0.9,
    mobility: 0.14,
    gathering: 2,
    perception: 4,
    group: [10, 40],
    maxGroups: 32,
    groupName: 'shoal',
    speedMps: 2.5,
  },
  {
    key: 'reef-fish',
    name: 'reef fish',
    plural: 'reef fish',
    guild: Guild.Fish,
    medium: 'sea',
    food: 'sea',
    biomes: { [Biome.Ocean]: 1 },
    depthM: [2, 16],
    comfortC: [17, 21, 32, 38],
    waterNeed: 0,
    densityPerKm2: 600,
    bodyKg: 0.5,
    growthPerYear: 1.8,
    mobility: 0.04,
    gathering: 1.5,
    perception: 1,
    group: [60, 250],
    maxGroups: 32,
    groupName: 'shoal',
    speedMps: 0.5,
  },
  {
    key: 'trout',
    name: 'trout',
    plural: 'trout',
    guild: Guild.Fish,
    medium: 'lake',
    food: 'freshwater',
    biomes: {},
    comfortC: [-12, 3, 20, 30],
    waterNeed: 0,
    densityPerKm2: 600,
    bodyKg: 1,
    growthPerYear: 1.5,
    mobility: 0.05,
    gathering: 1.5,
    perception: 1,
    group: [20, 80],
    maxGroups: 24,
    groupName: 'shoal',
    speedMps: 0.6,
  },
];

/** Upper bound on the number of groups in a snapshot. */
export const MAX_HERDS = SPECIES.reduce((n, s) => n + s.maxGroups, 0);

/** Id of a species key, -1 if unknown. */
export function speciesId(key: string, species: readonly SpeciesInfo[] = SPECIES): number {
  return species.findIndex((s) => s.key === key);
}
