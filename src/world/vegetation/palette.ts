/**
 * Plant palettes (M3-04): the plant types the world knows (trees, shrubs, grasses) with their
 * height and colour ranges and seasonal behaviour, and per biome which of them grow, how densely
 * and in what mix. Pure data and small pure functions: no three.js, no DOM, no randomness. Read by
 * the `vegetation` planet stage, the chunk scatter, `World.vegetationAt` and later the renderer
 * (M3-05) and wildlife (M3-07). See docs/ARCHITECTURE.md, "Vegetation".
 */

import { Biome, BIOME_COUNT } from '../biomes';

/** Plant growth form. A `const` object rather than an enum (isolatedModules). */
export const PlantKind = { Tree: 0, Shrub: 1, Grass: 2 } as const;
export type PlantKind = (typeof PlantKind)[keyof typeof PlantKind];

/** Display names indexed by {@link PlantKind}. */
export const PLANT_KIND_NAMES: readonly string[] = ['tree', 'shrub', 'grass'];

/**
 * Seasonal behaviour: `evergreen` keeps its foliage; `deciduous` drops it (grasses go dormant) in
 * the cold season; `dry-season` drops it (grasses brown) in the dry season.
 */
export type Seasonality = 'evergreen' | 'deciduous' | 'dry-season';

/** Plant type ids (0 = no plant). Stable: instance data and the `vegetationType` field store them. */
export const PlantType = {
  None: 0,
  BroadleafTree: 1,
  Conifer: 2,
  Birch: 3,
  RainforestTree: 4,
  Palm: 5,
  Acacia: 6,
  Shrub: 7,
  EvergreenShrub: 8,
  DesertScrub: 9,
  Cactus: 10,
  DwarfShrub: 11,
  Grass: 12,
  TallGrass: 13,
  Sedge: 14,
  DuneGrass: 15,
  Fern: 16,
} as const;
export type PlantType = (typeof PlantType)[keyof typeof PlantType];

/** Number of plant type ids (0..PLANT_TYPE_COUNT-1, including `None`). */
export const PLANT_TYPE_COUNT = 17;

/** One plant type. Colours are sRGB `0xRRGGBB`; an instance's tint picks a point between them. */
export interface PlantTypeInfo {
  readonly name: string;
  readonly kind: PlantKind;
  readonly seasonality: Seasonality;
  /** Height range in metres (an instance's size byte picks a point in it). */
  readonly heightM: readonly [number, number];
  /** Foliage colour range (sRGB), in leaf. */
  readonly colors: readonly [number, number];
}

/** Plant types indexed by {@link PlantType} id (index 0 is a placeholder for "none"). */
export const PLANT_TYPES: readonly PlantTypeInfo[] = [
  {
    name: 'none',
    kind: PlantKind.Grass,
    seasonality: 'evergreen',
    heightM: [0, 0],
    colors: [0, 0],
  },
  {
    name: 'broadleaf tree',
    kind: PlantKind.Tree,
    seasonality: 'deciduous',
    heightM: [10, 22],
    colors: [0x3f7a2e, 0x5f9a3c],
  },
  {
    name: 'conifer',
    kind: PlantKind.Tree,
    seasonality: 'evergreen',
    heightM: [8, 25],
    colors: [0x1f4a2a, 0x30613a],
  },
  {
    name: 'birch',
    kind: PlantKind.Tree,
    seasonality: 'deciduous',
    heightM: [6, 15],
    colors: [0x77a148, 0x9dbf5e],
  },
  {
    name: 'rainforest tree',
    kind: PlantKind.Tree,
    seasonality: 'evergreen',
    heightM: [20, 40],
    colors: [0x1d5a1f, 0x2f7a2c],
  },
  {
    name: 'palm',
    kind: PlantKind.Tree,
    seasonality: 'evergreen',
    heightM: [6, 15],
    colors: [0x4c8a2d, 0x6fab40],
  },
  {
    name: 'acacia',
    kind: PlantKind.Tree,
    seasonality: 'dry-season',
    heightM: [4, 10],
    colors: [0x5f7f33, 0x86a04a],
  },
  {
    name: 'shrub',
    kind: PlantKind.Shrub,
    seasonality: 'deciduous',
    heightM: [1, 3],
    colors: [0x527a33, 0x6e9443],
  },
  {
    name: 'evergreen shrub',
    kind: PlantKind.Shrub,
    seasonality: 'evergreen',
    heightM: [0.5, 2],
    colors: [0x3b5c2d, 0x55733c],
  },
  {
    name: 'desert scrub',
    kind: PlantKind.Shrub,
    seasonality: 'dry-season',
    heightM: [0.4, 1.5],
    colors: [0x8a865a, 0xa59f6c],
  },
  {
    name: 'cactus',
    kind: PlantKind.Shrub,
    seasonality: 'evergreen',
    heightM: [1, 4],
    colors: [0x4c7843, 0x678f55],
  },
  {
    name: 'dwarf shrub',
    kind: PlantKind.Shrub,
    seasonality: 'deciduous',
    heightM: [0.2, 0.7],
    colors: [0x76704a, 0x8e8656],
  },
  {
    name: 'grass',
    kind: PlantKind.Grass,
    seasonality: 'deciduous',
    heightM: [0.3, 1],
    colors: [0x6d9f40, 0x8fb852],
  },
  {
    name: 'tall grass',
    kind: PlantKind.Grass,
    seasonality: 'dry-season',
    heightM: [0.8, 2.5],
    colors: [0xa59d48, 0xc4b35c],
  },
  {
    name: 'sedge',
    kind: PlantKind.Grass,
    seasonality: 'deciduous',
    heightM: [0.1, 0.4],
    colors: [0x868a52, 0x9d9c64],
  },
  {
    name: 'dune grass',
    kind: PlantKind.Grass,
    seasonality: 'evergreen',
    heightM: [0.4, 1],
    colors: [0xa6ad68, 0xbfc47c],
  },
  {
    name: 'fern',
    kind: PlantKind.Grass,
    seasonality: 'evergreen',
    heightM: [0.4, 1.5],
    colors: [0x3a782a, 0x4e9838],
  },
];

/** Plant type names indexed by id (the `vegetationType` field's categories). */
export const PLANT_TYPE_NAMES: readonly string[] = PLANT_TYPES.map((t) => t.name);

/** One species entry of a biome palette: a plant type, its relative weight within its kind. */
export interface PaletteEntry {
  readonly type: PlantType;
  readonly weight: number;
  /**
   * Only where the annual mean temperature is at least this (C), e.g. palms on warm beaches.
   * Entries whose condition fails drop out; a kind with no eligible entry keeps its first one.
   */
  readonly minMeanC?: number;
}

/**
 * What grows in one biome. Cover at a cell = `maxCover * (floor + (1 - floor) * growth) * slope *
 * altitude` (see `vegetationCover`); of the cover, trees take `treeShare` (scaled by moisture and
 * the tree line), shrubs take `shrubShare` of the rest, grasses the remainder.
 */
export interface BiomePalette {
  /** Cover fraction at full growth (0 = nothing grows: water, ice). */
  readonly maxCover: number;
  /** Share of `maxCover` present even at zero growth (cold- and drought-adapted plants). */
  readonly floor: number;
  /** Tree share of the cover at full moisture, before the tree line. */
  readonly treeShare: number;
  /** Shrub share of the non-tree cover. */
  readonly shrubShare: number;
  readonly trees: readonly PaletteEntry[];
  readonly shrubs: readonly PaletteEntry[];
  readonly grasses: readonly PaletteEntry[];
  /** Standing wood at full tree cover, tonnes of dry wood per hectare (`World.vegetationAt`). */
  readonly woodTPerHa: number;
}

const BARE: BiomePalette = {
  maxCover: 0,
  floor: 0,
  treeShare: 0,
  shrubShare: 0,
  trees: [],
  shrubs: [],
  grasses: [],
  woodTPerHa: 0,
};

const e = (type: PlantType, weight = 1, minMeanC?: number): PaletteEntry =>
  minMeanC === undefined ? { type, weight } : { type, weight, minMeanC };

/** Palettes indexed by `Biome` id. Water, sea ice and ice caps grow nothing. */
export const BIOME_PALETTES: readonly BiomePalette[] = (() => {
  const p: BiomePalette[] = new Array<BiomePalette>(BIOME_COUNT).fill(BARE);
  p[Biome.Beach] = {
    maxCover: 0.4,
    floor: 0.3,
    treeShare: 0.12,
    shrubShare: 0.35,
    trees: [e(PlantType.Palm, 3, 18), e(PlantType.Conifer, 1)],
    shrubs: [e(PlantType.EvergreenShrub)],
    grasses: [e(PlantType.DuneGrass)],
    woodTPerHa: 80,
  };
  p[Biome.Desert] = {
    maxCover: 0.3,
    floor: 0.08,
    treeShare: 0.05,
    shrubShare: 0.7,
    trees: [e(PlantType.Acacia, 2), e(PlantType.Palm, 1, 20)],
    shrubs: [e(PlantType.DesertScrub, 3), e(PlantType.Cactus, 1)],
    grasses: [e(PlantType.TallGrass)],
    woodTPerHa: 30,
  };
  p[Biome.Savanna] = {
    maxCover: 0.85,
    floor: 0.25,
    treeShare: 0.25,
    shrubShare: 0.25,
    trees: [e(PlantType.Acacia, 3), e(PlantType.BroadleafTree, 1)],
    shrubs: [e(PlantType.DesertScrub), e(PlantType.Shrub)],
    grasses: [e(PlantType.TallGrass)],
    woodTPerHa: 60,
  };
  p[Biome.Grassland] = {
    maxCover: 0.9,
    floor: 0.3,
    treeShare: 0.08,
    shrubShare: 0.15,
    trees: [e(PlantType.BroadleafTree, 2), e(PlantType.Conifer, 1)],
    shrubs: [e(PlantType.Shrub)],
    grasses: [e(PlantType.Grass)],
    woodTPerHa: 150,
  };
  p[Biome.Forest] = {
    maxCover: 0.95,
    floor: 0.4,
    treeShare: 0.75,
    shrubShare: 0.4,
    trees: [e(PlantType.BroadleafTree, 3), e(PlantType.Conifer, 1), e(PlantType.Birch, 1)],
    shrubs: [e(PlantType.Shrub, 2), e(PlantType.EvergreenShrub, 1)],
    grasses: [e(PlantType.Grass, 2), e(PlantType.Fern, 1)],
    woodTPerHa: 250,
  };
  p[Biome.Rainforest] = {
    maxCover: 1,
    floor: 0.6,
    treeShare: 0.85,
    shrubShare: 0.4,
    trees: [e(PlantType.RainforestTree, 4), e(PlantType.Palm, 1)],
    shrubs: [e(PlantType.EvergreenShrub)],
    grasses: [e(PlantType.Fern)],
    woodTPerHa: 350,
  };
  p[Biome.Taiga] = {
    maxCover: 0.9,
    floor: 0.55,
    treeShare: 0.9,
    shrubShare: 0.4,
    trees: [e(PlantType.Conifer, 5), e(PlantType.Birch, 1)],
    shrubs: [e(PlantType.EvergreenShrub), e(PlantType.DwarfShrub)],
    grasses: [e(PlantType.Sedge), e(PlantType.Grass)],
    woodTPerHa: 180,
  };
  p[Biome.Tundra] = {
    maxCover: 0.6,
    floor: 0.5,
    treeShare: 0.03,
    shrubShare: 0.4,
    trees: [e(PlantType.Birch)],
    shrubs: [e(PlantType.DwarfShrub)],
    grasses: [e(PlantType.Sedge)],
    woodTPerHa: 30,
  };
  p[Biome.Mountain] = {
    maxCover: 0.55,
    floor: 0.3,
    treeShare: 0.3,
    shrubShare: 0.45,
    trees: [e(PlantType.Conifer)],
    shrubs: [e(PlantType.EvergreenShrub), e(PlantType.DwarfShrub)],
    grasses: [e(PlantType.Grass, 1), e(PlantType.Sedge, 1)],
    woodTPerHa: 150,
  };
  return p;
})();

/** The palette of a biome id (bare for unknown ids). */
export function paletteFor(biome: number): BiomePalette {
  return BIOME_PALETTES[biome] ?? BARE;
}

/** The entries of one kind of a palette. */
export function paletteEntries(p: BiomePalette, kind: PlantKind): readonly PaletteEntry[] {
  return kind === PlantKind.Tree ? p.trees : kind === PlantKind.Shrub ? p.shrubs : p.grasses;
}

/**
 * Picks a plant type of `kind` from the palette: `r` in [0, 1) walks the cumulative weights of the
 * entries eligible at annual mean `meanC` (all entries when `meanC` is NaN). `None` if the kind
 * has no entries.
 */
export function pickPlantType(
  p: BiomePalette,
  kind: PlantKind,
  meanC: number,
  r: number,
): PlantType {
  const list = paletteEntries(p, kind);
  if (list.length === 0) return PlantType.None;
  let total = 0;
  for (const en of list) if (eligible(en, meanC)) total += en.weight;
  if (total <= 0) return (list[0] as PaletteEntry).type;
  let t = r * total;
  let lastOk: PaletteEntry = list[0] as PaletteEntry;
  for (const en of list) {
    if (!eligible(en, meanC)) continue;
    lastOk = en;
    t -= en.weight;
    if (t < 0) return en.type;
  }
  return lastOk.type;
}

/** The heaviest eligible entry of `kind` (the dominant species), `None` if none. */
export function dominantPlantType(p: BiomePalette, kind: PlantKind, meanC: number): PlantType {
  const list = paletteEntries(p, kind);
  let best: PaletteEntry | null = null;
  for (const en of list) if (eligible(en, meanC) && (!best || en.weight > best.weight)) best = en;
  return best ? best.type : list.length > 0 ? (list[0] as PaletteEntry).type : PlantType.None;
}

function eligible(en: PaletteEntry, meanC: number): boolean {
  return en.minMeanC === undefined || !(meanC < en.minMeanC);
}

/** Foliage thresholds of {@link foliage} (C, mm per season). */
export const FOLIAGE_PARAMS = {
  /** Deciduous plants leaf out between these season temperatures (C). */
  coldBare: 0,
  coldFull: 8,
  /** Dry-season plants leaf out between these season precipitations (mm per season). */
  dryBare: 30,
  dryFull: 120,
  /** Every plant is dormant below `frozen` C, fully active above `thawed` (evergreens keep 0.6). */
  frozen: -4,
  thawed: 4,
  evergreenDormant: 0.6,
} as const;

function ramp(a: number, b: number, x: number): number {
  const t = (x - a) / (b - a);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Foliage in [0, 1] for a seasonal behaviour in a season with mean temperature `tempC` and
 * precipitation `precipMm` (mm per season): 1 = full leaf (green), 0 = bare or dormant (brown
 * grass). Evergreens stay >= 0.6 (dark, dormant in frost); deciduous follows temperature
 * (bare below 0 C, full from 8 C); dry-season follows rain (bare below 30 mm, full from 120 mm)
 * and frost. For the renderer's seasonal colours (M3-05) and seasonal forage (M3-07).
 */
export function foliage(seasonality: Seasonality, tempC: number, precipMm: number): number {
  const f = FOLIAGE_PARAMS;
  const active = ramp(f.frozen, f.thawed, tempC);
  if (seasonality === 'evergreen') return f.evergreenDormant + (1 - f.evergreenDormant) * active;
  if (seasonality === 'deciduous') return ramp(f.coldBare, f.coldFull, tempC);
  return ramp(f.dryBare, f.dryFull, precipMm) * active;
}

/** Forage value of one unit of cover per kind (grazing and browsing): tree, shrub, grass. */
export const FORAGE_PALATABILITY: readonly [number, number, number] = [0.15, 0.5, 1];

/**
 * Forage index in [0, 1] in one season: `sum over kinds of cover x palatability x foliage` of the
 * kind's dominant species (its seasonal behaviour) at the season's temperature (C) and
 * precipitation (mm per season). 1 = a full, green meadow. For wildlife and herding (M3-07, M5).
 */
export function forageIndex(
  p: BiomePalette,
  treeCover: number,
  shrubCover: number,
  grassCover: number,
  meanC: number,
  tempC: number,
  precipMm: number,
): number {
  const covers = [treeCover, shrubCover, grassCover];
  let sum = 0;
  for (let kind = 0 as PlantKind; kind <= PlantKind.Grass; kind++) {
    const c = covers[kind] as number;
    if (!(c > 0)) continue;
    const t = dominantPlantType(p, kind, meanC);
    if (t === PlantType.None) continue;
    const info = PLANT_TYPES[t] as PlantTypeInfo;
    sum += c * (FORAGE_PALATABILITY[kind] as number) * foliage(info.seasonality, tempC, precipMm);
  }
  return sum > 1 ? 1 : sum;
}
