/**
 * How each wildlife species looks (M3-08): a data registry keyed by the sim's species keys
 * (`sim/wildlife/species.ts`), like the plant shapes. Adding a species = an entry here and there;
 * a test checks that both lists agree. Shapes are in units of the body length (nose, neck and tail
 * come on top), turned into triangles by `meshes.ts`; sizes are stylized, about twice life size,
 * so animals read from the god's view. See docs/ARCHITECTURE.md, "Wildlife rendering".
 */

import { Guild, SPECIES, type SpeciesInfo } from '../../sim/wildlife/species';

/** The three base meshes (one instance pool and draw call each). */
export const BODY_PLANS = ['quadruped', 'bird', 'fish'] as const;
export type BodyPlan = (typeof BODY_PLANS)[number];

export type Horns = 'none' | 'antlers' | 'curved' | 'straight' | 'swept';

export interface QuadrupedShape {
  readonly plan: 'quadruped';
  /** Leg length and thickness. */
  readonly leg: readonly [number, number];
  /** Body depth (top to belly) at the rump, middle and shoulder. */
  readonly depth: readonly [number, number, number];
  /** Rise of the back over the shoulder (a hump). */
  readonly hump: number;
  /** Body width at the shoulder; the rump is a little narrower. */
  readonly width: number;
  /** Neck length, angle above the horizontal (rad) and thickness. */
  readonly neck: readonly [number, number, number];
  /** Head length and height. */
  readonly head: readonly [number, number];
  readonly ears: number;
  readonly horns: Horns;
  readonly hornSize: number;
  /** Tail length and width at its end. */
  readonly tail: readonly [number, number];
  /** Rest pose of the neck while standing: true = feeds with the head on the ground. */
  readonly grazes: boolean;
}

export interface BirdShape {
  readonly plan: 'bird';
  /** Length of one wing, its chord at the root, and how far the tip is swept back. */
  readonly wing: readonly [number, number, number];
  readonly girth: number;
  readonly neck: number;
  readonly tail: readonly [number, number];
  /** Wing beats per second, and the share of time spent gliding. */
  readonly beat: number;
  readonly glide: number;
}

export interface FishShape {
  readonly plan: 'fish';
  /** Body height and width. */
  readonly girth: readonly [number, number];
  /** Tail fin height. */
  readonly tail: number;
  readonly dorsal: number;
}

export type AnimalShape = QuadrupedShape | BirdShape | FishShape;

/** sRGB colours; `accent` is the neck and mane, wing tips or fins, `extra` horns or beak. */
export interface AnimalColors {
  readonly coat: number;
  readonly belly: number;
  readonly accent: number;
  readonly head: number;
  readonly legs: number;
  readonly extra: number;
  /** Alternative coats; members pick one (`coat` included). */
  readonly variants?: readonly number[];
}

/** How a group arranges itself (`formation.ts`). */
export type Formation = 'scatter' | 'vee' | 'circle' | 'swarm' | 'shoal';

export interface AnimalLook {
  readonly shape: AnimalShape;
  readonly colors: AnimalColors;
  /** Drawn body length, metres. */
  readonly lengthM: number;
  readonly formation: Formation;
  /** Spacing of the formation in body lengths. */
  readonly spacing: number;
  /** Most members drawn of one group ({@link drawnCount}). */
  readonly maxDrawn: number;
  /** Birds: height over the ground, metres. */
  readonly altitudeM: number;
}

const quad = (
  lengthM: number,
  colors: AnimalColors,
  shape: Omit<QuadrupedShape, 'plan'>,
  spacing = 1.3,
): AnimalLook => ({
  shape: { plan: 'quadruped', ...shape },
  colors,
  lengthM,
  formation: 'scatter',
  spacing,
  maxDrawn: 40,
  altitudeM: 0,
});

/** Looks by species key. */
export const ANIMAL_LOOKS: Readonly<Record<string, AnimalLook>> = {
  deer: quad(
    2.7,
    {
      coat: 0xa8683a,
      belly: 0xd9b48a,
      accent: 0xa8683a,
      head: 0x8f5730,
      legs: 0x8a5a36,
      extra: 0xe3d3b4,
    },
    {
      leg: [0.62, 0.05],
      depth: [0.34, 0.33, 0.38],
      hump: 0,
      width: 0.26,
      neck: [0.48, 0.95, 0.15],
      head: [0.32, 0.15],
      ears: 0.14,
      horns: 'antlers',
      hornSize: 0.42,
      tail: [0.12, 0.08],
      grazes: true,
    },
  ),
  bison: quad(
    4,
    {
      coat: 0x5a3d28,
      belly: 0x3a271a,
      accent: 0x2e1f16,
      head: 0x21160f,
      legs: 0x2a1c13,
      extra: 0xcfc4ae,
    },
    {
      leg: [0.36, 0.075],
      depth: [0.42, 0.52, 0.66],
      hump: 0.24,
      width: 0.42,
      neck: [0.22, 0.05, 0.42],
      head: [0.36, 0.36],
      ears: 0.05,
      horns: 'curved',
      hornSize: 0.17,
      tail: [0.3, 0.05],
      grazes: true,
    },
    1.35,
  ),
  antelope: quad(
    2.5,
    {
      coat: 0xd39a55,
      belly: 0xf6efe0,
      accent: 0xd39a55,
      head: 0xe7c08a,
      legs: 0xe6cfa6,
      extra: 0x2a221c,
    },
    {
      leg: [0.7, 0.042],
      depth: [0.32, 0.31, 0.36],
      hump: 0,
      width: 0.24,
      neck: [0.44, 1.0, 0.13],
      head: [0.28, 0.13],
      ears: 0.13,
      horns: 'straight',
      hornSize: 0.46,
      tail: [0.16, 0.05],
      grazes: true,
    },
  ),
  reindeer: quad(
    2.9,
    {
      coat: 0x7d7167,
      belly: 0xb9b1a6,
      accent: 0xe4ded2,
      head: 0x6a5d52,
      legs: 0x5a5049,
      extra: 0xc9b190,
    },
    {
      leg: [0.52, 0.06],
      depth: [0.38, 0.38, 0.42],
      hump: 0.03,
      width: 0.3,
      neck: [0.42, 0.55, 0.22],
      head: [0.32, 0.17],
      ears: 0.09,
      horns: 'antlers',
      hornSize: 0.62,
      tail: [0.1, 0.09],
      grazes: true,
    },
  ),
  goat: quad(
    2.5,
    {
      coat: 0xf0ebdf,
      belly: 0xd8cfbf,
      accent: 0xf7f3ea,
      head: 0xe9e2d3,
      legs: 0xcfc4b1,
      extra: 0x26211d,
    },
    {
      leg: [0.46, 0.07],
      depth: [0.42, 0.44, 0.5],
      hump: 0.05,
      width: 0.34,
      neck: [0.34, 0.8, 0.24],
      head: [0.28, 0.17],
      ears: 0.08,
      horns: 'swept',
      hornSize: 0.28,
      tail: [0.1, 0.07],
      grazes: true,
    },
  ),
  tapir: quad(3, colorsOfTapir(), {
    leg: [0.34, 0.075],
    depth: [0.46, 0.45, 0.42],
    hump: 0,
    width: 0.38,
    neck: [0.26, 0.25, 0.3],
    head: [0.42, 0.2],
    ears: 0.08,
    horns: 'none',
    hornSize: 0,
    tail: [0.05, 0.03],
    grazes: true,
  }),
  wolf: quad(
    2.6,
    {
      coat: 0x767a80,
      belly: 0xc4c1ba,
      accent: 0x585c63,
      head: 0x767a80,
      legs: 0xa5a39d,
      extra: 0x2b2b2d,
      variants: [0x767a80, 0x55585e, 0x9b958a],
    },
    {
      leg: [0.46, 0.05],
      depth: [0.26, 0.27, 0.34],
      hump: 0,
      width: 0.22,
      neck: [0.26, 0.5, 0.2],
      head: [0.32, 0.15],
      ears: 0.11,
      horns: 'none',
      hornSize: 0,
      tail: [0.44, 0.09],
      grazes: false,
    },
    1.6,
  ),
  lion: quad(
    3.1,
    {
      coat: 0xcf9d55,
      belly: 0xe8cd9a,
      accent: 0x7a4520,
      head: 0xd8a964,
      legs: 0xc7964f,
      extra: 0x5b3418,
    },
    {
      leg: [0.38, 0.065],
      depth: [0.29, 0.29, 0.36],
      hump: 0,
      width: 0.27,
      // The short, very thick neck is the mane.
      neck: [0.22, 0.6, 0.46],
      head: [0.27, 0.21],
      ears: 0.06,
      horns: 'none',
      hornSize: 0,
      tail: [0.55, 0.05],
      grazes: false,
    },
    1.6,
  ),
  jaguar: quad(
    2.9,
    {
      coat: 0xd08a2e,
      belly: 0xf0dcb0,
      accent: 0xb87424,
      head: 0xd08a2e,
      legs: 0x9a6524,
      extra: 0x2b1c10,
      variants: [0xd08a2e, 0xd08a2e, 0x3a3029],
    },
    {
      leg: [0.32, 0.065],
      depth: [0.29, 0.28, 0.33],
      hump: 0,
      width: 0.27,
      neck: [0.2, 0.3, 0.22],
      head: [0.27, 0.2],
      ears: 0.05,
      horns: 'none',
      hornSize: 0,
      tail: [0.6, 0.05],
      grazes: false,
    },
    2,
  ),
  goose: {
    shape: {
      plan: 'bird',
      wing: [1.0, 0.36, 0.3],
      girth: 0.26,
      neck: 0.5,
      tail: [0.16, 0.2],
      beat: 1.5,
      glide: 0.1,
    },
    colors: {
      coat: 0x7b6a58,
      belly: 0xe6e0d4,
      accent: 0x4a4038,
      head: 0x1f1c1a,
      legs: 0x1f1c1a,
      extra: 0x1a1816,
    },
    lengthM: 2.2,
    formation: 'vee',
    spacing: 1.7,
    maxDrawn: 42,
    altitudeM: 46,
  },
  gull: {
    shape: {
      plan: 'bird',
      wing: [1.3, 0.3, 0.42],
      girth: 0.27,
      neck: 0.14,
      tail: [0.2, 0.26],
      beat: 1.2,
      glide: 0.65,
    },
    colors: {
      coat: 0xf6f7f8,
      belly: 0xffffff,
      accent: 0x8b95a0,
      head: 0xffffff,
      legs: 0xe0a030,
      extra: 0xe8a92c,
    },
    lengthM: 1.7,
    formation: 'circle',
    spacing: 4.5,
    maxDrawn: 34,
    altitudeM: 24,
  },
  parrot: {
    shape: {
      plan: 'bird',
      wing: [0.78, 0.38, 0.22],
      girth: 0.27,
      neck: 0.12,
      tail: [0.75, 0.14],
      beat: 2.6,
      glide: 0.05,
    },
    colors: {
      coat: 0xd8262a,
      belly: 0xe84a2c,
      accent: 0x1f63d6,
      head: 0xd8262a,
      legs: 0x2f7fe0,
      extra: 0xf2e6c8,
      variants: [0xd8262a, 0xd8262a, 0x2fae4a],
    },
    lengthM: 1.6,
    formation: 'swarm',
    spacing: 2.2,
    maxDrawn: 32,
    altitudeM: 32,
  },
  starling: {
    shape: {
      plan: 'bird',
      wing: [0.85, 0.42, 0.34],
      girth: 0.3,
      neck: 0.08,
      tail: [0.24, 0.2],
      beat: 3,
      glide: 0.25,
    },
    colors: {
      coat: 0x1d1a26,
      belly: 0x2b2736,
      accent: 0x15131b,
      head: 0x17151e,
      legs: 0x17151e,
      extra: 0xc9a94a,
    },
    lengthM: 1.05,
    formation: 'swarm',
    spacing: 2.6,
    maxDrawn: 90,
    altitudeM: 40,
  },
  herring: {
    shape: { plan: 'fish', girth: [0.26, 0.13], tail: 0.28, dorsal: 0.09 },
    colors: {
      coat: 0xb9cfdc,
      belly: 0xf2f7fa,
      accent: 0x8fb0c2,
      head: 0xa9c1cf,
      legs: 0x8fb0c2,
      extra: 0x8fb0c2,
    },
    lengthM: 1.5,
    formation: 'shoal',
    spacing: 0.85,
    maxDrawn: 90,
    altitudeM: 0,
  },
  tuna: {
    shape: { plan: 'fish', girth: [0.32, 0.22], tail: 0.44, dorsal: 0.16 },
    colors: {
      coat: 0x2f5f9e,
      belly: 0xdfe8ee,
      accent: 0xe8c33a,
      head: 0x27497c,
      legs: 0xe8c33a,
      extra: 0x27497c,
    },
    lengthM: 3.6,
    formation: 'shoal',
    spacing: 1.2,
    maxDrawn: 36,
    altitudeM: 0,
  },
  'reef-fish': {
    shape: { plan: 'fish', girth: [0.5, 0.13], tail: 0.34, dorsal: 0.2 },
    colors: {
      coat: 0xffa21f,
      belly: 0xffd35a,
      accent: 0xffffff,
      head: 0xffa21f,
      legs: 0xffe27a,
      extra: 0xffffff,
      variants: [0xffa21f, 0xffd62e, 0x35b8ff, 0xff5a6e],
    },
    lengthM: 1.4,
    formation: 'shoal',
    spacing: 1.05,
    maxDrawn: 80,
    altitudeM: 0,
  },
  trout: {
    shape: { plan: 'fish', girth: [0.27, 0.15], tail: 0.3, dorsal: 0.1 },
    colors: {
      coat: 0x9a8a4e,
      belly: 0xead9a8,
      accent: 0xb5623c,
      head: 0x7f7440,
      legs: 0xb5623c,
      extra: 0x7f7440,
    },
    lengthM: 1.6,
    formation: 'shoal',
    spacing: 1.05,
    maxDrawn: 50,
    altitudeM: 0,
  },
};

/** Dark front, pale saddle and rump: the Malayan tapir, the one that reads from above. */
function colorsOfTapir(): AnimalColors {
  return {
    coat: 0xc9c6c0,
    belly: 0x3a3634,
    accent: 0x2b2827,
    head: 0x2b2827,
    legs: 0x262322,
    extra: 0x2b2827,
  };
}

/** Looks in the order of the sim's species ids. Throws if a species has none. */
export function looksFor(species: readonly SpeciesInfo[] = SPECIES): readonly AnimalLook[] {
  return species.map((s) => {
    const look = ANIMAL_LOOKS[s.key];
    if (!look) throw new Error(`no look for species '${s.key}' (render/wildlife/looks.ts)`);
    return look;
  });
}

/** Marker colour from orbit per guild (sRGB): light, so it reads on every biome. */
export const GUILD_MARKER_COLORS: Readonly<Record<Guild, number>> = {
  [Guild.Grazer]: 0xffdf9e,
  [Guild.Predator]: 0xff8a5c,
  [Guild.Bird]: 0xffffff,
  [Guild.Fish]: 0x9fe8ff,
};

/** Groups up to this many animals are drawn one to one. */
export const DRAWN_ONE_TO_ONE = 24;

/**
 * Members drawn of a group of `size` animals (fractional while a size eases): one to one up to
 * {@link DRAWN_ONE_TO_ONE}, then ever fewer per animal, never more than `max`. So small groups show
 * their true number and a larger group always looks at least as large.
 */
export function drawnCount(size: number, max: number): number {
  if (!(size > 0)) return 0;
  const n = Math.max(1, size);
  const linear = Math.min(DRAWN_ONE_TO_ONE, max);
  if (n <= linear) return n;
  const room = max - linear;
  return room > 0 ? linear + room * (1 - Math.exp(-(n - linear) / room)) : linear;
}
