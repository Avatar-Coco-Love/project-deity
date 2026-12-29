import { beforeEach, describe, expect, it } from 'vitest';
import { createBelieverButton } from '../../src/ui/believerButton';
import { createWonCard } from '../../src/ui/wonCard';
import { type FakePage, createFakePage } from '../support/fakeDom';

let page: FakePage;
beforeEach(() => {
  page = createFakePage();
});

describe('the card of a won village (M5-45)', () => {
  it('stays until the player answers', () => {
    const answers: boolean[] = [];
    const card = createWonCard({ onClose: (look) => answers.push(look) });
    expect(page.isShown('won')).toBe(false);
    card.update({ title: 'The village is yours', text: 'All 41.' });
    expect(page.isShown('won')).toBe(true);
    expect(page.find('won-title').textContent).toBe('The village is yours');
    expect(page.find('won-text').textContent).toBe('All 41.');
    page.tap('won-look');
    page.tap('won-close');
    expect(answers).toEqual([true, false]);
    card.update(null);
    expect(page.isShown('won')).toBe(false);
  });
});

describe('the button back to the believer (M5-45)', () => {
  it('is there as long as there is one, and says whose it is', () => {
    let taps = 0;
    const button = createBelieverButton(() => taps++);
    expect(page.isShown('to-believer')).toBe(false);
    button.update('Oda');
    expect(page.isShown('to-believer')).toBe(true);
    expect(page.find('to-believer').getAttribute('aria-label')).toBe('Back to Oda');
    page.tap('to-believer');
    expect(taps).toBe(1);
    button.update(null);
    expect(page.isShown('to-believer')).toBe(false);
  });
});
