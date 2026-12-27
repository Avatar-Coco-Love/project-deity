import data from './v5.json';

/**
 * A save as version 5 of the format wrote it (M5-32, commit eac6e4a), played in a browser: a
 * settlement of 41 people who came a few minutes ago, in the morning, one of them thinking about
 * where to go next, and two strokes that raised land. Never change it or `v5.json`: worlds of that
 * version are on people's phones, and every later version must still read this one. The JSON holds the
 * fog as the cells at which it starts and stops being lifted, and the typed arrays as lists.
 */
export function saveV5(): Record<string, unknown> {
  const { fog, terrainEdits, chronicle, whereabouts, ...rest } = structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  return {
    ...rest,
    fog: { n: fog.n, cells },
    terrainEdits: new Float64Array(terrainEdits),
    chronicle: { ...chronicle, events: new Int32Array(chronicle.events) },
    whereabouts: whereabouts.map(({ thought, ...w }) => {
      if (!thought) return { ...w, thought };
      const { ground } = thought.request;
      const window = { ...ground, cells: Uint8Array.from(ground.cells.bytes) };
      return { ...w, thought: { ...thought, request: { ...thought.request, ground: window } } };
    }),
  };
}
