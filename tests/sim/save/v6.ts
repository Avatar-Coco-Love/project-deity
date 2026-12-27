import data from './v6.json';

/**
 * A save as version 6 of the format wrote it (M5-47, commit 2b40dd9), played headless on the real
 * planet: a settlement of 41 people in the middle of a day, one of them thinking about where to go
 * next, land raised on one side of them and lowered on the other, and what they saw of it and told
 * each other. Never change it or `v6.json`: worlds of that version are on people's phones, and every
 * later version must still read this one. The JSON holds the fog as the cells at which it starts and
 * stops being lifted, and the typed arrays as lists.
 */
export function saveV6(): Record<string, unknown> {
  const { fog, terrainEdits, chronicle, whereabouts, beliefs, ...rest } = structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  return {
    ...rest,
    fog: { n: fog.n, cells },
    terrainEdits: new Float64Array(terrainEdits),
    beliefs: new Int32Array(beliefs),
    chronicle: { ...chronicle, events: new Int32Array(chronicle.events) },
    whereabouts: whereabouts.map(({ thought, ...w }) => {
      if (!thought) return { ...w, thought };
      const { ground } = thought.request;
      const window = { ...ground, cells: Uint8Array.from(ground.cells.bytes) };
      return { ...w, thought: { ...thought, request: { ...thought.request, ground: window } } };
    }),
  };
}
