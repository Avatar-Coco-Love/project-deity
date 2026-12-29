import data from './v12.json';

const bytesOf = (packed: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));

/**
 * A save as version 12 of the format wrote it (M5-45, commit 16a0426), played headless on the real
 * planet under its weather: the lone believer of a village that has long been dry, two and a half
 * minutes in; the rain they prayed for has just stopped. Never change it or `v12.json`: worlds of that
 * version are on people's phones, and every later version must still read this one. Packed as `v10.json`.
 */
export function saveV12(): Record<string, unknown> {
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
