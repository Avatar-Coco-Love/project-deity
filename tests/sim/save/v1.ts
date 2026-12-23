/**
 * A save as version 1 of the format wrote it (M4-05). Never change it: worlds of that version are
 * on people's phones, and every later version must still read this one.
 */
export function saveV1(): Record<string, unknown> {
  const cells = new Uint8Array(24576);
  cells.fill(255, 2000, 2100);
  return {
    version: 1,
    seed: 'atlantis',
    planetGenVersion: 12,
    tick: 34567,
    timeSpeed: 10,
    faithUnits: 12345,
    effigies: [
      { id: 1, position: { x: 0, y: 0, z: 1 }, level: 1, tick: 22300 },
      { id: 2, position: { x: 0.6, y: 0, z: 0.8 }, level: 1, tick: 30000 },
    ],
    fog: { n: 64, cells },
    terrainEdits: new Float64Array([0, 0.6, 0.8, 0.0128, 24, 0, 0.6, 0.8, 0.0128, -8]),
    camera: { lat: 0.5, lon: -1.25, distance: 1.3, heading: 0.25 },
  };
}
