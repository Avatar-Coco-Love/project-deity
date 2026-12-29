import { describe, expect, it } from 'vitest';
import type { EntityId, Tick } from '../../src/shared/types';
import { localPlane } from '../../src/shared/localPlane';
import {
  Act,
  Author,
  type Belief,
  Block,
  type ChronicleEvent,
  DeathCause,
  type Dead,
  EVENTS,
  type EventId,
  EventKind,
  type EventKindInfo,
  LIKES,
  Need,
  NEEDS,
  type People,
  type Person,
  Plea,
  Reading,
  ReadingReason,
  Sex,
  TICKS_PER_DAY,
  TICKS_PER_YEAR,
  TRAITS,
  type Trait,
  type Whereabouts,
  createFogGrid,
  generateGroup,
  standing,
} from '../../src/sim';
import { type CardView, SHEET_TABS, type SheetTab, agoText } from '../../src/ui/personCard';
import { type PersonSheet, type SheetOptions, openSheet } from '../../src/ui/personSheet';
import { HIDDEN_STORY, HIDDEN_TRUTH, factText } from '../../src/ui/storyText';
import { fastExpect } from '../support/fastExpect';

const NOW: Tick = 40 * TICKS_PER_DAY + 4000;
const HOME = { x: 0, y: 0, z: 1 };
const { at } = localPlane(HOME);
const eid = (n: number) => n as EventId;
const pid = (n: number) => n as EntityId;
const GROUP = generateGroup({ seed: 3, tick: NOW });
const [ANY] = GROUP.people.persons as [Person];
const [ANY_DEAD] = GROUP.people.dead as [Dead];
const NAMES = ['Ana', 'Bor', 'Cid', 'Dea', 'Eno', 'Fay', 'Gil', 'Hal'];
const nameOf = (n: number) => NAMES[n - 1] ?? `P${n}`;
const base = (n: number) => ({
  ...{ id: pid(n), name: nameOf(n), sex: Sex.Female, parents: [] as const },
  ...{ spouse: null, history: [] },
});
const person = (n: number, over: Partial<Person> = {}): Person => ({
  ...ANY,
  ...base(n),
  birth: NOW - 30 * TICKS_PER_YEAR - 100,
  ...{ traits: [], bonds: [], likes: [], dislikes: [], beliefs: [] },
  feelings: { love: 10, fear: 0, awe: 30 },
  ...over,
});
const gone = (n: number, over: Partial<Dead> = {}): Dead => ({
  ...ANY_DEAD,
  ...base(n),
  birth: NOW - 60 * TICKS_PER_YEAR,
  death: NOW - 10 * TICKS_PER_YEAR,
  cause: DeathCause.Fever,
  ...over,
});
const where = (id: number, over: Partial<Whereabouts> = {}): Whereabouts => ({
  id: pid(id),
  walk: standing(at(5, 0), NOW - 100),
  ...{ faces: null, indoors: false, thought: null, needs: [0, 0, 0, 0, 0] },
  doing: { act: Act.ByFire, block: Block.Free, why: null },
  ...over,
});
const place = (metres: number): readonly [number, number, number] => {
  const { x, y, z } = at(metres, 0);
  return [x, y, z];
};
const event = (n: number, over: Partial<ChronicleEvent> = {}): ChronicleEvent => ({
  ...{ id: eid(n), tick: NOW - TICKS_PER_DAY, kind: EventKind.LandRaised, by: Author.God },
  ...{ at: place(-700), who: [], numbers: [160], cause: null },
  ...over,
});
const belief = (n: number, over: Partial<Belief> = {}): Belief => ({
  ...{ event: eid(n), reading: Reading.Wonder, certainty: 90, from: null, hops: 0 },
  ...{ tick: NOW, grown: 0, why: ReadingReason.Common },
  ...over,
});
interface Scene {
  readonly events?: readonly ChronicleEvent[];
  readonly dead?: readonly Dead[];
  readonly whereabouts?: readonly Whereabouts[];
  readonly fog?: CardView['fog'];
  readonly prayers?: CardView['prayers'];
  readonly people?: Partial<People>;
}
const viewOf = (persons: readonly Person[], scene: Scene = {}): CardView => ({
  tick: NOW,
  prayers: scene.prayers ?? [],
  people: { ...GROUP.people, feuds: [], persons, dead: scene.dead ?? [], ...scene.people },
  chronicle: { nextId: eid(5000), events: scene.events ?? [] },
  whereabouts: scene.whereabouts ?? persons.map((p) => where(p.id)),
  settlements: [{ id: pid(1), home: HOME, members: persons.map((p) => p.id) }] as never,
  fog: scene.fog ?? null,
});
const sheetOf = (
  id: number,
  tab: SheetTab,
  view: CardView,
  options?: SheetOptions,
  more: { event?: EventId; via?: number } = {},
): PersonSheet => {
  const { event: story = null, via = null } = more;
  const sheet = openSheet({ at: 'person', id: pid(id), event: story, via, tab }, view, options);
  if (!sheet) throw new Error('no sheet');
  return sheet;
};
const rowsOf = (sheet: PersonSheet) => sheet.groups.flatMap((g) => g.rows);
/** Everything that is written there. */
const textOf = (sheet: PersonSheet): string =>
  sheet.groups
    .flatMap((g) => [
      g.title ?? '',
      ...g.rows.flatMap((r) => [
        ...[r.label ?? '', r.text, r.note ?? '', r.raw ?? ''],
        ...(r.links ?? []).map((l) => l.name),
      ]),
    ])
    .join('\n');
const linksOf = (sheet: PersonSheet) =>
  rowsOf(sheet).flatMap((r) => [...(r.go ? [r.go] : []), ...(r.links ?? []).map((l) => l.go)]);
const group = (sheet: PersonSheet, title: string) =>
  sheet.groups.find((g) => g.title === title)?.rows.map((r) => [r.text, r.note]);
const ODD = /undefined|null|NaN|\{|\}|someone nobody|[^.]\.\.| {2}|\s[,.]|-\d/;

describe('every tab of everybody', () => {
  it('can be read for the people of many worlds, living and dead', { timeout: 60_000 }, () => {
    const met = { orphan: 0, remarried: 0, child: 0, widowed: 0, bare: 0, feud: 0 };
    for (let seed = 0; seed < 25; seed++) {
      const { people, events } = generateGroup({ seed, tick: NOW });
      const view: CardView = {
        ...viewOf(people.persons),
        people,
        chronicle: { nextId: eid(5000), events },
      };
      const known = new Set<number>([...people.persons, ...people.dead].map((p) => p.id));
      for (const p of [...people.persons, ...people.dead]) {
        const isDead = 'death' in p;
        for (const tab of SHEET_TABS) {
          const sheet = sheetOf(p.id, tab, view);
          fastExpect(sheet.tabs.includes(sheet.tab)).toBe(true);
          fastExpect(sheet.tab).toBe(isDead && tab !== 'family' ? 'life' : tab);
          fastExpect(sheet.groups.length).toBeGreaterThan(0);
          fastExpect(sheet.groups.every((g) => g.rows.length > 0)).toBe(true);
          fastExpect(rowsOf(sheet).every((r) => r.text !== '' && r.raw === undefined)).toBe(true);
          fastExpect(ODD.exec(textOf(sheet))?.[0]).toBe(undefined);
          for (const go of linksOf(sheet)) {
            fastExpect(go.at === 'person' && known.has(go.id) && go.id !== p.id).toBe(true);
          }
        }
        const family = textOf(sheetOf(p.id, 'family', view));
        if (p.parents.length === 0) {
          met.orphan++;
          fastExpect(family.includes('Nobody remembers')).toBe(true);
        }
        if (/Earlier (wife|husband)/.test(family)) met.remarried++;
        if (!isDead && /^(Wife|Husband), died/m.test(family)) met.widowed++;
        if (p.history.length === 0) met.bare++;
        if (!isDead && NOW - p.birth < 8 * TICKS_PER_YEAR) met.child++;
        if (!isDead && textOf(sheetOf(p.id, 'mind', view)).includes('Feuds of')) met.feud++;
        // Any life begins with a birth, which is told last.
        fastExpect(
          rowsOf(sheetOf(p.id, 'life', view))
            .at(-1)
            ?.text.startsWith('Born'),
        ).toBe(true);
      }
    }
    for (const count of Object.values(met)) expect(count).toBeGreaterThan(0);
  });

  it('knows nobody who is in no record', () => {
    const step = { at: 'person', id: pid(77), event: null, via: null, tab: 'now' } as const;
    expect(openSheet(step, viewOf([person(1)]))).toBeNull();
  });

  it('has bare numbers only for developers', () => {
    const p = person(1, { skills: [55, 0, 0, 0, 0, 0, 0, 0, 0, 0], beliefs: [belief(1)] });
    const view = viewOf([p], { events: [event(1)] });
    for (const tab of ['now', 'body', 'mind', 'faith'] as const) {
      expect(rowsOf(sheetOf(1, tab, view)).some((r) => r.raw !== undefined)).toBe(false);
      const bare = rowsOf(sheetOf(1, tab, view, { developer: true }));
      expect(bare.some((r) => r.raw !== undefined)).toBe(true);
    }
  });
});

describe('Now', () => {
  it('says what they do and why, how they are and what work is for them', () => {
    const needs = [NEEDS[Need.Hunger]?.urgent ?? 0, 0, 0, 0, 0];
    const doing = { act: Act.Eat, block: Block.Free, why: Need.Hunger } as const;
    const view = viewOf([person(1)], { whereabouts: [where(1, { needs, doing })] });
    const sheet = sheetOf(1, 'now', view);
    expect(group(sheet, 'Right now')?.[0]?.[0]).toBe('Eating, because of hunger.');
    const [food, water] = sheet.groups[1]?.rows ?? [];
    expect(food).toMatchObject({ label: 'Food', text: 'Very hungry', isLow: true });
    expect(water).toMatchObject({ label: 'Water', text: 'Not thirsty', level: 1 });
    expect(water).not.toHaveProperty('isLow');
    // Nobody has a trade before M5-06, and the sheet claims none.
    expect(group(sheet, 'Work')?.[0]?.[0]).toContain('no trade yet');
    const texts = [2, 10, 70].map((age) => {
      const born = person(1, { birth: NOW - age * TICKS_PER_YEAR });
      return group(sheetOf(1, 'now', viewOf([born])), 'Work')?.[0]?.[0];
    });
    expect(texts[0]).toContain('Too small');
    expect(texts[1]).toContain('Too young');
    expect(texts[2]).toContain('Need not');
  });

  it('has words for every need from none to the most', () => {
    const said = new Set<string>();
    for (let part = 0; part <= 1; part += 0.05) {
      const needs = NEEDS.map((n) => Math.round(n.full * part));
      const view = viewOf([person(1)], { whereabouts: [where(1, { needs })] });
      for (const r of sheetOf(1, 'now', view).groups[1]?.rows ?? []) {
        said.add(r.text);
        expect(r.level).toBeGreaterThanOrEqual(0);
        expect(r.level).toBeLessThanOrEqual(1);
      }
    }
    expect(said.size).toBe(20);
  });
});

describe('Body', () => {
  it('names every part, and what is wrong with it', () => {
    const whole = sheetOf(1, 'body', viewOf([person(1)]));
    expect(textOf(whole)).toContain('A woman, 30 years old. Healthy, without a wound.');
    expect(whole.groups[1]?.rows).toHaveLength(7);
    const hurt = person(1, { body: [100, 90, 50, 10, 0, 100, 0], sex: Sex.Male });
    const sheet = sheetOf(1, 'body', viewOf([hurt]));
    expect(textOf(sheet)).toContain('A man, 30 years old. Not unhurt.');
    expect(sheet.groups[1]?.rows.map((r) => r.text)).toEqual([
      ...['Sound', 'Nearly healed', 'Hurt', 'Badly hurt', 'Lost', 'Sound', 'Blind'],
    ]);
  });
});

describe('Mind', () => {
  it('has words for every trait and everything people like', () => {
    const view = (over: Partial<Person>) => viewOf([person(1, over)]);
    for (const trait of TRAITS.keys()) {
      const text = textOf(sheetOf(1, 'mind', view({ traits: [trait as Trait] })));
      expect(text.toLowerCase()).toContain(TRAITS[trait]?.name);
      expect(text).not.toMatch(ODD);
    }
    const all = [...LIKES.keys()] as Person['likes'];
    const text = textOf(sheetOf(1, 'mind', view({ likes: all, dislikes: [] })));
    for (const { name } of LIKES) expect(text.toLowerCase()).toContain(name.toLowerCase());
    expect(text).toContain('Nothing in particular');
    // Only what works in the game as it is: moods and trades do not yet.
    expect(textOf(sheetOf(1, 'mind', view({ traits: [15] })))).not.toMatch(/work|mood/i);
  });

  it('parts friends from foes and leads to both, also to the dead', () => {
    const bonds = [80, 50, 10, -10, -50, -90].map((regard, i) => ({ to: pid(i + 2), regard }));
    const others = [2, 3, 4, 5, 6].map((n) => person(n));
    const view = viewOf([person(1, { bonds }), ...others], { dead: [gone(7)] });
    const sheet = sheetOf(1, 'mind', view);
    const notes = (title: string) => group(sheet, title)?.map((x) => x[1]);
    expect(notes('Friends')).toEqual(['A close friend', 'A friend', 'Likes her']);
    expect(notes('Bad blood')).toEqual([
      ...['Hates her, dead now', 'Bears her a grudge', 'Does not get along with her'],
    ]);
    expect(linksOf(sheet)).toHaveLength(6);
  });

  it('tells what the feuds of the house began with', () => {
    const [a, b] = GROUP.people.houses as [People['houses'][0], People['houses'][0]];
    const began = event(1, { kind: EventKind.Slew, at: null, who: [pid(8), pid(2)], numbers: [] });
    const feuds = [{ houses: [b.id, a.id] as const, began: eid(1) }];
    const view = viewOf([person(1, { house: a.id }), person(2, { house: a.id })], {
      ...{ events: [began], dead: [gone(8, { house: b.id })], people: { feuds } },
    });
    const sheet = sheetOf(1, 'mind', view);
    expect(group(sheet, 'Feuds of the house')?.[0]?.[0]).toBe(
      `With the house of ${b.name}. Hal killed Bor.`,
    );
    expect(linksOf(sheet)).toHaveLength(2);
  });
});

describe('Family', () => {
  it('has everyone near to them once, by what they are to them', () => {
    const child = (n: number, a: number, b: number) =>
      person(n, { birth: NOW - 5 * TICKS_PER_YEAR, parents: [pid(a), pid(b)] });
    const wedding = event(1, { kind: EventKind.Married, at: null, who: [pid(1), pid(20)] });
    const me = person(1, {
      ...{ parents: [pid(10), pid(11)], spouse: pid(2), history: [eid(1)] },
    });
    const view = viewOf(
      [
        ...[me, person(2, { sex: Sex.Male, spouse: pid(1) }), child(3, 1, 2), child(4, 1, 12)],
        ...[child(5, 10, 11), child(6, 10, 13), child(7, 3, 5)],
      ],
      {
        events: [wedding],
        dead: [
          ...[gone(10, { parents: [pid(14), pid(15)] }), gone(11), gone(12, { sex: Sex.Male })],
          ...[gone(13), gone(14), gone(15, { sex: Sex.Male }), gone(20, { sex: Sex.Male })],
        ],
      },
    );
    const sheet = sheetOf(1, 'family', view);
    const said = sheet.groups.map((g) => [
      g.title,
      ...g.rows.map((r) => `${r.text.split(' ')[0]}: ${r.note?.split(',')[0]}`),
    ]);
    expect(said).toEqual([
      ['Marriage', 'Bor: Husband', 'P12: Earlier husband', 'P20: Earlier husband'],
      ['Children', 'Cid: Daughter', 'Dea: Daughter'],
      ['Parents', 'P10: Mother', 'P11: Mother'],
      ['Brothers and sisters', 'Eno: Sister', 'Fay: Half-sister'],
      ['Grandparents', 'P14: Grandmother', 'P15: Grandfather'],
      ['Grandchildren', 'Gil: Granddaughter'],
    ]);
    // An ancestor has a family of their own, and the way goes on.
    const mother = sheetOf(10, 'family', view);
    expect(group(mother, 'Children')?.map((x) => x[0]?.split(' ')[0])).toEqual([
      ...['Ana', 'Eno', 'Fay'],
    ]);
    expect(mother.title).toMatch(/^P10 .*, dead$/);
  });
});

describe('Faith', () => {
  it('names the story behind each feeling, and what holds it back', () => {
    const beliefs = [
      belief(1, { reading: Reading.Mercy }),
      belief(2, { reading: Reading.Neglect }),
      belief(3, { reading: Reading.Wrath }),
    ];
    const events = [
      event(1, { kind: EventKind.Rain, who: [pid(1)], numbers: [100] }),
      event(2, { kind: EventKind.DrySpell, who: [pid(1)], numbers: [] }),
      event(3, { kind: EventKind.Lightning, who: [pid(1), null], numbers: [] }),
    ];
    const p = person(1, { feelings: { love: 0.5, fear: 0, awe: 60 }, beliefs });
    const [, love, fear, awe] = rowsOf(sheetOf(1, 'faith', viewOf([p], { events })));
    expect(love).toMatchObject({ label: 'Love' });
    expect(love?.note).toMatch(/^Mostly because of this: “Rain came.*” Less because of this: “/);
    expect(fear?.note).toMatch(/^Mostly because of this: “.*lightning/i);
    expect(awe?.note).toMatch(/^Mostly from earlier days\./);
    // Nobody who was never told of the god feels anything.
    const none = person(1, { feelings: { love: 0, fear: 0, awe: 0 } });
    const rows = rowsOf(sheetOf(1, 'faith', viewOf([none])));
    expect(rows.slice(0, 4).map((r) => r.text)).toEqual(['None', 'None', 'None', 'None']);
    expect(rows.at(-1)?.text).toBe('No story about you.');
  });

  it('has every belief with its source and the truth, the one that was followed first', () => {
    const beliefs = [
      belief(1, { certainty: 100 }),
      belief(2, { certainty: 30, from: pid(2), hops: 1 }),
      belief(3, { certainty: 60, from: pid(99), hops: 2 }),
    ];
    const view = viewOf([person(1, { beliefs }), person(2)], {
      events: [event(1), event(2, { kind: EventKind.LandLowered }), event(3, { tick: NOW })],
    });
    const stories = (sheet: PersonSheet) => sheet.groups.slice(2).map((g) => g.rows[0]?.text);
    const sheet = sheetOf(1, 'faith', view);
    expect(stories(sheet)).toHaveLength(3);
    expect(stories(sheet)[2]).toContain('sank');
    expect(sheet.groups.slice(2).every((g) => g.rows.length === 4)).toBe(true);
    expect(linksOf(sheet)).toEqual([{ at: 'person', id: 2, event: 2, via: 1 }]);
    expect(textOf(sheet)).toContain('someone nobody remembers');
    const followed = sheetOf(1, 'faith', view, {}, { event: eid(2), via: 2 });
    expect(stories(followed)[0]).toContain('sank');
    const lost = sheetOf(2, 'faith', view, {}, { event: eid(2), via: 1 });
    expect(textOf(lost)).toContain('Has forgotten the story you followed. The trail ends here.');
  });

  describe('prayers', () => {
    const DAY = TICKS_PER_DAY;
    /** So many days ago, for rain if nothing else is said. */
    const prayed = (n: number, days: number, need: Plea = Plea.Water, village = 1) =>
      event(n, {
        ...{ kind: EventKind.Prayed, by: Author.People, tick: NOW - days * DAY },
        ...{ who: [pid(1), pid(village)], numbers: [need] },
      });
    const rain = (n: number, days: number, cause: number | null) =>
      event(n, {
        ...{ kind: EventKind.Rain, who: [pid(1)], numbers: [50], tick: NOW - days * DAY },
        cause: cause === null ? null : eid(cause),
      });
    const unanswered = (n: number, days: number, cause: number, who = 1) =>
      event(n, {
        ...{ kind: EventKind.PrayerUnanswered, by: Author.Nature, tick: NOW - days * DAY },
        ...{ who: [pid(who), pid(1)], numbers: [Plea.Water], cause: eid(cause) },
      });
    /** What is said of the prayers of 1, the first first: `-` if not what came of it. */
    const ends = (events: readonly ChronicleEvent[], open: readonly number[] = []) => {
      const own = events.filter((e) => e.kind === EventKind.Prayed && e.who[0] === 1);
      const prayers = open.map((n) => ({ event: eid(n), until: NOW + 1 })) as never;
      const p = person(1, { history: own.map((e) => e.id) });
      const rows = group(sheetOf(1, 'faith', viewOf([p], { events, prayers })), 'Prayers for help');
      return (rows ?? []).reverse().map(([text]) => {
        if (/^Prays to you/.test(text ?? '')) return 'open';
        const said = /^Prayed to you for \w+ [^,]*?(?:, and (it|nothing) came)?\.$/.exec(
          text ?? '',
        );
        expect(said).not.toBeNull();
        return said?.[1] ?? '-';
      });
    };

    it('tells that one is open, was answered or was not', () => {
      expect(ends([prayed(1, 0)], [1])).toEqual(['open']);
      expect(ends([prayed(1, 3), rain(2, 2.5, 1)])).toEqual(['it']);
      expect(ends([prayed(1, 3), unanswered(2, 2, 1)])).toEqual(['nothing']);
      const view = viewOf([person(1, { history: [eid(1)] })], { events: [prayed(1, 0)] });
      const open = { ...view, prayers: [{ event: eid(1) }] as never };
      const [text] = group(sheetOf(1, 'faith', open), 'Prayers for help')?.[0] ?? [];
      expect(text).toMatch(/^Prays to you for rain\. Rain over the village \(\d+ faith\)/);
    });

    it('has one rain answer all that were open for it, though it names only the first', () => {
      expect(ends([prayed(1, 3), prayed(2, 2.2), rain(3, 2.1, 1)])).toEqual(['it', 'it']);
      // The first may be that of somebody else, or forgotten.
      const other = { ...prayed(1, 3), who: [pid(2), pid(1)] };
      expect(ends([other, prayed(2, 2.2), rain(3, 2.1, 1)])).toEqual(['it']);
      expect(ends([prayed(2, 2.2), rain(3, 2.1, null)])).toEqual(['it']);
    });

    it('tells each of two apart: the day of one went by before help came to the other', () => {
      const events = [prayed(1, 3), prayed(2, 2.2), unanswered(3, 2, 1), rain(4, 1.9, 2)];
      expect(ends(events)).toEqual(['nothing', 'it']);
      // Somebody else's went unanswered at the same time.
      expect(ends([prayed(1, 3), prayed(2, 3), rain(4, 2.5, 1), unanswered(5, 1, 2, 2)])).toEqual([
        ...['it', 'nothing'],
      ]);
    });

    it('takes nothing for an answer that was for another need or another village', () => {
      const both = [prayed(1, 3), prayed(2, 3, Plea.Wood), rain(3, 2.5, 1)];
      expect(ends(both)).toEqual(['it', '-']);
      expect(ends([prayed(1, 3, Plea.Water, 2), rain(3, 2.5, null)])).toEqual(['-']);
    });

    it('says only that they prayed if the records do not tell', () => {
      expect(ends([prayed(1, 9)])).toEqual(['-']);
      // The rain came long after its day was over.
      expect(ends([prayed(1, 9), prayed(2, 3), rain(3, 2.9, 2)])).toEqual(['-', 'it']);
      // At the very end of the day: before or after it was over?
      expect(ends([prayed(1, 3), rain(3, 2, null)])).toEqual(['-']);
      expect(ends([prayed(1, 3), rain(3, 2, 1)])).toEqual(['it']);
    });
  });

  it('names no reason for a feeling they do not have', () => {
    const p = person(1, { feelings: { love: 0, fear: 0, awe: 0.4 } });
    const rows = rowsOf(sheetOf(1, 'faith', viewOf([p])));
    expect(rows.slice(1, 4).every((r) => r.text === 'None' && r.note === undefined)).toBe(true);
  });

  it('says of the small that they are too young', () => {
    const small = person(1, { birth: NOW - TICKS_PER_YEAR });
    expect(textOf(sheetOf(1, 'faith', viewOf([small])))).toContain('Too young to wonder');
  });
});

describe('years', () => {
  const YEARS = /(\d+|A|a) years? ago/;
  const yearsIn = (text = ''): number => {
    const found = YEARS.exec(text)?.[1];
    return found === undefined ? 0 : /a/i.test(found) ? 1 : Number(found);
  };

  it('agree with every age, at any time of day', { timeout: 60_000 }, () => {
    for (let seed = 0; seed < 12; seed++) {
      const tick = NOW + Math.round((seed / 12) * TICKS_PER_DAY);
      const { people, events } = generateGroup({ seed, tick });
      const view: CardView = {
        ...viewOf(people.persons),
        ...{ tick, people, chronicle: { nextId: eid(5000), events } },
      };
      for (const p of [...people.persons, ...people.dead]) {
        const rows = rowsOf(sheetOf(p.id, 'life', view));
        const years = Math.floor((tick - p.birth) / TICKS_PER_YEAR);
        fastExpect(yearsIn(rows.at(-1)?.note)).toBe(years);
        for (const { note = '' } of rows) {
          const age = Number(/at the age of (\d+)/.exec(note)?.[1] ?? 0);
          fastExpect(age + yearsIn(note) <= years).toBe(true);
        }
        const children = people.persons.filter((c) => c.parents.some((id) => id === p.id));
        for (const child of 'death' in p ? [] : children) {
          const age = Math.floor((tick - child.birth) / TICKS_PER_YEAR);
          const said = rows.filter((r) => r.text.endsWith(` ${child.name} was born.`));
          fastExpect(said.some((r) => yearsIn(r.note) === age)).toBe(true);
        }
      }
    }
  });

  it('are days by the calendar until a whole one has passed', () => {
    const midnight = 40 * TICKS_PER_DAY;
    expect(agoText(midnight - 1, midnight)).toBe('yesterday');
    expect(agoText(midnight, midnight + TICKS_PER_DAY - 1)).toBe('today');
    expect(agoText(midnight + 9 - TICKS_PER_YEAR, midnight)).toMatch(/^\d+ days ago$/);
    expect(agoText(midnight - TICKS_PER_YEAR, midnight)).toBe('a year ago');
    expect(agoText(midnight + 1 - 2 * TICKS_PER_YEAR, midnight)).toBe('a year ago');
  });
});

describe('Life', () => {
  const info = (kind: EventKind): EventKindInfo => EVENTS[kind];
  /** An event of a kind in which 1 and 2 had every part a person can have. */
  const eventOf = (kind: EventKind, over: Partial<ChronicleEvent> = {}) =>
    event(1, {
      ...{ kind, numbers: info(kind).numbers.map(() => 2) },
      who: info(kind).who.map((w, i) =>
        w.is === 'person' ? pid((i % 2) + 1) : w.is === 'house' ? ANY.house : pid(1),
      ),
      ...over,
    });

  it('has a sentence for every kind of event, with links to whom it names', () => {
    for (const kind of Object.values(EventKind)) {
      const happened = eventOf(kind);
      const view = viewOf([person(1, { history: [eid(1)] }), person(2)], { events: [happened] });
      const sheet = sheetOf(1, 'life', view);
      const [row] = rowsOf(sheet);
      const fact = factText(happened, view.people);
      expect(row?.text).toMatch(/^[A-Z0-9][^{}\n]*[a-z]\.$/);
      expect(row?.text.startsWith(fact)).toBe(true);
      expect(textOf(sheet)).not.toMatch(ODD);
      const isNamed = fact.includes('Bor');
      expect(linksOf(sheet).map((g) => (g.at === 'person' ? g.id : 0))).toEqual(isNamed ? [2] : []);
    }
  });

  it('tells births and deaths of the family, the latest first, and no more than they lived to see', () => {
    const y = TICKS_PER_YEAR;
    const son = gone(3, {
      ...{ sex: Sex.Male, parents: [pid(1), pid(2)], cause: DeathCause.Drowned },
      ...{ birth: NOW - 9 * y, death: NOW - 4 * y },
    });
    const wedding = event(1, {
      ...{ kind: EventKind.Married, at: null, who: [pid(1), pid(2)], numbers: [] },
      ...{ by: Author.People, tick: NOW - 10 * y },
    });
    const view = viewOf([person(1, { spouse: pid(2), history: [eid(1)] })], {
      events: [wedding],
      dead: [
        gone(2, { sex: Sex.Male, spouse: pid(1), history: [eid(1)], death: NOW - 6 * y }),
        son,
      ],
    });
    expect(rowsOf(sheetOf(1, 'life', view)).map((r) => r.text)).toEqual([
      'Her son Cid drowned.',
      'Her husband Bor died of a fever.',
      'Her son Cid was born.',
      'Ana and Bor married.',
      'Born. Nobody remembers her parents.',
    ]);
    expect(rowsOf(sheetOf(1, 'life', view))[1]?.note).toBe('6 years ago, at the age of 24');
    const dead = sheetOf(2, 'life', view);
    expect(dead.tabs).toEqual(['family', 'life']);
    expect(rowsOf(dead).map((r) => r.text)).toEqual([
      'Died of a fever.',
      'His son Cid was born.',
      'Ana and Bor married.',
      'Born. Nobody remembers his parents.',
    ]);
    // Whoever followed a story to them cannot go on.
    const trail = sheetOf(2, 'life', view, {}, { event: eid(1), via: 1 });
    expect(rowsOf(trail)[0]?.text).toContain('The trail ends here.');
  });

  it('has a word for every way to die', () => {
    for (const cause of Object.values(DeathCause)) {
      const text = textOf(sheetOf(2, 'life', viewOf([], { dead: [gone(2, { cause })] })));
      expect(text).toMatch(/(Died|Drowned|Froze|Was killed)/);
      expect(text).not.toMatch(ODD);
    }
  });

  it('says what the god did, and where', () => {
    const view = viewOf([person(1, { history: [eid(1)] })], { events: [event(1)] });
    const [row] = rowsOf(sheetOf(1, 'life', view));
    expect(row?.text).toContain('It was your doing.');
    expect(row?.note).toBe('Yesterday, 700 m west of the village');
  });
});

describe('the fog', () => {
  const near = createFogGrid();
  near.reveal(HOME, 0.05);
  const FOG = near.view;
  const far = place(-2_000_000);

  it('lets nothing of an event be read from any tab, whatever it was', () => {
    const texts = new Set<string>();
    for (const kind of [EventKind.Lightning, EventKind.Rain, EventKind.LandRaised]) {
      for (const by of [Author.God, Author.Nature]) {
        const hidden = event(1, {
          ...{ kind, by, at: far, tick: NOW - (kind + 2) * TICKS_PER_DAY },
          ...{
            who: EVENTS[kind].who.map(() => pid(2)),
            numbers: EVENTS[kind].numbers.map(() => 9),
          },
        });
        const p = person(1, { history: [eid(1)], beliefs: [belief(1)] });
        const view = viewOf([p, person(2)], { events: [hidden], fog: FOG });
        const [life, faith] = [sheetOf(1, 'life', view), sheetOf(1, 'faith', view)];
        expect(textOf(life)).toContain('Some of it happened out of your sight.');
        expect(textOf(faith)).toContain(HIDDEN_STORY);
        expect(textOf(faith)).toContain(HIDDEN_TRUTH);
        expect(linksOf(life)).toEqual([]);
        texts.add(textOf(life));
      }
    }
    expect(texts.size).toBe(1);
  });

  it('hides how somebody is who stands there, but not who they are', () => {
    const { x, y, z } = { x: far[0], y: far[1], z: far[2] };
    const away = where(1, { walk: standing({ x, y, z }, 0), needs: [200, 0, 0, 90, 0] });
    const hurt = person(1, { body: [100, 100, 0, 100, 100, 100, 100] });
    const view = viewOf([hurt], { whereabouts: [away], fog: FOG });
    const now = sheetOf(1, 'now', view);
    expect(textOf(now)).toContain('Out of your sight.');
    expect(textOf(now)).toContain('You cannot see how she is');
    expect(textOf(now)).not.toMatch(/hungry|cold/i);
    expect(textOf(sheetOf(1, 'body', view))).not.toMatch(/arm|Lost/);
    expect(textOf(sheetOf(1, 'mind', view))).toContain('Like most people.');
    // Nor whether they have lost their way.
    const lost = { ...away, doing: { act: Act.Astray, block: Block.Free, why: null } };
    const astray = viewOf([hurt], { whereabouts: [lost], fog: FOG });
    expect(textOf(sheetOf(1, 'now', astray))).toBe(textOf(now));
  });
});
