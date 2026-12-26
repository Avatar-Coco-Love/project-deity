import { describe, expect, it } from 'vitest';

// The docs are the memory of the project, and every session reads the core in full. These checks
// keep that core small, the system pages findable and the links between the docs whole.

const REQUIRED_READING = [
  'CLAUDE.md',
  'docs/PILLARS.md',
  'docs/ARCHITECTURE.md',
  'docs/ROADMAP.md',
];
const MAX_REQUIRED_BYTES = 60_000;
const INDEX = 'docs/ARCHITECTURE.md';

const fromRoot = (path: string): string => path.replace(/^\.\.\//, '');

const docs = new Map(
  Object.entries(
    import.meta.glob<string>(['../*.md', '../docs/**/*.md'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  ).map(([path, text]) => [fromRoot(path), text]),
);

// Never loaded, only listed: what a relative link may point at.
const files = Object.keys(import.meta.glob(['../*', '../docs/**/*'])).map(fromRoot);

const textOf = (path: string): string => {
  const text = docs.get(path);
  if (text === undefined) throw new Error(`${path} is missing`);
  return text;
};

const exists = (path: string): boolean =>
  files.some((file) => file === path || file.startsWith(`${path.replace(/\/$/, '')}/`));

/** Targets of the relative links in a doc, as paths from the repo root. */
function relativeLinks(path: string, text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return [...prose.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1] ?? '')
    .filter((target) => !/^([a-z]+:|#)/i.test(target))
    .map((target) => new URL(target, `file:///${path}`).pathname.slice(1));
}

/** Paths under docs/ that a doc names without linking them, e.g. in backticks. */
const namedDocs = (text: string): string[] =>
  [...text.matchAll(/(?<![\w/.-])docs\/[\w/.-]*\.md\b/g)].map((match) => match[0]);

describe('docs', () => {
  it('keeps the required reading small', () => {
    const sizes = REQUIRED_READING.map((path) => ({
      path,
      bytes: new TextEncoder().encode(textOf(path)).length,
    }));
    const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0);
    expect(
      total,
      `The docs every session must read are ${total} bytes, the limit is ${MAX_REQUIRED_BYTES} ` +
        `(${sizes.map(({ path, bytes }) => `${path} ${bytes}`).join(', ')}). ` +
        'Do not raise the limit: move system detail to its page in docs/systems/, finished tasks ' +
        'to docs/archive/roadmap-done.md, decisions to docs/archive/decisions.md, far-off tasks ' +
        'to docs/roadmap/later.md.',
    ).toBeLessThanOrEqual(MAX_REQUIRED_BYTES);
  });

  it('lists every system page and its sections in the index', () => {
    const index = textOf(INDEX);
    const linked = new Set(relativeLinks(INDEX, index));
    const missing: string[] = [];
    for (const [path, text] of docs) {
      if (!path.startsWith('docs/systems/')) continue;
      if (!linked.has(path)) missing.push(path);
      for (const [, title = ''] of text.replace(/```[\s\S]*?```/g, '').matchAll(/^## (.+)$/gm)) {
        if (!index.includes(title)) missing.push(`${path}, section "${title}"`);
      }
    }
    expect(
      missing,
      `Add these to the "System index" table in ${INDEX} (one row per page, with the exact ` +
        'section titles), so that they can be found.',
    ).toEqual([]);
  });

  it('has no broken links or paths between the docs', () => {
    const broken = [...docs].flatMap(([path, text]) =>
      [...relativeLinks(path, text), ...namedDocs(text)]
        .filter((target) => !exists(target))
        .map((target) => `${path} -> ${target}`),
    );
    expect(
      broken,
      'These links or docs paths point at nothing: correct them, or point them at where the ' +
        'text moved (docs/systems/ for systems, docs/archive/ for decisions and finished tasks).',
    ).toEqual([]);
  });
});
