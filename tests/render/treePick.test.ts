import { describe, expect, it } from 'vitest';
import { TREE_TOUCH_PX, treeUnder } from '../../src/render/treePick';

const tree = { footX: 100, footY: 200, topX: 100, topY: 140, wide: 20 };

describe('the tree under a finger (M5-59)', () => {
  it('is the one whose crown or trunk is there', () => {
    expect(treeUnder(tree, 100, 170)).toBe(0);
    expect(treeUnder(tree, 115, 170)).toBe(15);
    expect(treeUnder(tree, 125, 170)).toBe(Infinity);
    expect(treeUnder(tree, 100, 225)).toBe(Infinity);
  });
  it('gives a finger room beside a thin one, and leaves out what is too small', () => {
    const thin = { ...tree, wide: 2 };
    expect(treeUnder(thin, 100 + TREE_TOUCH_PX, 170)).toBe(TREE_TOUCH_PX);
    expect(treeUnder({ ...thin, topY: 192 }, 100, 196)).toBe(Infinity);
  });
  it('knows one seen from right above by its crown', () => {
    expect(treeUnder({ ...tree, topX: 100, topY: 200 }, 110, 200)).toBe(10);
  });
});
