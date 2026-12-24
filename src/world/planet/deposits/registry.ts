/**
 * Mineral deposits (M5-01): a typed data registry, like the plant palettes. Adding a deposit means
 * adding an entry; the planet stage, the queries, the overlay and the place card all read this
 * list. Rules are pure functions of the place. See docs/ARCHITECTURE.md, "Deposits and fish".
 */

import { smoothstep } from '../../../shared/math';
import { CoastType } from '../coasts/params';
import { Landform } from '../tectonics';

/** Deposit ids (the `deposit` planet field). Stable: append new ones at the end. */
export const DepositType = {
  None: 0,
  Stone: 1,
  Clay: 2,
  Salt: 3,
  Iron: 4,
  Copper: 5,
  Tin: 6,
} as const;
export type DepositType = (typeof DepositType)[keyof typeof DepositType];

/** What the rules know of a planet cell (dry land that is not under an ice cap). */
export interface DepositSite {
  /** Rise over run. */
  slope: number;
  /** Metres the rivers cut into the ground. */
  incisionM: number;
  /** Metres above the sea. */
  heightM: number;
  /** `CoastType`. */
  coast: number;
  /** Largest discharge (km^2-equivalent) of a river in the cell or next to it, 0 without one. */
  river: number;
  /** A lake next to the cell. */
  lakeShore: boolean;
  /** Metres below the rim of the closed basin the cell lies in, 0 outside one. */
  basinM: number;
  rainMm: number;
  /** Warmest season, C. */
  warmestC: number;
  /** Smooth noise in about [-1, 1], with patches of a few hundred metres. */
  patch: number;
}

/** Ore: thin veins in mountain belts. */
export interface VeinRule {
  /** Share of the veins per kind of belt, by the landform of the nearest plate boundary. */
  readonly belts: Readonly<Partial<Record<Landform, number>>>;
  /** The same for worn mountains far from any boundary of today. */
  readonly oldBelt: number;
  /** Veins per km2 of land. */
  readonly perKm2: number;
  /** Least distance between two of them, m. */
  readonly spacingM: number;
  /** Length in planet cells (~72 m each). */
  readonly length: readonly [number, number];
}

export interface DepositInfo {
  readonly name: string;
  /** What to call it in a sentence. */
  readonly plain: string;
  /**
   * Tonnes in one planet cell (~0.5 ha), poorest to richest: what hand tools reach near the
   * surface, not all there is.
   */
  readonly tonnes: readonly [number, number];
  /** Overlay colour, sRGB. */
  readonly color: number;
  /** Wide deposits: richness in [0, 1] at a place, 0 = none. */
  readonly spread?: (s: DepositSite) => number;
  readonly vein?: VeinRule;
}

/** Hot and dry enough that water leaves its salt behind, 0..1. */
const evaporation = (s: DepositSite): number =>
  (1 - smoothstep(120, 260, s.rainMm)) * smoothstep(14, 22, s.warmestC);

/**
 * By {@link DepositType}; `null` for none. A cell holds one deposit: an ore before the wide ones,
 * and of those the richest.
 */
export const DEPOSITS: readonly (DepositInfo | null)[] = [
  null,
  {
    name: 'Stone',
    plain: 'stone',
    tonnes: [2000, 20000],
    color: 0x8d99a6,
    // Bare rock: steep ground, gorges and cliffs, and a few crags in gentle country.
    spread: (s) =>
      Math.max(
        smoothstep(0.14, 0.4, s.slope),
        smoothstep(8, 30, s.incisionM),
        s.coast === CoastType.Cliff ? 0.7 : s.coast === CoastType.Rocky ? 0.5 : 0,
        s.patch > 0.62 ? 0.3 : 0,
      ),
  },
  {
    name: 'Clay',
    plain: 'clay',
    tonnes: [500, 5000],
    color: 0xc4693d,
    // Laid down by slow water: flat ground at rivers, lakes and marshes.
    spread: (s) => {
      const water = Math.max(
        s.river > 0 ? 0.35 + 0.65 * smoothstep(0.2, 3, s.river) : 0,
        s.lakeShore ? 0.7 : 0,
        s.coast === CoastType.Marsh ? 0.6 : 0,
      );
      return s.patch < -0.35 ? 0 : water * (1 - smoothstep(0.06, 0.16, s.slope));
    },
  },
  {
    name: 'Salt',
    plain: 'salt',
    tonnes: [100, 2000],
    color: 0xf4f1ff,
    // Dried-up water: the floors of closed basins and flat shores, where it is hot and dry.
    spread: (s) => {
      const pan = smoothstep(0, 1.5, s.basinM);
      const flat = s.coast === CoastType.Beach || s.coast === CoastType.Marsh;
      const shore = flat && s.heightM < 12 && s.patch > 0 ? 0.6 : 0;
      return Math.max(pan, shore) * evaporation(s) * (1 - smoothstep(0.1, 0.2, s.slope));
    },
  },
  {
    name: 'Iron ore',
    plain: 'iron ore',
    tonnes: [100, 1500],
    color: 0x7d1128,
    // Old rock: worn ranges, and the roots of the ones where continents meet.
    vein: {
      belts: { [Landform.Collision]: 0.6 },
      oldBelt: 1,
      perKm2: 0.18,
      spacingM: 900,
      length: [5, 9],
    },
  },
  {
    name: 'Copper ore',
    plain: 'copper ore',
    tonnes: [50, 800],
    color: 0x1fb58f,
    // Volcanoes over sinking sea floor, and rifts.
    vein: {
      belts: { [Landform.CoastalRange]: 1, [Landform.IslandArc]: 1, [Landform.Rift]: 0.5 },
      oldBelt: 0.04,
      perKm2: 0.12,
      spacingM: 900,
      length: [4, 8],
    },
  },
  {
    name: 'Tin ore',
    plain: 'tin ore',
    tonnes: [10, 120],
    color: 0x8e44ad,
    // Granite of colliding continents; the rarest, so bronze needs a journey.
    vein: {
      belts: { [Landform.Collision]: 1 },
      oldBelt: 0.04,
      perKm2: 0.05,
      spacingM: 1500,
      length: [3, 5],
    },
  },
];

/** Display names by {@link DepositType}. */
export const DEPOSIT_NAMES: readonly string[] = DEPOSITS.map((d) => d?.name ?? 'none');

/** Tonnes of a deposit at `richness` 1..255 (the `depositRichness` field): even steps by ratio. */
export function depositTonnes(type: number, richness: number): number {
  const range = DEPOSITS[type]?.tonnes;
  if (!range || !(richness > 0)) return 0;
  return range[0] * (range[1] / range[0]) ** ((richness - 1) / 254);
}
