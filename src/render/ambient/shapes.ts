/**
 * Meshes of the ambient life (M3-16): every shape is at most {@link AMBIENT_TRIANGLES_EACH}
 * triangles, stored as rows of one data texture, so all kinds share one draw call. Model space:
 * x forward, y up, z right; 1 = the kind's `sizeM`.
 */

/** Triangles per individual, whatever its shape (unused ones are degenerate). */
export const AMBIENT_TRIANGLES_EACH = 8;
export const AMBIENT_VERTICES_EACH = 3 * AMBIENT_TRIANGLES_EACH;

export type AmbientShape = 'butterfly' | 'dragonfly' | 'fish' | 'bird' | 'leaf' | 'glow';

/** What the vertex shader does with a vertex. */
export const AMBIENT_PART = { Body: 0, Wing: 1, OuterWing: 2 } as const;

type P = readonly [x: number, y: number, z: number];
interface Face {
  readonly at: readonly [P, P, P];
  readonly part?: number;
  /** Colour factor on the individual's colour, or with `own` the colour itself (linear). */
  readonly shade?: number;
  readonly own?: readonly [number, number, number];
  readonly alpha?: number;
  /** Also on the left side (z mirrored). */
  readonly mirror?: boolean;
}

const DARK = [0.02, 0.018, 0.02] as const;
const { Wing, OuterWing } = AMBIENT_PART;

const SHAPES: Readonly<Record<AmbientShape, readonly Face[]>> = {
  butterfly: [
    {
      at: [
        [0.12, 0, 0.02],
        [0.34, 0, 0.5],
        [-0.06, 0, 0.42],
      ],
      part: Wing,
      mirror: true,
    },
    {
      at: [
        [0.04, 0, 0.02],
        [-0.08, 0, 0.4],
        [-0.38, 0, 0.24],
      ],
      part: Wing,
      shade: 0.75,
      mirror: true,
    },
    // Dark wing tips.
    {
      at: [
        [0.28, 0.005, 0.37],
        [0.34, 0.005, 0.5],
        [0.1, 0.005, 0.46],
      ],
      part: Wing,
      own: DARK,
      mirror: true,
    },
    {
      at: [
        [0.27, 0.01, 0],
        [-0.05, 0.01, 0.045],
        [-0.05, 0.01, -0.045],
      ],
      own: DARK,
    },
    {
      at: [
        [-0.32, 0.01, 0],
        [-0.05, 0.01, 0.045],
        [-0.05, 0.01, -0.045],
      ],
      own: DARK,
    },
  ],
  dragonfly: [
    {
      at: [
        [0.45, 0, 0.0],
        [0.1, 0, 0.075],
        [0.1, 0, -0.075],
      ],
    },
    {
      at: [
        [0.1, 0, 0.06],
        [0.1, 0, -0.06],
        [-0.55, 0, 0],
      ],
    },
    {
      at: [
        [0.4, 0.05, 0],
        [0.15, -0.06, 0],
        [-0.55, 0, 0],
      ],
      shade: 0.6,
    },
    {
      at: [
        [0.24, 0.02, 0.03],
        [0.42, 0.02, 0.6],
        [0.24, 0.02, 0.62],
      ],
      part: Wing,
      own: [0.75, 0.85, 0.9],
      alpha: 0.55,
      mirror: true,
    },
    {
      at: [
        [0.1, 0.02, 0.03],
        [0.12, 0.02, 0.56],
        [-0.08, 0.02, 0.52],
      ],
      part: Wing,
      own: [0.75, 0.85, 0.9],
      alpha: 0.55,
      mirror: true,
    },
  ],
  fish: [
    {
      at: [
        [0.5, 0, 0],
        [0.12, 0.13, 0],
        [0.08, -0.02, 0.13],
      ],
      mirror: true,
    },
    {
      at: [
        [-0.34, 0, 0],
        [0.12, 0.13, 0],
        [0.08, -0.02, 0.13],
      ],
      shade: 0.85,
      mirror: true,
    },
    {
      at: [
        [0.45, -0.01, 0],
        [0.05, -0.15, 0],
        [-0.34, 0, 0],
      ],
      own: [0.45, 0.5, 0.5],
    },
    {
      at: [
        [-0.28, 0, 0],
        [-0.54, 0.02, 0.12],
        [-0.54, 0.02, -0.12],
      ],
      shade: 0.8,
    },
    {
      at: [
        [-0.28, 0, 0],
        [-0.56, 0.15, 0],
        [-0.5, -0.12, 0],
      ],
      shade: 0.8,
    },
  ],
  bird: [
    {
      at: [
        [0.3, 0, 0],
        // Upright, so that a bird has a body seen from the side too; the tail is flat.
        [-0.12, 0.08, 0],
        [-0.12, -0.07, 0],
      ],
    },
    {
      at: [
        [0.05, 0, 0],
        [-0.33, 0, 0.08],
        [-0.33, 0, -0.08],
      ],
      shade: 0.85,
    },
    {
      at: [
        [0.13, 0.01, 0.02],
        [0.17, 0.01, 0.24],
        [-0.08, 0.01, 0.02],
      ],
      part: Wing,
      mirror: true,
    },
    {
      at: [
        [0.17, 0.01, 0.24],
        [-0.01, 0.01, 0.24],
        [-0.08, 0.01, 0.02],
      ],
      part: Wing,
      mirror: true,
    },
    {
      at: [
        [0.17, 0.01, 0.24],
        [0.0, 0.01, 0.5],
        [-0.01, 0.01, 0.24],
      ],
      part: OuterWing,
      shade: 0.5,
      mirror: true,
    },
  ],
  leaf: [
    {
      at: [
        [0.5, 0, 0],
        [0.02, 0.1, 0.3],
        [-0.5, 0, 0],
      ],
    },
    {
      at: [
        [0.5, 0, 0],
        [0.02, 0.1, -0.3],
        [-0.5, 0, 0],
      ],
      shade: 0.75,
    },
  ],
  // A square turned to the camera; the fragment shader draws the light.
  glow: [
    {
      at: [
        [-1, -1, 0],
        [1, -1, 0],
        [1, 1, 0],
      ],
    },
    {
      at: [
        [-1, -1, 0],
        [1, 1, 0],
        [-1, 1, 0],
      ],
    },
  ],
};

/** Texels of a shape: position and part (+ 0.5 where the individual's colour applies), colour. */
export function shapeTexels(shape: AmbientShape): Float32Array {
  const out = new Float32Array(2 * 4 * AMBIENT_VERTICES_EACH);
  const faces = SHAPES[shape];
  let n = 0;
  const add = (face: Face, side: 1 | -1): void => {
    if (n + 3 > AMBIENT_VERTICES_EACH) throw new Error(`ambient shape '${shape}' is too large`);
    const s = face.shade ?? 1;
    const c = face.own ?? [s, s, s];
    for (const [x, y, z] of face.at) {
      out.set([x, y, z * side, (face.part ?? 0) + (face.own ? 0 : 0.5)], 4 * n);
      out.set([...c, face.alpha ?? 1], 4 * (AMBIENT_VERTICES_EACH + n));
      n++;
    }
  };
  for (const face of faces) {
    add(face, 1);
    if (face.mirror) add(face, -1);
  }
  return out;
}
