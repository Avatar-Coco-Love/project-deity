/**
 * The signs over people who talk (M5-47): a speech bubble with the mark of the reading over whoever
 * tells a story, a thought bubble over whoever changed their mind, and one with what they ask for over
 * whoever prays, for as long as they wait for an answer (M5-38). Which talks earn one, how long
 * it stays and who gets one when many want it is decided here; the layer says where people are. One
 * draw call, none while nobody has a sign. See docs/ARCHITECTURE.md, "Signs of talk".
 */

import * as THREE from 'three';
import type { EventId } from '../../shared/chronicle';
import type { StoryToldEvent } from '../../shared/events';
import {
  MARK_GROUND,
  PRAYER_SIGN,
  type ReadingMark,
  SIGN_MARKS,
  type SignMark,
} from '../../shared/readingMarks';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { Plea } from '../../sim/daily';
import { prayedFor } from '../../sim/worship';
import { hexToLinearRgb } from '../../world/biomes';
import { glslFloat as f } from '../atmosphere';
import { InstancePool } from '../instancing';
import type { PlanetUniforms } from '../planetMaterials';

/** Most signs at once. */
export const MAX_SIGNS = 12;
/** A sign goes this long after the talk (s of real time while the world runs). */
export const SIGN_S = 5;
/** Without a free place until then there is none: it would be gone before it is read. */
const LATEST_S = 3;
/** No sign goes sooner than this (s), also if whoever it was over has gone in. */
export const LEAST_S = 1.5;
/** In and out (s). */
const FADE_S = 0.3;
/** How strong a sign can be at least (distance, fog) to be given a place. */
const LEAST_STRENGTH = 0.3;

/** Radius of the bubble and its size with the tail, as shares of that. */
const REACH = 1.75;
const GLYPH = 0.68;
/** Middle of the bubble over what it points at: shares of the radius, and CSS px. */
const RISE = 1.5;
const RISE_PX = 2;
/** Drawn as if this much nearer (m), so that huts and shrubs beside them do not cut into it. */
const LIFT_M = 6;

/** Whether a telling is news: for whoever hears it for the first time, or thinks anew. */
export const isTold = ({ heard }: Pick<StoryToldEvent, 'heard'>): boolean =>
  heard === 'new' || heard === 'turned';

export interface TalkSign {
  readonly id: number;
  mark: SignMark;
  /** They ask the god for something: it stays until that is over. */
  asks: boolean;
  /** They changed their mind; else they tell. */
  turned: boolean;
  event: EventId;
  /** Since the talk (s). */
  age: number;
  /** Has one of the places, and since when (s). */
  shown: boolean;
  stood: number;
  /** The frame they were last offered a place in. */
  frame: number;
  opacity: number;
  strength: number;
  /** Whoever it was over is out of sight: it ends where it is, for nobody any more. */
  left: boolean;
  /** Top of their head from the middle of the planet (m). */
  headX: number;
  headY: number;
  headZ: number;
  /** Middle of the bubble from the camera (m), and its radius (m, CSS px). */
  x: number;
  y: number;
  z: number;
  radiusM: number;
  px: number;
}

/** Whose prayer is open, and for what (without: rain). */
export interface SignedPrayer {
  readonly person: number;
  readonly event: EventId;
  readonly need?: Plea;
}

export interface TalkSigns {
  readonly mesh: THREE.Mesh;
  readonly count: number;
  readonly triangles: number;
  /** Shown now, the farthest first. */
  readonly shown: readonly TalkSign[];
  /** `id` tells a story as `reading`, or (`turned`) has come to see it so. */
  add(id: number, reading: SignMark, turned: boolean, event: EventId): void;
  /** Whose prayers are open, and which. */
  setPrayers(prayers: readonly SignedPrayer[]): void;
  /** Nobody has a sign any more. */
  clear(): void;
  /** `dt`: real seconds; `lived`: those of them in which the world ran. */
  begin(dt: number, lived: number): void;
  /** Whether they wait for a place. */
  isWaiting(id: number): boolean;
  /**
   * Somebody drawn this frame, the nearest first: the top of their head from the middle of the
   * planet (m), the radius for a sign (px) and how strong it would be there (0..1).
   */
  offer(id: number, x: number, y: number, z: number, px: number, strength: number): void;
  /** `focal`: pixels per metre at 1 m; `radius`: of the planet in units of the camera. */
  end(
    camera: THREE.PerspectiveCamera,
    focal: number,
    radius: number,
    viewport: { readonly width: number; readonly height: number },
  ): void;
  /** The sign shown over them. */
  of(id: number): TalkSign | null;
  dispose(): void;
}

/** Distance to the edge of a mark, negative inside, in its own units. */
export function markDistance({ shape }: ReadingMark, x: number, y: number): number {
  let least = Infinity;
  let inside = false;
  for (const line of shape) {
    for (let i = 0; i < line.length; i++) {
      const [ax, ay] = line[i] as readonly [number, number];
      const [bx, by] = line[(i + 1) % line.length] as readonly [number, number];
      const [dx, dy] = [bx - ax, by - ay];
      const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
      const t = Math.min(1, Math.max(0, along));
      least = Math.min(least, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      if (ay > y !== by > y && x < ax + ((y - ay) / dy) * dx) inside = !inside;
    }
  }
  return inside ? -least : least;
}

const KINDS = Object.keys(SIGN_MARKS);
const MARKS = Object.values(SIGN_MARKS);
/** Where the mark of a sign lies in the texture. */
const placeOf = (mark: SignMark): number => KINDS.indexOf(String(mark));
const CELL = 40;

/** All marks side by side: 0.5 at the edge, more inside. */
function markTexture(): THREE.DataTexture {
  const width = CELL * MARKS.length;
  const data = new Uint8Array(width * CELL);
  for (const [k, mark] of MARKS.entries()) {
    for (let j = 0; j < CELL; j++) {
      for (let i = 0; i < CELL; i++) {
        const d = markDistance(mark, (2 * i + 1) / CELL - 1, (2 * j + 1) / CELL - 1);
        data[j * width + k * CELL + i] = Math.round(255 * Math.min(1, Math.max(0, 0.5 - d)));
      }
    }
  }
  const texture = new THREE.DataTexture(data, width, CELL, THREE.RedFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  // Rows of single bytes.
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

const VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform vec2 uHalfViewport;
uniform vec3 uColor[${MARKS.length}];
attribute vec4 iAt;
// Reading, thought (1) or speech (0), opacity, depth as a fraction of the distance.
attribute vec4 iMark;
varying mediump vec2 vAt;
varying mediump vec3 vColor;
varying mediump vec4 vMark;
void main() {
  vec3 at = mat3(viewMatrix) * iAt.xyz * (uPlanetRadius / ${f(PLANET_RADIUS_M)});
  vec4 c = projectionMatrix * vec4(at, 1.0);
  vec4 near = projectionMatrix * vec4(at * iMark.w, 1.0);
  vAt = position.xy * ${f(REACH)};
  vColor = uColor[int(iMark.x + 0.5)];
  vMark = vec4(iMark.xyz, iAt.w);
  gl_Position = vec4(c.xy / c.w + vAt * iAt.w / uHalfViewport, near.z / near.w, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform mediump sampler2D uMarks;
uniform mediump vec3 uGroundColor;
varying mediump vec2 vAt;
varying mediump vec3 vColor;
varying mediump vec4 vMark;
void main() {
  // One pixel in units of the radius.
  mediump float e = 1.0 / vMark.w;
  mediump float d = length(vAt) - 1.0;
  if (vMark.y > 0.5) {
    // Thought: two drops under it.
    d = min(d, length(vAt - vec2(0.0, -1.22)) - 0.2);
    d = min(d, length(vAt - vec2(0.0, -1.56)) - 0.12);
  } else {
    // Speech: a tail.
    d = min(d, max(abs(vAt.x) * 0.92 - (vAt.y + 1.5) * 0.42, vAt.y));
  }
  mediump float body = 1.0 - smoothstep(-0.5 * e, 0.5 * e, d);
  mediump float rim = smoothstep(-0.13 - 0.7 * e, -0.13, d);
  mediump vec2 g = clamp(vAt / ${f(GLYPH)} * 0.5 + 0.5, 0.02, 0.98);
  mediump float s = texture2D(uMarks, vec2((floor(vMark.x + 0.5) + g.x) / ${f(MARKS.length)}, g.y)).r;
  mediump float w = 0.6 * e / ${f(GLYPH)};
  mediump float glyph = smoothstep(0.5 - w, 0.5 + w, s);
  mediump vec3 col = mix(uGroundColor, vColor, max(glyph, rim));
  mediump float a = body * vMark.z;
  if (a <= 0.004) discard;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const linear = (hex: number): THREE.Vector3 => new THREE.Vector3(...hexToLinearRgb(hex));

export function createTalkSigns(uniforms: PlanetUniforms): TalkSigns {
  const halfViewport = { value: new THREE.Vector2(1, 1) };
  const quad = new THREE.BufferGeometry();
  const corners = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  quad.setAttribute('position', new THREE.BufferAttribute(corners, 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const texture = markTexture();
  const material = new THREE.ShaderMaterial({
    name: 'talk-signs',
    uniforms: {
      uPlanetRadius: uniforms.values.uPlanetRadius,
      uHalfViewport: halfViewport,
      uMarks: { value: texture },
      uColor: { value: MARKS.map(({ color }) => linear(color)) },
      uGroundColor: { value: linear(MARK_GROUND) },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const pool = new InstancePool({
    name: 'talk-signs',
    geometry: quad,
    material,
    attributes: [
      { name: 'iAt', itemSize: 4, type: 'float32' },
      { name: 'iMark', itemSize: 4, type: 'float32' },
    ],
    capacity: MAX_SIGNS,
  });
  // Over the sign of the settlement and the clouds, under the rain.
  pool.mesh.renderOrder = 21;
  pool.mesh.visible = false;

  /** Shown or waiting for a place, by person. */
  const wanted = new Map<number, TalkSign>();
  const shown: TalkSign[] = [];
  let frame = 0;
  let prayers: readonly SignedPrayer[] = [];

  const release = (s: TalkSign): void => {
    if (wanted.get(s.id) === s) wanted.delete(s.id);
  };

  const signOf = (id: number, mark: SignMark, event: EventId): TalkSign => ({
    ...{ id, mark, event, asks: false, turned: false, age: 0, shown: false, stood: 0, frame: -1 },
    ...{ opacity: 0, strength: 0, left: false, headX: 0, headY: 0, headZ: 0 },
    ...{ x: 0, y: 0, z: 0, radiusM: 0, px: 0 },
  });

  return {
    mesh: pool.mesh,
    get count() {
      return pool.mesh.visible ? pool.count : 0;
    },
    get triangles() {
      return pool.mesh.visible ? pool.triangles : 0;
    },
    shown,
    add(id, reading, turned, event) {
      const old = wanted.get(id);
      if (old) {
        // One at a time: only a mind that changed takes the place of what they told.
        // A prayer can wait, and is there again when they have told it.
        if (!old.asks && (old.turned || (old.shown && !turned))) return;
        Object.assign(old, { mark: reading, turned, event, age: 0, asks: false });
        return;
      }
      wanted.set(id, { ...signOf(id, reading, event), turned });
    },
    setPrayers(open) {
      prayers = open;
    },
    clear() {
      wanted.clear();
      shown.length = 0;
      pool.mesh.visible = false;
    },
    begin(dt, lived) {
      frame++;
      for (const { person, event, need } of prayers) {
        if (!wanted.has(person)) {
          const sign = (need !== undefined && prayedFor(need)?.sign) || PRAYER_SIGN;
          wanted.set(person, { ...signOf(person, sign, event), asks: true });
        }
      }
      if (wanted.size === 0 && shown.length === 0) return;
      for (const s of wanted.values()) {
        // It stays for as long as they pray, and goes when that is over.
        if (s.asks) s.age = prayers.some((p) => p.event === s.event) ? 0 : Infinity;
        if (!s.shown) s.age += lived;
        if (!s.shown && s.age > LATEST_S) wanted.delete(s.id);
      }
      for (let i = shown.length - 1; i >= 0; i--) {
        const s = shown[i] as TalkSign;
        s.age += lived;
        s.stood += lived;
        const by = dt / FADE_S;
        const goal = (s.left ? s.stood < LEAST_S : s.age < SIGN_S - FADE_S) ? 1 : 0;
        s.opacity = goal ? Math.min(1, s.opacity + by) : Math.max(0, s.opacity - by);
        if (goal || s.opacity > 0) continue;
        release(s);
        shown.splice(i, 1);
      }
    },
    isWaiting: (id) => wanted.get(id)?.shown === false,
    offer(id, x, y, z, px, strength) {
      const s = wanted.get(id);
      if (!s) return;
      if (!s.shown) {
        if (shown.length >= MAX_SIGNS || strength < LEAST_STRENGTH) return;
        s.shown = true;
        shown.push(s);
      }
      s.frame = frame;
      s.headX = x;
      s.headY = y;
      s.headZ = z;
      s.px = px;
      s.strength = strength;
    },
    end(camera, focal, radius, { width, height }) {
      if (shown.length === 0) {
        pool.mesh.visible = false;
        return;
      }
      // Whoever is out of sight loses it for good, so that none comes and goes. It ends where
      // it is: at 100x people are in their hut from one frame to the next.
      for (let i = shown.length - 1; i >= 0; i--) {
        const s = shown[i] as TalkSign;
        if (s.frame !== frame && !s.left) {
          s.left = true;
          release(s);
        }
        if (s.strength > 0) continue;
        release(s);
        shown.splice(i, 1);
      }
      halfViewport.value.set(width / 2, height / 2);
      const m = camera.matrixWorld.elements;
      const { x: camX, y: camY, z: camZ } = camera.position;
      const toM = PLANET_RADIUS_M / radius;
      for (const s of shown) {
        s.x = s.headX - camX * toM;
        s.y = s.headY - camY * toM;
        s.z = s.headZ - camZ * toM;
        const depth = -((m[8] as number) * s.x + (m[9] as number) * s.y + (m[10] as number) * s.z);
        const pxM = focal / Math.max(1, depth);
        const up = (RISE * s.px + RISE_PX) / pxM;
        s.x += up * (m[4] as number);
        s.y += up * (m[5] as number);
        s.z += up * (m[6] as number);
        s.radiusM = s.px / pxM;
      }
      // The nearest on top: by hand, as a sort would allocate, and the order hardly changes.
      for (let i = 1; i < shown.length; i++) {
        const s = shown[i] as TalkSign;
        const d = s.x * s.x + s.y * s.y + s.z * s.z;
        let j = i - 1;
        for (; j >= 0; j--) {
          const o = shown[j] as TalkSign;
          if (o.x * o.x + o.y * o.y + o.z * o.z >= d) break;
          shown[j + 1] = o;
        }
        shown[j + 1] = s;
      }
      pool.begin();
      pool.reserve(shown.length);
      const at = pool.array('iAt');
      const mark = pool.array('iMark');
      for (let i = 0; i < shown.length; i++) {
        const s = shown[i] as TalkSign;
        const distance = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z);
        at[4 * i] = s.x;
        at[4 * i + 1] = s.y;
        at[4 * i + 2] = s.z;
        at[4 * i + 3] = s.px;
        mark[4 * i] = placeOf(s.mark);
        mark[4 * i + 1] = s.turned ? 1 : 0;
        mark[4 * i + 2] = s.opacity * s.strength;
        mark[4 * i + 3] = Math.max(0.5, 1 - LIFT_M / Math.max(1, distance));
      }
      pool.end();
    },
    of(id) {
      const s = wanted.get(id);
      return s?.shown ? s : null;
    },
    dispose() {
      pool.dispose();
      quad.dispose();
      material.dispose();
      texture.dispose();
    },
  };
}
