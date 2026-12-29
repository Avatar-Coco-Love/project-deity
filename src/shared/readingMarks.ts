/**
 * The mark of each reading (M5-47): a colour and a shape, so that nobody has to tell colours apart.
 * One definition for the signs over people who talk and for the card of a person, where the player
 * learns what they mean. Plain data. See docs/ARCHITECTURE.md, "Beliefs".
 */

import { Reading } from './chronicle';

/** A closed line through points, within -1..1, y up. */
export type Outline = readonly (readonly [number, number])[];

export interface ReadingMark {
  /** sRGB. Meant for a dark ground ({@link MARK_GROUND}). */
  readonly color: number;
  /** Filled by the even-odd rule: an outline within another is a hole. */
  readonly shape: readonly Outline[];
}

/** The mark as an SVG path, y down, for `fill-rule: evenodd`. */
export const markPath = (shape: ReadingMark['shape']): string =>
  shape
    .map((line) => `M${line.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}Z`)
    .join('');

/** What lies behind a mark: the cards have the same. */
export const MARK_GROUND = 0x0b0d17;

/** `n` points round (`x`, `y`); every second one at `inner` instead of `r`, if given. */
const round = (n: number, r: number, x = 0, y = 0, inner = r): Outline =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    const at = i % 2 === 0 ? r : inner;
    return [x + at * Math.sin(a), y + at * Math.cos(a)] as const;
  });

const HEART: Outline = Array.from({ length: 28 }, (_, i) => {
  const t = (2 * Math.PI * i) / 28;
  const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
  return [(16 * Math.sin(t) ** 3) / 17, (y + 2.5) / 17] as const;
});

const BOLT: Outline = [
  [0.4, 0.98],
  [-0.62, -0.14],
  [-0.06, -0.14],
  [-0.36, -0.98],
  [0.62, 0.22],
  [0.08, 0.22],
];

const SQUARE: Outline = [
  [0.74, 0.74],
  [0.74, -0.74],
  [-0.74, -0.74],
  [-0.74, 0.74],
];

/** A drop with its point up. */
const DROP: Outline = Array.from({ length: 28 }, (_, i) => {
  const t = (2 * Math.PI * i) / 28;
  return [0.95 * Math.sin(t) * Math.sin(t / 2) ** 1.4, 0.95 * Math.cos(t)] as const;
});

/** Two hills. */
const HILLS: Outline = [
  [-0.98, -0.66],
  [-0.3, 0.72],
  [0.12, -0.08],
  [0.4, 0.34],
  [0.98, -0.66],
];

/** Head and body of somebody; between them it is empty. */
const SOMEONE: readonly Outline[] = [
  round(16, 0.33, 0, 0.62),
  [
    [-0.3, 0.2],
    [0.3, 0.2],
    [0.5, -0.02],
    [0.5, -0.96],
    [-0.5, -0.96],
    [-0.5, -0.02],
  ],
];

/** A fir and its trunk. */
const TREE: readonly Outline[] = [
  [
    [0, 0.98],
    [0.46, 0.1],
    [-0.46, 0.1],
  ],
  [
    [0, 0.5],
    [0.86, -0.5],
    [-0.86, -0.5],
  ],
  [
    [-0.17, -0.5],
    [0.17, -0.5],
    [0.17, -0.96],
    [-0.17, -0.96],
  ],
];

/** Somebody lies in bed. */
const EASE: readonly Outline[] = [
  [
    [-0.9, -0.7],
    [0.9, -0.7],
    [0.9, -0.3],
    [-0.9, -0.3],
  ],
  round(14, 0.36, -0.5, 0.12),
  [
    [-0.06, -0.2],
    [0.9, -0.2],
    [0.9, 0.12],
    [-0.06, 0.12],
  ],
];

/** Complete by type: a new reading does not compile until it has its mark here. */
export const READING_MARKS: Readonly<Record<Reading, ReadingMark>> = {
  /** A heart. */
  [Reading.Mercy]: { color: 0x4fe0a0, shape: [HEART] },
  /** A bolt. */
  [Reading.Wrath]: { color: 0xff6a45, shape: [BOLT] },
  /** A star. */
  [Reading.Wonder]: { color: 0xffdc4a, shape: [round(10, 0.98, 0, -0.06, 0.42)] },
  /** An empty ring: nothing came. */
  [Reading.Neglect]: { color: 0x86b4ff, shape: [round(24, 0.88), round(24, 0.5)] },
  /** A die. People never tell this one, so it is only on cards. */
  [Reading.Chance]: {
    color: 0xc4c8d4,
    shape: [SQUARE, round(12, 0.2, -0.32, 0.32), round(12, 0.2, 0.32, -0.32)],
  },
  /** A bed with somebody in it. */
  [Reading.Ease]: { color: 0xc9a2ff, shape: EASE },
};

/** Somebody asks the god for something (M5-38): for rain, */
export const PRAYER_SIGN = 'prayer';
/** for a way over steep ground, or for the return of someone who is lost (M5-58). */
export const WAY_SIGN = 'prayerWay';
export const LOST_SIGN = 'prayerLost';
/** For firewood (M5-59). */
export const WOOD_SIGN = 'prayerWood';
/** All that can stand in a sign over somebody, or beside a line of a card. */
export type SignMark =
  Reading | typeof PRAYER_SIGN | typeof WAY_SIGN | typeof LOST_SIGN | typeof WOOD_SIGN;
export const SIGN_MARKS: Readonly<Record<SignMark, ReadingMark>> = {
  ...READING_MARKS,
  /** What they ask for; which need has which is in `PRAYED_FOR`. */
  [PRAYER_SIGN]: { color: 0x9ad7ff, shape: [DROP] },
  [WAY_SIGN]: { color: 0xe6bd8c, shape: [HILLS] },
  [LOST_SIGN]: { color: 0xffb9d6, shape: SOMEONE },
  [WOOD_SIGN]: { color: 0xd8b07a, shape: TREE },
};
