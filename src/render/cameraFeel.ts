/**
 * How the camera feels under the fingers: every number to tune after a try on a phone, and nothing
 * else. Pixels are CSS px (a thumb covers about 45). The code that uses them: `gestures.ts` (what
 * the fingers mean), `orbitController.ts` (what the camera does), `grabGround.ts` (how the ground
 * follows a finger), `cameraFlight.ts` (flights). See docs/ARCHITECTURE.md, "Rendering and camera".
 */

/** A height the compass offers. */
export interface CameraStop {
  readonly id: 'ground' | 'village' | 'valley' | 'world';
  readonly label: string;
  /** From the camera to the place it looks at (metres). The planet's radius is 6371. */
  readonly rangeM: number;
}

/** The stops of the compass, from low to high. */
export const CAMERA_STOPS: readonly CameraStop[] = [
  // The lowest there is: among the people, the horizon in sight.
  { id: 'ground', label: 'Ground', rangeM: 60 },
  // The huts and who is between them; people are still large enough to be tapped.
  { id: 'village', label: 'Village', rangeM: 180 },
  // The land around, still a little tilted.
  { id: 'valley', label: 'Valley', rangeM: 1200 },
  // The whole planet, also on a phone held upright.
  { id: 'world', label: 'World', rangeM: 12_742 },
];

/** The stops not higher than `maxRangeM`: a limit by rank (M5-39) goes in here. */
export function stopsWithin(maxRangeM = Infinity): readonly CameraStop[] {
  return CAMERA_STOPS.filter((s) => s.rangeM <= maxRangeM);
}

export const TAP = {
  /** A press that moves no farther than this (px) is still a tap or a hold. */
  slopPx: 10,
  /** The longest tap (ms). */
  maxMs: 300,
  /** Second tap of a double tap: at most so long after the first (ms), and so near to it (px). */
  doubleMs: 300,
  doublePx: 40,
  /** A press this long without moving is a hold (ms). */
  holdMs: 500,
  /**
   * With Raise or Lower on, one finger draws once it has been down this long (ms), moving or not.
   * Until then a second finger may join to move the camera, and no faith is spent. Shorter = answers
   * sooner, but two fingers that land one after the other shape the land.
   */
  drawMs: 150,
} as const;

/**
 * Two fingers. Each gesture begins only when the fingers have gone this far for it, counted from
 * where they came down, and then from there: what was needed to begin is not made up for. Larger =
 * calmer, but it answers later.
 */
export const TWO_FINGERS = {
  /** Pinch: change of the distance between the fingers (px). */
  pinchPx: 14,
  /** Twist: turn of the line between them (degrees), and how far a finger went for it (px). */
  twistDeg: 7,
  twistPx: 10,
  /** Tilt: both fingers up or both down, the one that went less far (px). */
  tiltPx: 14,
  /** The same sideways: moves the ground. */
  slidePx: 14,
  /** While one of them is on, another needs this many times as much to join in. */
  laterFactor: 2,
  /** How far the view turns for a twist of the fingers (1 = the ground turns with them). */
  twistRate: 1,
  /** Tilt per px (radians): 0.005 = the whole way in ~265 px. */
  tiltPerPx: 0.005,
} as const;

/** One finger on the ground. */
export const GRAB = {
  /**
   * The ground keeps to the finger exactly while it is seen steeper than this: degrees between the
   * line of sight and the vertical there, near the ground and from orbit. Beyond, toward the
   * horizon or the rim of the planet, it falls behind the finger more and more; else a finger near
   * the horizon would drag kilometres. Higher = exact farther out, but faster there.
   */
  exactNearDeg: 83,
  exactFarDeg: 60,
  /**
   * While the ground is dragged the camera keeps its height over uneven ground by up to this share
   * of its range, so that the ground does not slip from the finger; steeper ground lifts it.
   */
  levelShare: 0.25,
  /**
   * Ground beyond this latitude (degrees) rolls the planet like a ball, over the pole too, and north
   * turns away; elsewhere north stays where it is on the screen.
   */
  polarDeg: 72,
} as const;

/** The setting "One finger: turns". */
export const TURN_VIEW = {
  /** Heading change per px dragged sideways near the ground (radians); also the right mouse button. */
  perPx: 0.004,
  /** Radians the planet turns per px, at 1 radius of height and above. */
  orbitPerPx: 0.005,
} as const;

/** The world goes on after a flick. */
export const GLIDE = {
  /** The speed falls to 37 % in this time (s): longer = slides farther. */
  tauS: 0.35,
  /** It ends below this (px/s). */
  stopPxPerS: 15,
  /** A slower lift is no flick (px/s); a faster one counts as this. */
  minPxPerS: 60,
  maxPxPerS: 6000,
  /** The speed is taken from the last so many ms before the lift. */
  windowMs: 100,
  /** A finger that rested this long before the lift (ms) does not flick. */
  restMs: 60,
  /** Nor does the last finger of two this soon after the other one left (ms). */
  afterTwoMs: 120,
  /** Never faster than this many camera ranges (at most planet radii) per second over the ground. */
  maxRangesPerS: 6,
} as const;

export const ZOOM = {
  /** Double tap and slide: zoom per px, as a pinch by this factor (e to the ...). Down = closer. */
  slidePerPx: 0.006,
  /** Mouse wheel, per px of the wheel. */
  wheelPerPx: 0.001,
} as const;

/** Flights: double tap, compass, following. */
export const FLIGHT = {
  /** A double tap comes down to this share of the range. */
  tapCloser: 0.4,
  /** Time (s): at least, more per e-fold of range and per range of way, at most. */
  minS: 0.45,
  perZoomS: 0.12,
  perWayS: 0.15,
  maxS: 1.4,
} as const;

/** Following a person. */
export const FOLLOW = {
  /** From farther away than this (m) the camera comes this near first. */
  fromM: 140,
  toM: 90,
  /** How softly the camera goes with them (s). */
  tauS: 0.25,
  /** They are never farther from the middle than this share of the range (fast time). */
  leash: 0.2,
} as const;

/**
 * The player's own tilt adds to the automatic one. Up to the first range (planet radii) it counts in
 * full, from the second on not at all; there it is forgotten.
 */
export const OWN_TILT = { fullRange: 0.3, goneRange: 1.2 } as const;

/** What the player chose in the menu. */
export interface CameraSettings {
  /** What one finger does near the ground: move it, or turn the view (and move ahead and back). */
  readonly oneFinger: 'moves' | 'turns';
  /** Where the view tilts when two fingers slide up. */
  readonly tiltUp: 'horizon' | 'ground';
  /** The world goes on after a flick. */
  readonly glide: boolean;
}

export const DEFAULT_CAMERA_SETTINGS: CameraSettings = {
  oneFinger: 'moves',
  tiltUp: 'horizon',
  glide: true,
};
