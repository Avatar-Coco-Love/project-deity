/**
 * The menu (M4-08, M5-55): one 44 px button at the top right opens a page over the whole screen with
 * what is needed now and then, in groups: favourites, map overlays, camera, graphics, a new world,
 * developer mode. The controls put themselves into {@link Menu.groups}. The world stands still behind it (`main.ts`). Thin DOM.
 */

import { BUTTON_STYLE, FROM_EDGE, GLASS_STYLE, HUD_FONT, createShield } from './hud';
import { icon } from './icons';

const GROUPS = {
  people: 'People',
  map: 'Map',
  camera: 'Camera',
  display: 'Display',
  world: 'World',
  developer: 'For developers',
} as const;

export interface Menu {
  readonly groups: Readonly<Record<keyof typeof GROUPS, HTMLElement>>;
  /** The page is open and covers the world. */
  readonly isOpen: boolean;
  close(): void;
  /** Puts the focus on its button: whoever left something the page led to goes on from there. */
  focus(): void;
  /** Closes after a choice by touch or mouse; stays open for the keyboard, whose arrows browse. */
  closeAfterPick(): void;
  dispose(): void;
}

export interface MenuOptions {
  /** The page opens: what is going on in the world is over. */
  readonly onOpen?: () => void;
}

/** The page's button is where the menu button was, so that both are found without looking. */
const CORNER_BUTTON_STYLE = {
  ...BUTTON_STYLE,
  display: 'grid',
  placeItems: 'center',
  width: '44px',
  height: '44px',
  borderRadius: '50%',
} as const satisfies Partial<CSSStyleDeclaration>;
const PAGE_COLOR = '#0f1220';
/** Lower than this (px), the page has no room for a second way back at the bottom. */
const LOW_SCREEN = '(max-height: 500px)';

export function createMenu(options: MenuOptions = {}, parent: HTMLElement = document.body): Menu {
  const button = document.createElement('button');
  button.type = 'button';
  button.innerHTML = icon('menu', 22);
  button.setAttribute('aria-label', 'Menu');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.dataset['testid'] = 'menu';
  Object.assign(button.style, CORNER_BUTTON_STYLE, GLASS_STYLE, {
    position: 'fixed',
    right: FROM_EDGE.right,
    top: FROM_EDGE.top,
    zIndex: '20',
  } satisfies Partial<CSSStyleDeclaration>);

  const page = document.createElement('div');
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-label', 'Menu');
  page.dataset['testid'] = 'menu-page';
  Object.assign(page.style, {
    position: 'fixed',
    inset: '0',
    display: 'none',
    flexDirection: 'column',
    background: PAGE_COLOR,
    color: '#e8eaf6',
    font: `400 15px/1.35 ${HUD_FONT}`,
    // Over the perf panel and the save notice, under the question for a new world.
    zIndex: '35',
    touchAction: 'none',
  } satisfies Partial<CSSStyleDeclaration>);

  const head = document.createElement('div');
  Object.assign(head.style, {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: `${FROM_EDGE.top} ${FROM_EDGE.right} 10px calc(env(safe-area-inset-left, 0px) + 20px)`,
    borderBottom: '1px solid rgba(232, 234, 246, 0.1)',
  } satisfies Partial<CSSStyleDeclaration>);
  const words = document.createElement('div');
  words.style.flex = '1';
  const title = document.createElement('div');
  title.textContent = 'Menu';
  Object.assign(title.style, { font: `600 20px/1.2 ${HUD_FONT}` });
  const waits = document.createElement('div');
  waits.textContent = 'Your world waits until you are back.';
  Object.assign(waits.style, { fontSize: '13px', opacity: '0.7' });
  words.append(title, waits);
  const cross = document.createElement('button');
  cross.type = 'button';
  cross.innerHTML = icon('close', 22);
  cross.setAttribute('aria-label', 'Back to the world');
  cross.dataset['testid'] = 'menu-close';
  Object.assign(cross.style, CORNER_BUTTON_STYLE, {
    flex: 'none',
    background: 'rgba(232, 234, 246, 0.12)',
  });
  head.append(words, cross);

  const items = document.createElement('div');
  items.dataset['testid'] = 'menu-items';
  Object.assign(items.style, {
    flex: '1',
    minHeight: '0',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    touchAction: 'pan-y',
    padding:
      '16px calc(env(safe-area-inset-right, 0px) + 20px) 24px calc(env(safe-area-inset-left, 0px) + 20px)',
  } satisfies Partial<CSSStyleDeclaration>);
  /** One column upright, two where there is room. */
  const columns = document.createElement('div');
  Object.assign(columns.style, {
    maxWidth: '920px',
    margin: '0 auto',
    columnWidth: '340px',
    columnGap: '32px',
  } satisfies Partial<CSSStyleDeclaration>);
  const createGroup = (name: string): HTMLElement => {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', name);
    Object.assign(group.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '14px',
      breakInside: 'avoid',
      paddingBottom: '26px',
    } satisfies Partial<CSSStyleDeclaration>);
    const heading = document.createElement('div');
    heading.textContent = name;
    Object.assign(heading.style, {
      font: `600 13px/1 ${HUD_FONT}`,
      letterSpacing: '0.08em',
      textTransform: 'uppercase',
      opacity: '0.6',
    } satisfies Partial<CSSStyleDeclaration>);
    group.append(heading);
    columns.append(group);
    return group;
  };
  const groups = {
    people: createGroup(GROUPS.people),
    map: createGroup(GROUPS.map),
    camera: createGroup(GROUPS.camera),
    display: createGroup(GROUPS.display),
    world: createGroup(GROUPS.world),
    developer: createGroup(GROUPS.developer),
  };
  items.append(columns);

  // Under the thumb.
  const foot = document.createElement('div');
  Object.assign(foot.style, {
    flex: 'none',
    padding: `10px ${FROM_EDGE.right} ${FROM_EDGE.bottom} ${FROM_EDGE.left}`,
    borderTop: '1px solid rgba(232, 234, 246, 0.1)',
  } satisfies Partial<CSSStyleDeclaration>);
  const back = document.createElement('button');
  back.type = 'button';
  back.textContent = 'Back to the world';
  back.dataset['testid'] = 'menu-back';
  Object.assign(back.style, MENU_BUTTON_STYLE, {
    display: 'block',
    width: '100%',
    maxWidth: '420px',
    margin: '0 auto',
    minHeight: '52px',
    borderRadius: '26px',
    font: `600 16px/1 ${HUD_FONT}`,
    textAlign: 'center',
  } satisfies Partial<CSSStyleDeclaration>);
  foot.append(back);
  page.append(head, items, foot);
  parent.append(button, page);

  let open = false;
  let byKeyboard = false;
  /** What the page covers, out of reach of the keyboard meanwhile. */
  let covered: HTMLElement[] = [];
  const set = (next: boolean): void => {
    if (next === open) return;
    open = next;
    if (next) {
      options.onOpen?.();
      foot.style.display = window.matchMedia(LOW_SCREEN).matches ? 'none' : 'block';
      items.scrollTop = 0;
    }
    page.style.display = next ? 'flex' : 'none';
    button.setAttribute('aria-expanded', String(next));
    shield.set(next);
    if (next) {
      covered = ([...parent.children] as HTMLElement[]).filter((e) => e !== page && !e.inert);
      for (const e of covered) e.inert = true;
      cross.focus();
    } else {
      for (const e of covered) e.inert = false;
      covered = [];
      button.focus();
    }
  };
  const shield = createShield({ inside: [page, button], onClose: () => set(false) }, parent);
  button.addEventListener('click', () => set(!open));
  for (const b of [cross, back]) b.addEventListener('click', () => set(false));
  const onPointer = (): void => {
    byKeyboard = false;
  };
  const onKey = (): void => {
    byKeyboard = true;
  };
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey, true);
  return {
    groups,
    get isOpen() {
      return open;
    },
    close: () => set(false),
    focus: () => button.focus(),
    closeAfterPick() {
      if (!byKeyboard) set(false);
    },
    dispose() {
      set(false);
      shield.dispose();
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
      button.remove();
      page.remove();
    },
  };
}

/** The look of a button in the menu. */
export const MENU_BUTTON_STYLE = {
  minHeight: '48px',
  padding: '0 14px',
  border: 'none',
  borderRadius: '10px',
  background: 'rgba(232, 234, 246, 0.12)',
  color: 'inherit',
  font: `500 15px ${HUD_FONT}`,
  textAlign: 'left',
  cursor: 'pointer',
  // A drag that starts on it scrolls the page.
  touchAction: 'pan-y',
} as const satisfies Partial<CSSStyleDeclaration>;
