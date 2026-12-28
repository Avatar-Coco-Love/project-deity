/** Where the powers stand: around the hand (M5-54) and around a held place (M5-55). Pure, tested. */

/** Diameter of a power in the fan (CSS px). */
export const DISC_PX = 72;
/** Least distance from the middle of the hand to the middle of a power, and between two of them. */
const NEAREST_PX = 112;
const APART_PX = DISC_PX + 6;
/** Angle of the arc of many powers (radians). */
const RAISED_ARC = (74 * Math.PI) / 180;

/**
 * Middles of `count` powers from the middle of the hand (CSS px, x right, y down): a quarter circle
 * from straight above to the left of it, around a thumb in the corner. More powers, a wider arc; from
 * five on it would reach the clock on a screen 360 px wide, so it ends above the bottom row (M5-37).
 */
export function fanPlaces(count: number): readonly { readonly x: number; readonly y: number }[] {
  // One alone stands between the two ends.
  if (count === 1) return [place(NEAREST_PX, Math.PI / 4)];
  const step = (count < 5 ? Math.PI / 2 : RAISED_ARC) / (count - 1);
  const radius = Math.max(NEAREST_PX, APART_PX / (2 * Math.sin(step / 2)));
  return Array.from({ length: count }, (_, i) => place(radius, i * step));
}

const place = (radius: number, angle: number) => ({
  x: -Math.round(radius * Math.sin(angle)),
  y: -Math.round(radius * Math.cos(angle)),
});

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A part of the page (CSS px). */
export interface Area {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const DEG = Math.PI / 180;
/** Angles (degrees) between two powers of the ring, from wide to narrow. */
const RING_STEPS = [60, 45, 40, 36, 32, 28, 24, 21, 18, 16, 14];
/** How much farther out than needed they may stand (px). */
const RING_FARTHER_PX = [0, 20, 40, 60, 90, 120, 160];
/** Within this angle (degrees) of straight below the finger, the hand covers them. */
const UNDER_HAND_DEG = 60;

/**
 * Middles of `count` powers from the held place `at` (CSS px, x right, y down): an arc over the
 * finger, which turns to the side and flattens where the edges need it. All of them stand inside the
 * first of `areas` that has room, clear of each other and at least 112 px from the finger, so none is
 * under it; below the finger, where the hand is, only if there is no other room.
 */
export function ringPlaces(count: number, at: Point, areas: readonly Area[]): readonly Point[] {
  const arcs = arcsOf(count);
  for (const area of areas) {
    const arc = arcs.find((places) => isInside(places, at, area));
    if (arc) return arc;
  }
  // Many powers at an edge: the arc about a point beside the finger that is nearest to it.
  const last = areas.at(-1);
  let best: { readonly places: readonly Point[]; readonly far: number } | null = null;
  for (const places of last ? arcs : []) {
    const shift = shiftInto(places, at, last as Area);
    const moved = places.map(({ x, y }) => ({ x: x + shift.x, y: y + shift.y }));
    const away = moved.map(({ x, y }) => Math.hypot(x, y));
    const far = Math.max(...away);
    if (best && far >= best.far) continue;
    if (Math.min(...away) >= NEAREST_PX && isInside(moved, at, last as Area)) {
      best = { places: moved, far };
    }
  }
  if (best) return best.places;
  // No screen is so small, but the powers must not be lost.
  return fanPlaces(count);
}

const isInside = (places: readonly Point[], at: Point, area: Area): boolean =>
  places.every(
    ({ x, y }) =>
      at.x + x >= area.left + DISC_PX / 2 &&
      at.x + x <= area.right - DISC_PX / 2 &&
      at.y + y >= area.top + DISC_PX / 2 &&
      at.y + y <= area.bottom - DISC_PX / 2,
  );

/** How far the powers around `at` must move to be inside `area` (px). */
function shiftInto(places: readonly Point[], at: Point, area: Area): Point {
  const half = DISC_PX / 2;
  const along = (all: readonly number[], from: number, to: number): number =>
    Math.max(0, from + half - Math.min(...all)) + Math.min(0, to - half - Math.max(...all));
  return {
    x: along(
      places.map((p) => at.x + p.x),
      area.left,
      area.right,
    ),
    y: along(
      places.map((p) => at.y + p.y),
      area.top,
      area.bottom,
    ),
  };
}

/** Every arc `count` powers can stand on, the best first; worked out once. */
const known = new Map<number, readonly (readonly Point[])[]>();
function arcsOf(count: number): readonly (readonly Point[])[] {
  const before = known.get(count);
  if (before) return before;
  const arcs: { readonly places: readonly Point[]; readonly cost: number }[] = [];
  for (const [i, step] of RING_STEPS.entries()) {
    if (step * count > 360) continue;
    const least = count === 1 ? 0 : APART_PX / (2 * Math.sin((step / 2) * DEG)) + 1;
    for (const farther of RING_FARTHER_PX) {
      const radius = Math.max(NEAREST_PX, least) + farther;
      // To the left first: more people use the right hand, which comes from the other side.
      for (let turn = 0; turn < 360; turn += 5) {
        const middle = turn <= 180 ? -turn : turn - 180;
        const angles = Array.from(
          { length: count },
          (_, j) => middle + (j - (count - 1) / 2) * step,
        );
        const underHand = angles.reduce(
          (sum, a) => sum + Math.max(0, UNDER_HAND_DEG - Math.abs(180 - Math.abs(wrapDeg(a)))),
          0,
        );
        arcs.push({
          places: angles.map((a) => place(radius, -a * DEG)),
          cost: Math.abs(middle) + 2 * underHand + (radius - NEAREST_PX) + 10 * i,
        });
      }
    }
  }
  const best = arcs.sort((p, q) => p.cost - q.cost).map(({ places }) => places);
  known.set(count, best);
  return best;
}

/** The same angle between -180 and 180. */
const wrapDeg = (a: number): number => ((((a + 180) % 360) + 360) % 360) - 180;
