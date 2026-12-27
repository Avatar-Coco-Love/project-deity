/**
 * Shows the card of a person or the list of a settlement's people (M5-35). Thin DOM; what it says
 * comes from `personCard.ts`, and only what changed is written, so that nothing is lost of a tap or
 * of how far the card is scrolled.
 */

import { CLOSE_BUTTON_STYLE, LINK_BUTTON_STYLE, SHEET_STYLE } from './inspectorPanel';
import { yieldTaps } from './yieldTaps';
import { READING_MARKS, markPath } from '../shared/readingMarks';
import type { CardLine, PeopleCard, PersonCard, Step } from './personCard';
import type { ShownCard } from './personFlow';

export interface PersonPanel {
  show(shown: ShownCard): void;
  /** Whether the camera goes with them; null: it cannot, or this is no card of a person. */
  setFollowed(followed: boolean | null): void;
  /** The next tap goes through the card (see `yieldTaps`). */
  yieldTaps(): void;
  hide(): void;
  readonly visible: boolean;
  dispose(): void;
}

export interface PersonPanelOptions {
  /** The player taps the name of somebody. */
  readonly onFollow: (step: Step) => void;
  /** The player wants the camera to go with the person of the card, or no longer. */
  readonly onFollowCamera: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}

const write = (element: HTMLElement, text: string): void => {
  if (element.textContent !== text) element.textContent = text;
};

/** The marks of the signs over people who talk (M5-47), drawn as there. */
function createMark(): { readonly element: SVGElement; show(mark: CardLine['mark']): void } {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  element.setAttribute('viewBox', '-1.05 -1.05 2.1 2.1');
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { width: '20px', height: '20px', display: 'none' });
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd');
  element.append(path);
  let shown: CardLine['mark'];
  return {
    element,
    show(mark) {
      if (mark === shown) return;
      shown = mark;
      element.style.display = mark === undefined ? 'none' : 'block';
      if (mark === undefined) return;
      const { color, shape } = READING_MARKS[mark];
      path.setAttribute('fill', `#${color.toString(16).padStart(6, '0')}`);
      path.setAttribute('d', markPath(shape));
      element.dataset['mark'] = String(mark);
    },
  };
}

export function createPersonPanel(
  options: PersonPanelOptions,
  parent: HTMLElement = document.body,
): PersonPanel {
  const root = document.createElement('section');
  root.setAttribute('aria-label', 'Person');
  root.dataset['testid'] = 'person';
  Object.assign(root.style, SHEET_STYLE, { flexDirection: 'column' });

  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flex: 'none',
    padding: '6px 10px 2px',
  } satisfies Partial<CSSStyleDeclaration>);
  const back = document.createElement('button');
  back.type = 'button';
  back.dataset['testid'] = 'person-back';
  Object.assign(back.style, LINK_BUTTON_STYLE, {
    flex: 'none',
    maxWidth: '40%',
    padding: '0 12px 0 8px',
    marginLeft: '-4px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  });
  back.addEventListener('click', options.onBack);
  const title = document.createElement('div');
  title.dataset['testid'] = 'person-title';
  Object.assign(title.style, { flex: '1', fontWeight: '600', fontSize: '16px' });
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '\u00d7';
  close.setAttribute('aria-label', 'Close');
  close.dataset['testid'] = 'person-close';
  Object.assign(close.style, CLOSE_BUTTON_STYLE, { margin: '0 -6px 0 0' });
  close.addEventListener('click', options.onClose);
  const camera = document.createElement('button');
  camera.type = 'button';
  camera.dataset['testid'] = 'person-follow';
  Object.assign(camera.style, LINK_BUTTON_STYLE, { flex: 'none', display: 'none' });
  camera.addEventListener('click', options.onFollowCamera);
  header.append(back, title, camera, close);

  const body = (): HTMLElement => {
    const element = document.createElement('div');
    Object.assign(element.style, {
      overflowY: 'auto',
      overscrollBehavior: 'contain',
      touchAction: 'pan-y',
      padding: '2px 10px 10px',
    } satisfies Partial<CSSStyleDeclaration>);
    return element;
  };
  const story = body();
  const list = body();
  /** The last thing in the open body: while it is out of sight, there is more to scroll to. */
  const end = document.createElement('div');
  end.style.height = '1px';
  const more = document.createElement('div');
  more.dataset['testid'] = 'person-more';
  more.setAttribute('aria-hidden', 'true');
  more.textContent = '\u25be';
  Object.assign(more.style, {
    position: 'absolute',
    inset: 'auto 0 0',
    height: '32px',
    display: 'none',
    alignItems: 'flex-end',
    justifyContent: 'center',
    borderRadius: '0 0 12px 12px',
    background: 'linear-gradient(transparent, rgb(11, 13, 23) 75%)',
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>);
  // Watched, not measured: asking for sizes at every write would cost a layout.
  const watch = new IntersectionObserver((entries) => {
    more.style.display = entries.at(-1)?.isIntersecting ? 'none' : 'flex';
  });
  watch.observe(end);
  root.append(header, story, list, more);
  parent.append(root);

  /** The lines of a person, made as they are needed. */
  const lines: {
    row: HTMLElement;
    label: HTMLElement;
    mark: ReturnType<typeof createMark>;
    text: HTMLElement;
    link: HTMLElement;
  }[] = [];
  /** Where the link of each line leads now. */
  let goals: (Step | undefined)[] = [];
  const lineAt = (i: number) => {
    const known = lines[i];
    if (known) return known;
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '8px', marginBottom: '6px' });
    const label = document.createElement('div');
    Object.assign(label.style, { opacity: '0.7' });
    const mark = createMark();
    const head = document.createElement('div');
    head.style.flex = '0 0 62px';
    head.append(label, mark.element);
    const text = document.createElement('div');
    Object.assign(text.style, { flex: '1', whiteSpace: 'pre-line' });
    const link = document.createElement('button');
    link.type = 'button';
    link.dataset['testid'] = 'person-link';
    Object.assign(link.style, LINK_BUTTON_STYLE, { flex: '1' });
    link.addEventListener('click', () => {
      const goal = goals[i];
      if (goal) options.onFollow(goal);
    });
    row.append(head, text, link);
    story.append(row);
    const line = { row, label, mark, text, link };
    lines.push(line);
    return line;
  };
  const showPerson = (card: PersonCard): void => {
    goals = card.lines.map((line) => line.go);
    for (const [i, { label, mark, text, go }] of card.lines.entries()) {
      const line = lineAt(i);
      line.row.style.display = 'flex';
      line.row.style.alignItems = go ? 'center' : mark === undefined ? 'baseline' : 'flex-start';
      write(line.label, label);
      line.mark.show(mark);
      write(go ? line.link : line.text, go ? `${text} \u203a` : text);
      line.text.style.display = go ? 'none' : 'block';
      line.link.style.display = go ? 'block' : 'none';
    }
    for (const { row } of lines.slice(card.lines.length)) row.style.display = 'none';
  };

  const people: { id: number; name: HTMLElement; text: HTMLElement }[] = [];
  const showPeople = ({ rows }: PeopleCard): void => {
    if (rows.length !== people.length || rows.some((r, i) => r.id !== people[i]?.id)) {
      people.length = 0;
      list.replaceChildren(
        ...rows.map(({ id }) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset['testid'] = 'person-row';
          button.dataset['person'] = String(id);
          Object.assign(button.style, LINK_BUTTON_STYLE, {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            width: '100%',
            marginBottom: '4px',
          });
          const name = document.createElement('span');
          name.style.whiteSpace = 'nowrap';
          const text = document.createElement('span');
          Object.assign(text.style, { fontWeight: '400', opacity: '0.75', textAlign: 'right' });
          button.append(name, text);
          button.addEventListener('click', () =>
            options.onFollow({ at: 'person', id, event: null, via: null }),
          );
          people.push({ id, name, text });
          return button;
        }),
      );
    }
    for (const [i, row] of rows.entries()) {
      const shown = people[i];
      if (!shown) continue;
      write(shown.name, row.name);
      write(shown.text, row.text);
    }
  };

  let visible = false;
  let shownFollowed: boolean | null = null;
  let listScroll = 0;
  list.addEventListener('scroll', () => {
    if (list.style.display !== 'none') listScroll = list.scrollTop;
  });
  return {
    show({ card, back: to, turned }) {
      const isList = card.kind === 'people';
      write(title, card.title);
      write(back, to === null ? '\u2039 Back' : `\u2039 ${to}`);
      back.setAttribute('aria-label', to === null ? 'Back' : `Back to ${to}`);
      back.style.display = to === null && !isList ? 'none' : 'block';
      if (isList) showPeople(card);
      else showPerson(card);
      const open = isList ? list : story;
      if (open.lastChild !== end) open.append(end);
      if (!turned && visible) return;
      visible = true;
      root.style.display = 'flex';
      story.style.display = isList ? 'none' : 'block';
      list.style.display = isList ? 'block' : 'none';
      story.scrollTop = 0;
      list.scrollTop = listScroll;
    },
    setFollowed(followed) {
      if (followed === shownFollowed) return;
      shownFollowed = followed;
      camera.style.display = followed === null ? 'none' : 'block';
      camera.textContent = followed ? 'Following' : 'Follow';
      camera.setAttribute('aria-pressed', String(followed === true));
      camera.style.background = followed ? '#f0b54a' : LINK_BUTTON_STYLE.background;
      camera.style.color = followed ? '#1b1405' : 'inherit';
    },
    yieldTaps: () => yieldTaps(root),
    hide() {
      if (!visible) return;
      visible = false;
      listScroll = 0;
      root.style.display = 'none';
    },
    get visible() {
      return visible;
    },
    dispose() {
      watch.disconnect();
      root.remove();
    },
  };
}
