/**
 * Runs small GLSL functions in tests, so that shader code is checked and not a copy of it. Covers
 * what those functions use: float, bool and vec2..4 values, swizzles, arithmetic, comparisons,
 * `?:`, declarations, assignments (`=`, `+=`) and `return`, also behind an `if`. Anything else
 * throws.
 */

export type GlslValue = number | boolean | readonly number[];
type Fn = (...args: GlslValue[]) => GlslValue;
type Scope = Record<string, GlslValue | Fn>;

/** Applies `f` per component; a scalar goes with every component. */
function each(f: (...v: number[]) => number, ...args: GlslValue[]): GlslValue {
  const vector = args.find((a) => Array.isArray(a)) as readonly number[] | undefined;
  if (!vector) return f(...(args as number[]));
  return vector.map((_, i) =>
    f(...args.map((a) => (Array.isArray(a) ? (a[i] as number) : (a as number)))),
  );
}

const vec =
  (n: number): Fn =>
  (...args) => {
    const v = args.flat() as number[];
    if (v.length === 1) return Array.from({ length: n }, () => v[0] as number);
    if (v.length !== n) throw new Error(`vec${n} of ${v.length} components`);
    return v;
  };

const BUILTINS: Scope = {
  vec2: vec(2),
  vec3: vec(3),
  vec4: vec(4),
  abs: (a) => each(Math.abs, a as GlslValue),
  sign: (a) => each(Math.sign, a as GlslValue),
  sqrt: (a) => each(Math.sqrt, a as GlslValue),
  min: (...a) => each(Math.min, ...a),
  max: (...a) => each(Math.max, ...a),
  floor: (a) => each(Math.floor, a as GlslValue),
  fract: (a) => each((x) => x - Math.floor(x), a as GlslValue),
  cos: (a) => each(Math.cos, a as GlslValue),
  pow: (a, b) => each((x, y) => x ** (y as number), a as GlslValue, b as GlslValue),
  clamp: (...a) => each((x, lo, hi) => Math.min(hi as number, Math.max(lo as number, x)), ...a),
  dot: (a, b) => (a as number[]).reduce((sum, x, i) => sum + x * ((b as number[])[i] as number), 0),
  normalize: (a) => {
    const l = Math.hypot(...(a as number[]));
    return (a as number[]).map((x) => x / l);
  },
  length: (a) => Math.hypot(...(a as number[])),
  smoothstep: (...a) =>
    each(
      (e0, e1, x) => {
        const [a, b, v] = [e0, e1, x] as [number, number, number];
        const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
        return t * t * (3 - 2 * t);
      },
      ...a,
    ),
};

/** Binary operators by precedence, loosest first. */
const OPERATORS: Record<string, (a: GlslValue, b: GlslValue) => GlslValue>[] = [
  { '||': (a, b) => a || b },
  { '&&': (a, b) => a && b },
  { '==': (a, b) => a === b, '!=': (a, b) => a !== b },
  { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b },
  {
    '+': (a, b) => each((x, y) => (x as number) + (y as number), a, b),
    '-': (a, b) => each((x, y) => (x as number) - (y as number), a, b),
  },
  {
    '*': (a, b) => each((x, y) => (x as number) * (y as number), a, b),
    '/': (a, b) => each((x, y) => (x as number) / (y as number), a, b),
  },
];

/** Value of a GLSL expression, with the variables and functions of `scope`. */
export function evalGlsl(source: string, scope: Scope): GlslValue {
  const tokens = source.match(/\d+\.?\d*(?:e-?\d+)?|\w+|[<>=!]=|&&|\|\||\S/g) ?? [];
  let at = 0;
  const eat = (want: string): void => {
    if (tokens[at++] !== want) throw new Error(`expected ${want} in: ${source}`);
  };
  const ternary = (): GlslValue => {
    const test = binary(0);
    if (tokens[at] !== '?') return test;
    eat('?');
    const yes = ternary();
    eat(':');
    const no = ternary();
    return test ? yes : no;
  };
  const binary = (level: number): GlslValue => {
    const ops = OPERATORS[level];
    if (!ops) return unary();
    let left = binary(level + 1);
    for (let op = ops[tokens[at] ?? '']; op; op = ops[tokens[at] ?? '']) {
      at++;
      left = op(left, binary(level + 1));
    }
    return left;
  };
  const unary = (): GlslValue => {
    if (tokens[at] === '-') return (at++, each((x) => -(x as number), unary()));
    if (tokens[at] === '!') return (at++, !unary());
    return postfix();
  };
  const postfix = (): GlslValue => {
    const token = tokens[at++] ?? '';
    let value: GlslValue;
    if (token === '(') {
      value = ternary();
      eat(')');
    } else if (/^\d/.test(token)) value = Number(token);
    else {
      const known = scope[token] ?? BUILTINS[token];
      if (known === undefined) throw new Error(`unknown ${token} in: ${source}`);
      if (typeof known === 'function') {
        const args: GlslValue[] = [];
        do {
          at++;
          args.push(ternary());
        } while (tokens[at] === ',');
        eat(')');
        value = known(...args);
      } else value = known;
    }
    while (tokens[at] === '.') {
      const v = value as readonly number[];
      const picked = [...(tokens[at + 1] as string)].map((c) => v['xyzw'.indexOf(c)] as number);
      value = picked.length === 1 ? (picked[0] as number) : picked;
      at += 2;
    }
    return value;
  };
  const result = ternary();
  if (at !== tokens.length) throw new Error(`cannot read ${tokens[at]} in: ${source}`);
  return result;
}

/** The function `name` of a GLSL source, callable. */
export function glslFunction(source: string, name: string, globals: Scope = {}): Fn {
  const found = new RegExp(`\\w+ ${name}\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n\\}`).exec(source);
  if (!found) throw new Error(`no function ${name}`);
  const params = (found[1] as string).split(',').map((p) => p.trim().split(' ').pop() as string);
  const statements = (found[2] as string)
    .replace(/\/\/.*/g, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  return (...args) => {
    const scope: Scope = { ...globals };
    params.forEach((p, i) => (scope[p] = args[i] as GlslValue));
    for (const s of statements) {
      const early = /^if \((.*)\) return ([\s\S]*)$/.exec(s);
      const declared = /^(?:highp |mediump )?(?:float|bool|vec\d) (\w+) = ([\s\S]*)$/.exec(s);
      const set = /^(\w+) (\+?)= ([\s\S]*)$/.exec(s);
      if (early) {
        if (evalGlsl(early[1] as string, scope)) return evalGlsl(early[2] as string, scope);
      } else if (declared) scope[declared[1] as string] = evalGlsl(declared[2] as string, scope);
      else if (set) {
        const [, name, add, value] = set as unknown as [string, string, string, string];
        scope[name] = evalGlsl(add ? `${name} + (${value})` : value, scope);
      } else if (/^(?:highp |mediump )?(?:float|bool|vec\d) \w+$/.test(s)) continue;
      else if (s.startsWith('return ')) return evalGlsl(s.slice(7), scope);
      else throw new Error(`cannot run: ${s}`);
    }
    throw new Error(`${name} returned nothing`);
  };
}

/**
 * The right-hand side of the one statement in `source` that starts with `start` (such as
 * `float path =`), for {@link evalGlsl}: checks a line in the middle of a shader's `main`.
 */
export function glslValueOf(source: string, start: string): string {
  const parts = source.split(`${start} `);
  if (parts.length !== 2) throw new Error(`${parts.length - 1} statements start with ${start}`);
  return (parts[1] as string).split(';')[0]?.replace(/\/\/.*/g, '') as string;
}
