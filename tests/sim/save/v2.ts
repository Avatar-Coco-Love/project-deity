import data from './v2.json';

/**
 * A save as version 2 of the format wrote it (M5-03, commit 157f568): a settlement of 41 people three
 * minutes after it came, so nobody has a place of their own yet. Never change it or
 * `v2.json`: worlds of that version are on people's phones, and every later version must still read
 * this one. The JSON holds the fog as the cells at which it starts and stops being lifted.
 */
export function saveV2(): Record<string, unknown> {
  const { fog, terrainEdits, ...rest } = structuredClone(data);
  const cells = new Uint8Array(24576);
  for (let i = 0; i < fog.runs.length; i += 2) cells.fill(255, fog.runs[i], fog.runs[i + 1]);
  return { ...rest, fog: { n: fog.n, cells }, terrainEdits: new Float64Array(terrainEdits) };
}
