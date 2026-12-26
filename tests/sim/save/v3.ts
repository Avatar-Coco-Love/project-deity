import data from './v3.json';

/**
 * A save as version 3 of the format wrote it (M5-04, commit 8479c39): a settlement of 41 people, 19
 * of them walking and 7 thinking about where to go next. Never change it or `v3.json`: worlds of
 * that version are on people's phones, and every later version must still read this one. The JSON
 * holds the fog as the cells at which it starts and stops being lifted.
 */
export function saveV3(): Record<string, unknown> {
  const { fog, terrainEdits, whereabouts, ...rest } = structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  return {
    ...rest,
    fog: { n: fog.n, cells },
    terrainEdits: new Float64Array(terrainEdits),
    whereabouts: whereabouts.map(({ thought, ...w }) => {
      if (!thought) return { ...w, thought };
      const { ground } = thought.request;
      const window = { ...ground, cells: Uint8Array.from(ground.cells.bytes) };
      return { ...w, thought: { ...thought, request: { ...thought.request, ground: window } } };
    }),
  };
}
