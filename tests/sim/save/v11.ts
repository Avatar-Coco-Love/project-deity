import data from './v11.json';

/**
 * A save as version 11 of the format wrote it (M5-40, commit e16c1a1), played headless on the real
 * planet under its weather: the lone believer of a village that does not believe, two and a half
 * minutes in; the rain they prayed for has just stopped. Never change it or `v11.json`: worlds of that
 * version are on people's phones, and every later version must still read this one. Packed as `v10.json`.
 */
export function saveV11(): Record<string, unknown> {
  const { fog, terrainEdits, chronicle, beliefs, weather, ...rest } = structuredClone(data);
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
  };
}
