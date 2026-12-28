import data from './v8.json';

/**
 * A save as version 8 of the format wrote it (M5-37, commit 6b9f7f6), played headless on the real
 * planet under its weather: a dry spell of a day, a shower of the god that falls on the settlement
 * now, a hut that lightning has just struck, and nobody has prayed yet. Never
 * change it or `v8.json`: worlds of that version are on people's phones, and every later version must
 * still read this one. The JSON holds the fog as the cells at which it starts and stops being lifted,
 * the weather's cells as base64 (16 bit, little-endian) and the other typed arrays as lists.
 */
export function saveV8(): Record<string, unknown> {
  const { fog, terrainEdits, chronicle, whereabouts, beliefs, weather, ...rest } =
    structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  const bytes = Uint8Array.from(atob(weather.cells), (c) => c.charCodeAt(0));
  return {
    ...rest,
    fog: { n: fog.n, cells },
    terrainEdits: new Float64Array(terrainEdits),
    beliefs: new Int32Array(beliefs),
    weather: { tick: weather.tick, cells: new Int16Array(bytes.buffer) },
    chronicle: { ...chronicle, events: new Int32Array(chronicle.events) },
    whereabouts: whereabouts.map(({ thought, ...w }) => {
      if (!thought) return { ...w, thought };
      const { ground } = thought.request;
      const window = { ...ground, cells: Uint8Array.from(ground.cells.bytes) };
      return { ...w, thought: { ...thought, request: { ...thought.request, ground: window } } };
    }),
  };
}
