import { describe, expect, it } from 'vitest';
import { cardBottomCss } from '../../src/ui/effigyPrompt';

/** Evaluates the CSS for a window height and safe-area insets. */
function bottomPx(css: string, windowH: number, safeTop: number, safeBottom: number): number {
  const js = css
    .replace('min(', 'Math.min(')
    .replaceAll('env(safe-area-inset-top, 0px)', String(safeTop))
    .replaceAll('env(safe-area-inset-bottom, 0px)', String(safeBottom))
    .replaceAll('100%', String(windowH))
    .replaceAll('px', '');
  return new Function(`return ${js}`)() as number;
}

describe('cardBottomCss', () => {
  it('keeps the wanted place where there is room', () => {
    expect(bottomPx(cardBottomCss(300, 105), 860, 0, 0)).toBe(300);
    expect(bottomPx(cardBottomCss(300, 105), 860, 40, 20)).toBe(320);
  });

  it('never pushes the card over the top of a short window', () => {
    for (const windowH of [260, 340, 390]) {
      for (const safeTop of [0, 24]) {
        const bottom = bottomPx(cardBottomCss(windowH - 60, 105), windowH, safeTop, 21);
        expect(windowH - bottom - 105).toBeGreaterThanOrEqual(safeTop);
      }
    }
  });
});
