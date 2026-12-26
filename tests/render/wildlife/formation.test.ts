import { describe, expect, it } from 'vitest';
import {
  MEMBER_LUCK,
  formationRadius,
  memberLuck,
  memberPlace,
  type Place,
} from '../../../src/render/wildlife/formation';
import type { Formation } from '../../../src/render/wildlife/looks';
import { fastExpect } from '../../support/fastExpect';

const KINDS: readonly Formation[] = ['scatter', 'vee', 'circle', 'swarm', 'shoal'];

function placeOf(kind: Formation, id: number, member: number, t: number, spacing = 3): Place {
  const luck = new Float32Array(MEMBER_LUCK);
  memberLuck(id, member, luck, 0);
  const out = { a: 0, b: 0, up: 0 };
  memberPlace(kind, member, spacing, luck, 0, t, out);
  return out;
}

describe('formations', () => {
  it('depend only on the group id, the member and the time', () => {
    for (const kind of KINDS) {
      expect(placeOf(kind, 7, 5, 12.3)).toEqual(placeOf(kind, 7, 5, 12.3));
      expect(placeOf(kind, 7, 5, 12.3)).not.toEqual(placeOf(kind, 8, 5, 12.3));
    }
  });

  it('stay inside their radius and move without jumps', () => {
    for (const kind of KINDS) {
      const radius = formationRadius(kind, 60, 3);
      for (let k = 0; k < 60; k += 7) {
        let before = placeOf(kind, 3, k, 0);
        for (let t = 0.1; t < 60; t += 0.1) {
          const p = placeOf(kind, 3, k, t);
          fastExpect(Math.hypot(p.a, p.b)).toBeLessThan(radius);
          // At most ~40 m/s (birds in a swarm), animals on foot at most walking pace.
          const v = Math.hypot(p.a - before.a, p.b - before.b) / 0.1;
          fastExpect(v).toBeLessThan(kind === 'scatter' ? 1.2 : 40);
          before = p;
        }
      }
    }
  });

  it('keeps animals on foot apart and the first ones in place as a herd grows', () => {
    const places = Array.from({ length: 40 }, (_, k) => placeOf('scatter', 11, k, 5));
    let close = 0;
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < i; j++) {
        const [p, q] = [places[i] as Place, places[j] as Place];
        if (Math.hypot(p.a - q.a, p.b - q.b) < 0.8) close++;
      }
    }
    expect(close).toBeLessThan(6);
  });
});
