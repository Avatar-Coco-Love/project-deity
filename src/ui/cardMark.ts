/** The marks of the signs over people who talk (M5-47), drawn on the cards as there. */

import { SIGN_MARKS, type SignMark, markPath } from '../shared/readingMarks';

export function createMark(): {
  readonly element: SVGElement;
  show(mark: SignMark | undefined): void;
} {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  element.setAttribute('viewBox', '-1.05 -1.05 2.1 2.1');
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { width: '20px', height: '20px', display: 'none' });
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd');
  element.append(path);
  let shown: SignMark | undefined;
  return {
    element,
    show(mark) {
      if (mark === shown) return;
      shown = mark;
      element.style.display = mark === undefined ? 'none' : 'block';
      if (mark === undefined) return;
      const { color, shape } = SIGN_MARKS[mark];
      path.setAttribute('fill', `#${color.toString(16).padStart(6, '0')}`);
      path.setAttribute('d', markPath(shape));
      element.dataset['mark'] = String(mark);
    },
  };
}
