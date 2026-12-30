/**
 * Coarse shapes of the models for the shadow map (M3-32): hulls over a few of their own vertices, so the
 * vertex shader of the visible thing moves them as it moves that. See docs/systems/water-and-light.md,
 * "Close-up shadows and ambient occlusion".
 */

type Point = ArrayLike<number>;

const sub = (a: Point, b: Point): number[] =>
  [0, 1, 2].map((k) => (a[k] as number) - (b[k] as number));
const cross = (a: Point, b: Point): number[] =>
  [0, 1, 2].map((k) => {
    const [i, j] = [(k + 1) % 3, (k + 2) % 3];
    return (a[i] as number) * (b[j] as number) - (a[j] as number) * (b[i] as number);
  });
const dot = (a: Point, b: Point): number =>
  (a[0] as number) * (b[0] as number) +
  (a[1] as number) * (b[1] as number) +
  (a[2] as number) * (b[2] as number);

/**
 * Triangles (indices of `points`) of a hull over at most `corners` of the points: the outermost, one by
 * one, each time the one that sticks out farthest. Three corners are one triangle, as wide as it can be;
 * nothing comes of points in a line.
 */
export function coarseHull(points: readonly Point[], corners: number): number[] {
  const farthest = (far: (p: Point) => number): number => {
    let best = 0;
    let most = -Infinity;
    for (const i of each) {
      const d = far(points[i] as Point);
      if (d > most + 1e-9) [best, most] = [i, d];
    }
    return best;
  };
  const at = (i: number): Point => points[i] as Point;
  const known = new Set<string>();
  const each = points.flatMap((p, i) => {
    const key = `${p[0]} ${p[1]} ${p[2]}`;
    return known.has(key) ? [] : (known.add(key), [i]);
  });
  if (each.length < 3) return [];
  const middle = [0, 1, 2].map(
    (k) => points.reduce((s, p) => s + (p[k] as number), 0) / points.length,
  );
  const spread = (d: Point): number => dot(d, d);
  const a = farthest((p) => spread(sub(p, middle)));
  const b = farthest((p) => spread(sub(p, at(a))));
  const c = farthest((p) => spread(cross(sub(p, at(a)), sub(at(b), at(a)))));
  const normal = cross(sub(at(b), at(a)), sub(at(c), at(a)));
  const area = Math.sqrt(spread(normal));
  if (area < 1e-9) return [];
  const d = farthest((p) => Math.abs(dot(normal, sub(p, at(a)))));
  const height = dot(normal, sub(at(d), at(a))) / area;
  if (corners < 4 || Math.abs(height) < 1e-6) return [a, b, c];
  const first = height > 0 ? [a, c, b, d] : [a, b, c, d];
  const [p, q, r, s] = first as [number, number, number, number];
  const face = (i: number, j: number, k: number) => {
    const n = cross(sub(at(j), at(i)), sub(at(k), at(i)));
    const l = Math.sqrt(spread(n)) || 1;
    return { i, j, k, n: n.map((c) => c / l), off: dot(n, at(i)) / l };
  };
  type Face = ReturnType<typeof face>;
  let faces = [face(p, q, r), face(p, s, q), face(q, s, r), face(r, s, p)];
  /** How far a point is out of a face. */
  const out = ({ n, off }: Face, x: Point): number => dot(n, x) - off;
  for (let n = 4; n < corners; n++) {
    const most = (x: Point): number => faces.reduce((m, f) => Math.max(m, out(f, x)), -Infinity);
    const next = farthest(most);
    if (most(at(next)) < 1e-4) break;
    const seen = faces.filter((f) => out(f, at(next)) > 1e-6);
    const edges = seen.flatMap(({ i, j, k }) => [`${i},${j}`, `${j},${k}`, `${k},${i}`]);
    const rim = edges.filter((e) => !edges.includes(e.split(',').reverse().join()));
    faces = faces.filter((f) => !seen.includes(f));
    for (const e of rim) {
      const [i, j] = e.split(',').map(Number) as [number, number];
      faces.push(face(i, j, next));
    }
  }
  return faces.flatMap(({ i, j, k }) => [i, j, k]);
}

/** Which hull a vertex belongs to and how many corners that may have; null = it throws no shadow. */
export type HullOf = (
  place: Point,
  rest: Point,
) => { readonly hull: string; readonly corners: number } | null;

/** Vertices (three per triangle) of the hulls of a model with `count` vertices. */
export function coarseShape(
  count: number,
  place: (v: number) => Point,
  hullOf: (v: number) => ReturnType<HullOf>,
): number[] {
  const hulls = new Map<string, { corners: number; vertices: number[] }>();
  for (let v = 0; v < count; v++) {
    const at = hullOf(v);
    if (!at) continue;
    let h = hulls.get(at.hull);
    if (!h) hulls.set(at.hull, (h = { corners: at.corners, vertices: [] }));
    h.vertices.push(v);
  }
  return [...hulls.values()].flatMap(({ corners, vertices }) =>
    coarseHull(vertices.map(place), corners).map((i) => vertices[i] as number),
  );
}

/** Models as rows of two lines of texels: place and part, and the rest of what a vertex has. */
export interface ShapeTable {
  readonly vertexCount: number;
  readonly rows: number;
  readonly texels: Float32Array;
}

/** The {@link coarseShape} of every row of a table. */
export function coarseTable(table: ShapeTable, hullOf: HullOf): ShapeTable {
  const { vertexCount: wide, rows, texels } = table;
  const texel = (line: number, v: number): Float32Array =>
    texels.subarray(4 * (line * wide + v), 4 * (line * wide + v) + 4);
  const shapes = Array.from({ length: rows }, (_, row) => {
    const place = (v: number): Point => texel(2 * row, v);
    // Rows shorter than the longest end in triangles of nothing.
    const isFilled = (v: number): boolean => {
      const t = v - (v % 3);
      return dot(place(t), place(t)) + dot(place(t + 1), place(t + 1)) > 0;
    };
    return coarseShape(wide, place, (v) =>
      isFilled(v) ? hullOf(place(v), texel(2 * row + 1, v)) : null,
    );
  });
  const vertexCount = Math.max(3, ...shapes.map((s) => s.length));
  const out = new Float32Array(8 * rows * vertexCount);
  shapes.forEach((shape, row) =>
    shape.forEach((v, i) => {
      out.set(texel(2 * row, v), 4 * (2 * row * vertexCount + i));
      out.set(texel(2 * row + 1, v), 4 * ((2 * row + 1) * vertexCount + i));
    }),
  );
  return { vertexCount, rows, texels: out };
}
