import data from './v4.json';

/**
 * A save as version 4 of the format wrote it (M5-05, commit 883cff6), played in a browser: a
 * settlement of 41 people at night, four dabs on the land, and histories that hold their facts
 * themselves. Never change it or `v4.json`: worlds of that version are on people's phones, and every
 * later version must still read this one. The JSON holds the fog as the cells at which it starts and
 * stops being lifted.
 */
export function saveV4(): Record<string, unknown> {
  const { fog, terrainEdits, ...rest } = structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  return { ...rest, fog: { n: fog.n, cells }, terrainEdits: new Float64Array(terrainEdits) };
}
