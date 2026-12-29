import { beforeEach, describe, expect, it } from 'vitest';
import type { EntityId } from '../../src/shared/types';
import { SHEET_TABS, type SheetTab } from '../../src/ui/personCard';
import type { ShownCard } from '../../src/ui/personFlow';
import { type PersonPanel, createPersonPanel } from '../../src/ui/personPanel';
import type { PersonSheet, SheetRow } from '../../src/ui/personSheet';
import { type FakePage, createFakePage } from '../support/fakeDom';

const go = { at: 'person', id: 5 as EntityId, event: null, via: null } as const;
const small: ShownCard = {
  ...{ back: null, turned: true },
  card: { kind: 'person', title: 'Oda, 30', lines: [{ label: 'Now', text: 'Out.' }], event: null },
};
const sheet = (rows: readonly SheetRow[], over: Partial<PersonSheet> = {}): ShownCard => ({
  ...{ back: null, turned: true },
  card: {
    ...{ kind: 'sheet', id: 1 as EntityId, title: 'Oda, 30', tab: 'mind', tabs: SHEET_TABS },
    ...{ groups: [{ title: 'Friends', rows }], event: null },
    ...over,
  },
});

let page: FakePage;
let said: unknown[];
let panel: PersonPanel;
beforeEach(() => {
  page = createFakePage();
  said = [];
  const say =
    (what: string) =>
    (arg?: unknown): void =>
      void said.push(arg === undefined || 'target' in Object(arg) ? [what] : [what, arg]);
  panel = createPersonPanel(
    {
      ...{ onFollow: say('follow'), onFollowCamera: say('camera'), onShow: say('show') },
      ...{ onFavourite: say('star'), onExpand: say('expand'), onCollapse: say('collapse') },
      ...{ onTab: say('tab'), onBack: say('back'), onClose: say('close') },
    },
    page.body as never,
  );
});
const finger = (from: string, dy: number): void => {
  const target = page.find(from);
  const touch = (y: number) => ({ clientX: 100, clientY: y });
  page.send('touchstart', target, { touches: [touch(400)] });
  page.send('touchmove', target, { touches: [touch(400 + dy / 2)] });
  page.send('touchend', target, { touches: [], changedTouches: [touch(400 + dy)] });
};

describe('the panel of a person (M5-09)', () => {
  it('opens the sheet by a button or a swipe, and closes it likewise', () => {
    panel.show(small);
    expect([page.isShown('sheet-page'), page.isShown('sheet-tab-now')]).toEqual([false, false]);
    page.tap('person-expand');
    finger('person-head', -100);
    expect(said).toEqual([['expand'], ['expand']]);
    panel.show(sheet([{ text: 'Nobody.' }]));
    expect(page.isShown('sheet-page')).toBe(true);
    expect(page.find('person-expand').textContent).toBe('Less');
    said.length = 0;
    page.tap('person-expand');
    finger('person-head', 100);
    finger('sheet-page', 100);
    // Not from the middle of the text: that scrolls.
    page.find('sheet-page').scrollTop = 40;
    finger('sheet-page', 100);
    expect(said).toEqual([['collapse'], ['collapse'], ['collapse']]);
    expect(page.find('person').style['transform']).toBe('');
  });

  it('stands straight again if what the finger was on is gone (M5-09)', () => {
    panel.show(sheet([{ text: 'Bor', go }]));
    const line = page.find('sheet-link');
    page.send('touchstart', line, { touches: [{ clientX: 100, clientY: 400 }] });
    page.send('touchmove', line, { touches: [{ clientX: 100, clientY: 460 }] });
    const root = page.find('person');
    expect(root.style['transform']).toMatch(/translateY/);
    panel.show({ ...sheet([{ text: 'Nobody.' }]), turned: false });
    expect(root.style['transform']).toBe('');
  });

  it('has tabs as a keyboard expects them, and only those of the person', () => {
    panel.show(sheet([{ text: 'Nobody.' }]));
    const attribute = (tab: SheetTab, name: string) =>
      page.find(`sheet-tab-${tab}`).getAttribute(name);
    expect(SHEET_TABS.filter((t) => attribute(t, 'aria-selected') === 'true')).toEqual(['mind']);
    expect(SHEET_TABS.every((t) => attribute(t, 'role') === 'tab')).toBe(true);
    page.send('keydown', page.find('sheet-tab-mind'), { key: 'ArrowRight' });
    page.send('keydown', page.find('sheet-tab-mind'), { key: 'Home' });
    page.tap('sheet-tab-life');
    expect(said).toEqual([
      ['tab', 'family'],
      ['tab', 'now'],
      ['tab', 'life'],
    ]);
    panel.show(sheet([{ text: 'Died.' }], { tab: 'life', tabs: ['family', 'life'] }));
    expect(SHEET_TABS.filter((t) => page.isShown(`sheet-tab-${t}`))).toEqual(['family', 'life']);
    page.send('keydown', page.find('sheet-tab-life'), { key: 'ArrowRight' });
    expect(said.at(-1)).toEqual(['tab', 'family']);
  });

  it('writes what changed into the lines that are there, so that a tap on one is not lost', () => {
    panel.show(sheet([{ text: 'Bor', note: 'A friend', go }]));
    const line = page.find('sheet-link');
    panel.show({ ...sheet([{ text: 'Bor', note: 'A close friend', go }]), turned: false });
    expect(page.find('sheet-link')).toBe(line);
    const texts = (e: typeof line): string => e.textContent + e.children.map(texts).join('');
    expect(texts(line)).toContain('A close friend');
    page.tap(line);
    expect(said).toEqual([['follow', go]]);
    // To somebody else it is another line.
    const other = { ...go, id: 6 as EntityId };
    panel.show({ ...sheet([{ text: 'Cid', note: 'A friend', go: other }]), turned: false });
    page.tap('sheet-link');
    expect(said.at(-1)).toEqual(['follow', other]);
  });

  it('shows who is marked, and offers no way to the dead', () => {
    panel.show(small);
    panel.setFavourite(false);
    page.tap('person-favourite');
    expect(said).toEqual([['star']]);
    panel.setFavourite(true);
    expect(page.find('person-favourite').getAttribute('aria-pressed')).toBe('true');
    panel.setLiving(false);
    panel.setFollowed(null);
    expect([page.isShown('person-show'), page.isShown('person-follow')]).toEqual([false, false]);
    panel.setLiving(true);
    expect(page.isShown('person-show')).toBe(true);
  });

  it('has a word for a list with nobody on it', () => {
    const card = { kind: 'people', title: 'Favourites', empty: 'Nobody yet.', rows: [] } as const;
    panel.show({ back: null, turned: true, card: { ...card, hasPlace: false } });
    const texts = (e: { textContent: string; children: never[] }): string =>
      e.textContent + (e.children as (typeof e)[]).map(texts).join('');
    expect(texts(page.find('person') as never)).toContain('Nobody yet.');
    expect(page.isShown('person-back')).toBe(false);
    expect(page.isShown('person-expand')).toBe(false);
  });
});
