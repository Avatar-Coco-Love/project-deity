/**
 * Shows the card of a person, their full sheet (M5-09) or a list of people (M5-35). Thin DOM; what it
 * says comes from `personCard.ts` and `personSheet.ts`, and only what changed is written, so that
 * nothing is lost of a tap or of how far the card is scrolled.
 */

import { createMark } from './cardMark';
import { CARD_BOTTOM_PX, GOLD } from './hud';
import { icon } from './icons';
import { CLOSE_BUTTON_STYLE, LINK_BUTTON_STYLE, SHEET_STYLE } from './inspectorPanel';
import { yieldTaps } from './yieldTaps';
import type { PeopleCard, PersonCard, SheetTab, Step } from './personCard';
import type { ShownCard } from './personFlow';
import { createSheetView } from './sheetView';
import { type SwipeStart, dragOf, swipeOf } from './swipe';

export interface PersonPanel {
  show(shown: ShownCard): void;
  /** Whether the camera goes with them; null: it cannot, or this is no card of a person. */
  setFollowed(followed: boolean | null): void;
  /** The dead are nowhere to be shown. */
  setLiving(living: boolean): void;
  /** Whether they are marked; null: this is no card of a person. */
  setFavourite(favourite: boolean | null): void;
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
  /** The player wants to see them, or where they belong. */
  readonly onShow: () => void;
  readonly onFavourite: () => void;
  readonly onExpand: () => void;
  readonly onCollapse: () => void;
  readonly onTab: (tab: SheetTab) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}

const write = (element: HTMLElement, text: string): void => {
  if (element.textContent !== text) element.textContent = text;
};

export function createPersonPanel(
  options: PersonPanelOptions,
  parent: HTMLElement = document.body,
): PersonPanel {
  const root = document.createElement('section');
  root.setAttribute('aria-label', 'Person');
  root.dataset['testid'] = 'person';
  Object.assign(root.style, SHEET_STYLE, { flexDirection: 'column' });

  /** What can be taken hold of: a finger here never scrolls. */
  const head = document.createElement('div');
  head.dataset['testid'] = 'person-head';
  Object.assign(head.style, { flex: 'none', touchAction: 'none' });
  const handle = document.createElement('div');
  handle.setAttribute('aria-hidden', 'true');
  Object.assign(handle.style, {
    width: '44px',
    height: '5px',
    margin: '6px auto -2px',
    borderRadius: '3px',
    background: 'rgba(232, 234, 246, 0.4)',
  } satisfies Partial<CSSStyleDeclaration>);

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
  header.append(back, title, close);

  const actions = document.createElement('div');
  Object.assign(actions.style, { display: 'none', gap: '8px', padding: '4px 10px 8px' });
  const action = (id: string, onClick: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset['testid'] = `person-${id}`;
    Object.assign(button.style, LINK_BUTTON_STYLE, {
      flex: '1',
      textAlign: 'center',
      touchAction: 'none',
      whiteSpace: 'nowrap',
    });
    button.addEventListener('click', onClick);
    actions.append(button);
    return button;
  };
  let isFull = false;
  const expand = action('expand', () => (isFull ? options.onCollapse() : options.onExpand()));
  const look = action('show', options.onShow);
  look.textContent = 'Show';
  const camera = action('follow', options.onFollowCamera);
  const star = action('favourite', options.onFavourite);
  Object.assign(star.style, { flex: '0 0 48px', display: 'grid', placeItems: 'center' });
  star.style.padding = '0';
  star.setAttribute('aria-label', 'Favourite');
  head.append(handle, header, actions);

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
  const sheet = createSheetView(options);
  const { page, tabs } = sheet;
  root.append(head, story, list, page, tabs, more);
  parent.append(root);

  // A phone held upright has the sheet over its whole width, up to the faith and the menu; else it
  // stands at the side, and in a low window from edge to edge.
  const narrow = window.matchMedia('(max-width: 600px)');
  const low = window.matchMedia('(max-height: 500px)');
  const layOut = (): void => {
    const safe = (side: string, px: number): string =>
      `calc(env(safe-area-inset-${side}, 0px) + ${px}px)`;
    const isWide = !narrow.matches;
    const small = {
      ...{ left: SHEET_STYLE.left, width: SHEET_STYLE.width, bottom: SHEET_STYLE.bottom },
      ...{ top: 'auto', borderRadius: SHEET_STYLE.borderRadius, zIndex: SHEET_STYLE.zIndex },
      ...{ background: SHEET_STYLE.background, paddingBottom: '0' },
      // The row of buttons on top of what other cards have.
      maxHeight: `max(38vh, min(280px, 100dvh - ${CARD_BOTTOM_PX + 64}px))`,
    };
    const full = {
      left: isWide ? SHEET_STYLE.left : '0',
      width: isWide ? 'min(440px, 100vw - 20px)' : '100%',
      top: safe('top', isWide && low.matches ? 8 : 64),
      bottom: !isWide ? '0' : safe('bottom', low.matches ? 8 : CARD_BOTTOM_PX),
      maxHeight: 'none',
      borderRadius: isWide ? SHEET_STYLE.borderRadius : '16px 16px 0 0',
      background: 'rgb(13, 15, 26)',
      // Over the controls where it covers them (on its side also the faith), else under what they
      // open.
      zIndex: !isWide ? '30' : low.matches ? '33' : SHEET_STYLE.zIndex,
      paddingBottom: isWide ? '0' : 'env(safe-area-inset-bottom, 0px)',
    };
    Object.assign(root.style, isFull ? full : small);
  };
  layOut();
  narrow.addEventListener('change', layOut);
  low.addEventListener('change', layOut);

  // A swipe up opens the sheet and one down closes it. Touch events, as those of the pointer end
  // where the browser begins to scroll.
  let from: SwipeStart | null = null;
  /** What the finger is on: its events end there, also if that is no longer on the page. */
  let touched: Node | null = null;
  const dragTo = (px: number): void => {
    root.style.transform = px === 0 ? '' : `translateY(${px}px)`;
  };
  root.addEventListener(
    'touchstart',
    (e) => {
      const [touch] = e.touches;
      const isCard = visible && list.style.display === 'none';
      dragTo(0);
      from = null;
      if (!touch || e.touches.length > 1 || !isCard) return;
      const target = e.target as Node;
      touched = target;
      const open = isFull ? page : story;
      from = {
        ...{ x: touch.clientX, y: touch.clientY, isFull },
        onHead: head.contains(target),
        isAtTop: open.contains(target) && open.scrollTop <= 0,
        isAtEnd:
          open.contains(target) && open.scrollTop + open.clientHeight >= open.scrollHeight - 2,
      };
    },
    { passive: true },
  );
  root.addEventListener(
    'touchmove',
    (e) => {
      const [touch] = e.touches;
      if (from && touch) dragTo(dragOf(from, { x: touch.clientX, y: touch.clientY }));
    },
    { passive: true },
  );
  root.addEventListener('touchend', (e) => {
    const [touch] = e.changedTouches;
    const swipe = from && touch && swipeOf(from, { x: touch.clientX, y: touch.clientY });
    from = null;
    dragTo(0);
    if (swipe === 'expand') options.onExpand();
    else if (swipe === 'collapse') options.onCollapse();
    else if (swipe === 'close') options.onClose();
  });
  root.addEventListener('touchcancel', () => {
    from = null;
    dragTo(0);
  });
  const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  const people: { id: number; name: HTMLElement; text: HTMLElement; star: HTMLElement }[] = [];
  const nobody = document.createElement('div');
  nobody.style.padding = '4px 0 8px';
  const showPeople = ({ rows, empty }: PeopleCard): void => {
    if (rows.length === 0) {
      people.length = 0;
      write(nobody, empty ?? '');
      list.replaceChildren(nobody);
      return;
    }
    if (people.length === 0) list.replaceChildren();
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
          const mark = document.createElement('span');
          mark.innerHTML = icon('starred', 16);
          mark.setAttribute('role', 'img');
          mark.setAttribute('aria-label', 'Favourite');
          Object.assign(mark.style, { flex: 'none', color: GOLD, marginRight: '-4px' });
          text.style.flex = '1';
          button.append(mark, name, text);
          button.addEventListener('click', () =>
            options.onFollow({ at: 'person', id, event: null, via: null }),
          );
          people.push({ id, name, text, star: mark });
          return button;
        }),
      );
    }
    for (const [i, row] of rows.entries()) {
      const shown = people[i];
      if (!shown) continue;
      write(shown.name, row.name);
      write(shown.text, row.text);
      shown.star.style.display = row.isFavourite ? 'block' : 'none';
    }
  };

  let visible = false;
  let shownFollowed: boolean | null | undefined;
  let shownFavourite: boolean | null | undefined;
  let shownLiving = true;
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
      const isBottom = to === null && !(isList && card.hasPlace);
      back.style.display = isBottom ? 'none' : 'block';
      const isSheet = card.kind === 'sheet';
      if (isList) showPeople(card);
      else if (card.kind === 'sheet') sheet.show(card, turned || !visible);
      else showPerson(card);
      const open = isList ? list : isSheet ? page : story;
      if (open.lastChild !== end) open.append(end);
      if (from && !root.contains(touched)) {
        from = null;
        dragTo(0);
      }
      if (!turned && visible) return;
      const grows = isSheet && !isFull;
      visible = true;
      isFull = isSheet;
      layOut();
      root.style.display = 'flex';
      actions.style.display = isList ? 'none' : 'flex';
      handle.style.display = isList ? 'none' : 'block';
      write(expand, isSheet ? 'Less' : 'More');
      expand.setAttribute('aria-expanded', String(isSheet));
      story.style.display = card.kind === 'person' ? 'block' : 'none';
      list.style.display = isList ? 'block' : 'none';
      page.style.display = isSheet ? 'block' : 'none';
      tabs.style.display = isSheet ? 'flex' : 'none';
      more.style.bottom = isSheet ? '53px' : '0';
      story.scrollTop = 0;
      list.scrollTop = listScroll;
      if (grows && !isCalm) {
        const start = { transform: 'translateY(30%)', opacity: '0.4' };
        root.animate([start, { transform: 'none', opacity: '1' }], {
          duration: 180,
          easing: 'ease-out',
        });
      }
    },
    setFollowed(followed) {
      if (followed === shownFollowed) return;
      shownFollowed = followed;
      // Nobody knows where the dead are.
      camera.style.display = followed === null ? 'none' : 'block';
      camera.textContent = followed ? 'Following' : 'Follow';
      camera.setAttribute('aria-pressed', String(followed === true));
      camera.style.background = followed ? '#f0b54a' : LINK_BUTTON_STYLE.background;
      camera.style.color = followed ? '#1b1405' : 'inherit';
    },
    setLiving(living) {
      if (living === shownLiving) return;
      shownLiving = living;
      look.style.display = living ? 'block' : 'none';
    },
    setFavourite(favourite) {
      if (favourite === shownFavourite) return;
      shownFavourite = favourite;
      star.innerHTML = icon(favourite ? 'starred' : 'star', 24);
      star.style.color = favourite ? GOLD : 'inherit';
      star.setAttribute('aria-pressed', String(favourite === true));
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
      narrow.removeEventListener('change', layOut);
      low.removeEventListener('change', layOut);
      root.remove();
    },
  };
}
