import data from './v13.json';

const bytesOf = (packed: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));

/**
 * A save as version 13 of the format wrote it (M5-58, commit 9705b7f), played headless on the real
 * planet under its weather: the lone believer of a village where somebody has not come home, two and a
 * half minutes in; the hand has just carried somebody else. Never change it or `v13.json`: worlds of
 * that version are on people's phones, and every later version must still read this one. Packed as
 * `v12.json`.
 */
export function saveV13(): Record<string, unknown> {
  // The open questions for a way hold the ground around them: packed likewise.
  const { fog, terrainEdits, chronicle, beliefs, weather, whereabouts, ...rest } =
    structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  const bytes = bytesOf(weather.cells);
  return {
    ...rest,
    whereabouts: whereabouts.map((w) => {
      if (!w.thought) return w;
      const { request } = w.thought;
      const ground = { ...request.ground, cells: bytesOf(request.ground.cells) };
      return { ...w, thought: { ...w.thought, request: { ...request, ground } } };
    }),
    fog: { n: fog.n, cells },
    terrainEdits: new Float64Array(terrainEdits),
    beliefs: new Int32Array(beliefs),
    weather: { tick: weather.tick, cells: new Int16Array(bytes.buffer) },
    chronicle: { ...chronicle, events: new Int32Array(chronicle.events) },
  };
}
