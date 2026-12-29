import { describe, expect, it } from 'vitest';
import { localPlane } from '../../src/shared/localPlane';
import { LOST_SIGN, PRAYER_SIGN, WAY_SIGN } from '../../src/shared/readingMarks';
import type { EntityId, Tick } from '../../src/shared/types';
import {
  Act,
  Author,
  BELIEFS,
  type Belief,
  Block,
  type ChronicleEvent,
  DeathCause,
  EVENTS,
  type EventId,
  EventKind,
  type EventKindInfo,
  type FogView,
  Need,
  Plea,
  type People,
  type Person,
  Reading,
  ReadingReason,
  type SettlementView,
  Sex,
  TICKS_PER_DAY,
  TICKS_PER_YEAR,
  type Whereabouts,
  chainOf,
  createFogGrid,
  generateGroup,
  standing,
} from '../../src/sim';
import {
  type CardView,
  type PersonCard,
  type Step,
  heaviestBelief,
  openCard,
  percents,
  prayerNotice,
  prayerRows,
  villageBeliefRows,
  whereText,
} from '../../src/ui/personCard';
import { AUTHORS, HIDDEN_STORY, HIDDEN_TRUTH } from '../../src/ui/storyText';

const NOW: Tick = 40 * TICKS_PER_DAY + 4000;
const HOME = { x: 0, y: 0, z: 1 };
const { at } = localPlane(HOME);
const pid = (n: number) => n as EntityId;
const eid = (n: number) => n as EventId;
const GROUP = generateGroup({ seed: 3, tick: NOW }).people;
const ADULT = GROUP.persons[0] as Person;
const NAMES = ['Ana', 'Bor', 'Cid', 'Dea', 'Eno', 'Fay'];
const person = (n: number, over: Partial<Person> = {}): Person => ({
  ...ADULT,
  id: pid(n),
  name: NAMES[n - 1] ?? `P${n}`,
  sex: Sex.Female,
  birth: NOW - 30 * TICKS_PER_YEAR,
  parents: [],
  spouse: null,
  traits: [],
  bonds: [],
  feelings: { love: 10, fear: 0, awe: 30 },
  beliefs: [],
  ...over,
});
const belief = (over: Partial<Belief> = {}): Belief => ({
  event: eid(1),
  reading: Reading.Wonder,
  certainty: 72,
  from: null,
  hops: 0,
  tick: NOW,
  grown: 0,
  why: ReadingReason.Awe,
  ...over,
});
const place = (metresEast: number, metresNorth = 0): readonly [number, number, number] => {
  const { x, y, z } = at(metresEast, metresNorth);
  return [x, y, z];
};
const land = (n: number, over: Partial<ChronicleEvent> = {}): ChronicleEvent => ({
  id: eid(n),
  tick: NOW - TICKS_PER_DAY,
  kind: EventKind.LandRaised,
  by: Author.God,
  at: place(-700),
  who: [],
  numbers: [160],
  cause: null,
  ...over,
});
const where = (id: number, over: Partial<Whereabouts> = {}): Whereabouts => ({
  id: pid(id),
  walk: standing(at(5, 0), NOW - 100),
  faces: null,
  indoors: false,
  doing: { act: Act.ByFire, block: Block.Free, why: null },
  needs: [0, 0, 0, 0, 0],
  thought: null,
  ...over,
});
/** Only the ground within 300 m of the home is out of the fog. */
const FOG: FogView = (() => {
  const grid = createFogGrid();
  grid.reveal(HOME, 0.05);
  return grid.view;
})();
interface Scene {
  readonly events?: readonly ChronicleEvent[];
  readonly dead?: People['dead'];
  readonly whereabouts?: readonly Whereabouts[];
  readonly fog?: FogView | null;
  readonly prayers?: CardView['prayers'];
}
const viewOf = (persons: readonly Person[], scene: Scene = {}): CardView => ({
  tick: NOW,
  prayers: scene.prayers ?? [],
  people: { ...GROUP, persons, dead: scene.dead ?? [] },
  chronicle: { nextId: eid(100), events: scene.events ?? [land(1)] },
  whereabouts: scene.whereabouts ?? persons.map((p) => where(p.id)),
  settlements: [
    { id: pid(1), home: HOME, members: persons.map((p) => p.id) } as unknown as SettlementView,
  ],
  fog: scene.fog ?? null,
});
const tapped = (id: number): Step => ({ at: 'person', id: pid(id), event: null, via: null });
const cardOf = (step: Step, view: CardView): PersonCard => {
  const card = openCard(step, view);
  if (card?.kind !== 'person') throw new Error('no card');
  return card;
};
const line = (card: PersonCard, label: string) => card.lines.find((l) => l.label === label);
/** Follows the names from a card on, and returns every card on the way. */
function follow(id: number, view: CardView): PersonCard[] {
  const cards = [cardOf(tapped(id), view)];
  for (;;) {
    const go = cards.at(-1)?.lines.find((l) => l.go)?.go;
    if (!go) return cards;
    cards.push(cardOf(go, view));
    if (cards.length > BELIEFS.maxHops + 2) throw new Error('it goes round');
  }
}
const names = (cards: readonly PersonCard[]) => cards.map((c) => c.title.split(' ')[0]);

describe('the card of a person', () => {
  it('says who they are, what they do and why, and what they believe', () => {
    const told = belief({ from: pid(2), hops: 1, grown: 1, why: ReadingReason.Told });
    const persons = [person(1, { beliefs: [told] }), person(2, { beliefs: [belief()] })];
    const card = cardOf(tapped(1), viewOf(persons));
    expect(card.title).toMatch(/^Ana \w+, 30$/);
    expect(line(card, 'Now')?.text).toBe('By the fire, because it is a free hour.');
    expect(line(card, 'Devotion')?.text).toMatch(/^\d+ of 100, mostly awe$/);
    expect(line(card, 'Believes')?.text).toBe('“A great hill rose out of the land.”');
    // Beside the mark that is also over whoever tells it.
    expect(card.lines.find((l) => l.mark !== undefined)).toEqual({
      label: '',
      mark: Reading.Wonder,
      text: 'Thinks you did it to show your might. Quite sure, because she was told so.',
    });
    expect(line(card, 'Source')).toMatchObject({
      text: 'Heard it from Bor',
      go: { at: 'person', id: 2, event: 1, via: 1 },
    });
    // Beside it what truly happened, not as large.
    expect(line(card, 'In truth')?.text).toBe(
      'The land rose, enough for a landmark. It was your doing.\n700 m west of the village, yesterday.',
    );
  });

  it('has words for everything they may be doing, on the way and there, and for every reason', () => {
    const texts = new Set<string>();
    for (const act of Object.values(Act)) {
      for (const block of Object.values(Block)) {
        for (const why of [null, ...Object.values(Need)]) {
          for (const age of [3, 10, 30, 70]) {
            for (const indoors of [false, true]) {
              for (const walk of [
                standing(at(5, 0), NOW - 100),
                { path: [at(5, 0), at(80, 0)], startTick: NOW, speed: 1 },
              ]) {
                const doing = { act, block, why };
                const who = person(1, { birth: NOW - age * TICKS_PER_YEAR });
                const whereabouts = [where(1, { doing, indoors, walk })];
                const text = line(cardOf(tapped(1), viewOf([who], { whereabouts })), 'Now')?.text;
                // Nobody is lost because of the hour.
                expect(text).toMatch(
                  act === Act.Astray
                    ? /^Lost, and looking for the way home( in the hut)?\.$/
                    : /^[A-Z][a-z ]+, because [a-z ]+\.$/,
                );
                expect(text).not.toContain('undefined');
                texts.add(text ?? '');
              }
            }
          }
        }
      }
    }
    expect(texts.size).toBeGreaterThan(80);
    const lost = cardOf(tapped(1), viewOf([person(1)], { whereabouts: [] }));
    expect(line(lost, 'Now')?.text).toBe('Looking for a place to live.');
  });

  it('gives a reason that fits what they do', () => {
    const now = (act: Act, block: Block, age: number): string | undefined => {
      const who = person(1, { birth: NOW - age * TICKS_PER_YEAR });
      const whereabouts = [where(1, { doing: { act, block, why: null } })];
      const text = line(cardOf(tapped(1), viewOf([who], { whereabouts })), 'Now')?.text;
      return text?.split(', because ')[1];
    };
    expect(now(Act.Haul, Block.Work, 10)).toBe('children lend a hand.');
    expect(now(Act.Haul, Block.Work, 70)).toBe('the old lend a hand.');
    expect(now(Act.Haul, Block.Work, 30)).toBe('it is time to work.');
    expect(now(Act.Stroll, Block.Work, 70)).toBe('the old need not work.');
    expect(now(Act.ByFire, Block.Work, 10)).toBe('children need not work.');
    for (const block of Object.values(Block)) {
      for (const age of [3, 10, 30, 70]) {
        expect(now(Act.Eat, block, age)).toBe('of hunger.');
        expect(now(Act.Drink, block, age)).toBe('of thirst.');
      }
    }
    expect(now(Act.Shelter, Block.Work, 30)).toBe('it is no weather to be out in.');
    // Who had to step aside, or came at night.
    expect(now(Act.Stroll, Block.Sleep, 30)).toBe('there is no way to bed yet.');
    expect(now(Act.Stroll, Block.Worship, 30)).toBe('there is no way to the prayer.');
    expect(now(Act.Stroll, Block.Worship, 3)).toBe('the smallest need not pray.');
  });

  it('shows the belief that weighs most, or that there is none', () => {
    const small = land(2, { numbers: [8] });
    const events = [land(1), small];
    const beliefs = [belief({ event: eid(2) }), belief({ event: eid(1) })];
    const view = viewOf([person(1, { beliefs })], { events });
    expect(heaviestBelief({ beliefs }, view)?.event).toBe(1);
    expect(cardOf(tapped(1), view).event).toBe(1);
    // What was followed is shown, also if it weighs less.
    expect(cardOf({ ...tapped(1), event: eid(2) } as Step, view).event).toBe(2);
    expect(line(cardOf(tapped(1), viewOf([person(1)])), 'Believes')?.text).toBe(
      'No story about you.',
    );
    const small4 = person(1, { birth: NOW - 4 * TICKS_PER_YEAR });
    expect(line(cardOf(tapped(1), viewOf([small4])), 'Believes')?.text).toMatch(/^Too young/);
  });

  it('is gone with whoever is forgotten', () => {
    expect(openCard(tapped(9), viewOf([person(1)]))).toBeNull();
    expect(openCard({ at: 'people', settlement: pid(9) }, viewOf([person(1)]))).toBeNull();
  });
});

describe('following a story', () => {
  const heard = (from: number, hops: number) => [
    belief({ from: pid(from), hops, why: ReadingReason.Told }),
  ];
  const bor = person(2);
  const deadBor = {
    ...{ id: bor.id, name: bor.name, sex: Sex.Male, house: bor.house, birth: bor.birth },
    ...{ parents: [] as const, spouse: null, history: [] },
    ...{ death: NOW - 3 * TICKS_PER_DAY, cause: DeathCause.Fever },
  };

  it('leads name by name to a witness', () => {
    const view = viewOf([
      person(1, { beliefs: heard(2, 3) }),
      person(2, { beliefs: heard(3, 2) }),
      person(3, { beliefs: heard(4, 1) }),
      person(4, { beliefs: [belief()] }),
    ]);
    const cards = follow(1, view);
    expect(names(cards)).toEqual(['Ana', 'Bor', 'Cid', 'Dea']);
    expect(line(cards.at(-1) as PersonCard, 'Source')?.text).toBe(
      'Saw it with her own eyes. The trail ends here.',
    );
    expect(chainOf(view.people, pid(1), eid(1))).toMatchObject({ end: 'witness' });
    // Tapped themselves they are no end of anything.
    expect(line(cardOf(tapped(4), view), 'Source')?.text).toBe('Saw it with her own eyes.');
  });

  it('ends where somebody has forgotten, tells it differently, is dead or unknown', () => {
    const start = person(1, { beliefs: heard(2, 2) });
    const lastOf = (view: CardView) => follow(1, view).at(-1) as PersonCard;
    const endOf = (view: CardView) => chainOf(view.people, pid(1), eid(1))?.end;

    // Also if there is another story on their mind.
    const other = person(2, { beliefs: [belief({ event: eid(2) })] });
    const forgotten = viewOf([start, other], { events: [land(1), land(2)] });
    expect(endOf(forgotten)).toBe('forgotten');
    expect(line(lastOf(forgotten), 'Believes')?.text).toBe(
      'Has forgotten the story. The trail ends here.',
    );

    // They have it from each other by now.
    const differs = viewOf([start, person(2, { beliefs: heard(1, 3) })]);
    expect(endOf(differs)).toBe('differs');
    expect(names(follow(1, differs))).toEqual(['Ana', 'Bor']);
    expect(line(lastOf(differs), 'Source')?.text).toMatch(
      /differently since\. The trail ends here/,
    );
    expect(lastOf(differs).lines.find((l) => l.mark !== undefined)?.text).toContain('Thinks');

    const dead = viewOf([start], { dead: [deadBor] });
    expect(endOf(dead)).toBe('gone');
    const grave = lastOf(dead);
    expect(grave.title).toMatch(/^Bor \w+, dead$/);
    expect(grave.lines.map((l) => l.text)).toEqual([
      'At the age of 29, 3 days ago',
      'Fever',
      'Nobody can ask him any more. The trail ends here.',
    ]);

    const unknown = viewOf([start]);
    expect(endOf(unknown)).toBe('gone');
    expect(names(follow(1, unknown))).toEqual(['Ana']);
    expect(line(lastOf(unknown), 'Source')?.text).toBe(
      'Heard it from someone nobody remembers. The trail ends here.',
    );
  });

  it('goes as far as the chain of the sim, whatever people believe by now', () => {
    let longest = 0;
    for (let seed = 1; seed <= 400; seed++) {
      let x = seed;
      const roll = (n: number) => (x = (x * 48_271) % 2_147_483_647) % n;
      const persons = Array.from({ length: 6 }, (_, i) => {
        const from = roll(7) + 1;
        const saw = roll(5) === 0 || from === i + 1;
        const b = saw ? belief() : belief({ from: pid(from), hops: 1 + roll(5) });
        return person(i + 1, { beliefs: roll(6) === 0 ? [] : [b] });
      });
      const view = viewOf(persons);
      const chain = chainOf(view.people, pid(1), eid(1));
      if (!chain) continue;
      const cards = names(follow(1, view));
      const links = chain.links.map(({ id }) => NAMES[id - 1]);
      // The card of whoever has forgotten or tells it differently comes after them.
      const after = chain.end === 'forgotten' || chain.end === 'differs';
      const last = after && chain.from !== null ? [NAMES[chain.from - 1]] : [];
      expect(cards).toEqual([...links, ...last]);
      longest = Math.max(longest, cards.length);
    }
    expect(longest).toBeGreaterThan(3);
  });
});

describe('the fog', () => {
  const people = [person(1), person(2)];
  const cardAbout = (event: ChronicleEvent, over: Partial<Belief> = {}, fog = FOG) => {
    const persons = [person(1, { beliefs: [belief(over)] }), people[1] as Person];
    return cardOf(tapped(1), viewOf(persons, { events: [event], fog }));
  };
  const infoOf = (kind: EventKind): EventKindInfo => EVENTS[kind];

  it('lets nothing of an event be read from the card, whatever it was', () => {
    for (const reading of Object.values(Reading)) {
      const texts = new Set<string>();
      for (const kind of Object.values(EventKind)) {
        for (const by of Object.values(Author)) {
          for (const grown of [0, 3]) {
            const event = land(1, {
              kind,
              by,
              at: place(1500 + 100 * kind, 20 * by),
              tick: NOW - kind * TICKS_PER_DAY,
              who: infoOf(kind).who.map(() => pid(2)),
              numbers: infoOf(kind).numbers.map(() => 9),
            });
            const card = cardAbout(event, { reading, grown });
            // How much they feel for the god is theirs to show.
            texts.add(JSON.stringify(card.lines.filter((l) => l.label !== 'Devotion')));
          }
        }
      }
      expect(texts.size).toBe(1);
      const [text = ''] = texts;
      expect(text).toContain(HIDDEN_STORY);
      expect(text).toContain(HIDDEN_TRUTH);
      expect(text).not.toMatch(/Bor|village|ago|yesterday/);
      for (const author of Object.values(AUTHORS)) expect(text).not.toContain(author);
    }
  });

  it('hides nothing where it is lifted', () => {
    const near = land(1, { at: place(-100) });
    expect(line(cardAbout(near), 'In truth')?.text).toMatch(/your doing\.\n100 m west/);
    expect(line(cardAbout(land(1, { at: null })), 'In truth')?.text).toMatch(
      /doing\.\nYesterday\.$/,
    );
  });

  it('hides what somebody does there', () => {
    const away = where(1, {
      walk: standing(at(2000, 0), NOW - 100),
      doing: { act: Act.Work, block: Block.Work, why: Need.Warmth },
    });
    const view = viewOf([person(1)], { whereabouts: [away], fog: FOG });
    expect(line(cardOf(tapped(1), view), 'Now')?.text).toBe('Out of your sight.');
    const list = openCard({ at: 'people', settlement: pid(1) }, view);
    expect(list).toMatchObject({ rows: [{ text: 'Out of your sight' }] });
  });

  it('covers the stories on the card of a settlement', () => {
    const persons = [person(1, { beliefs: [belief()] })];
    const rows = (fog: FogView | null) =>
      villageBeliefRows({ members: [pid(1)], home: HOME }, viewOf(persons, { fog }));
    expect(rows(FOG)[0]?.value).toBe(`“${HIDDEN_STORY}”\n100% see your might`);
    expect(rows(null)[0]?.value).toBe('“The land rose.” (yesterday)\n100% see your might');
  });
});

describe('a village', () => {
  it('says what it believes in shares of all who are old enough', () => {
    const persons = [
      ...[1, 2, 3].map((n) => person(n, { beliefs: [belief()] })),
      person(4, { beliefs: [belief({ reading: Reading.Chance })] }),
      person(5),
      person(6),
      person(7, { birth: NOW - 3 * TICKS_PER_YEAR }),
      // Of another village.
      person(8, { beliefs: [belief({ reading: Reading.Wrath })] }),
    ];
    const members = persons.slice(0, 7).map((p) => p.id);
    const view = viewOf(persons);
    expect(villageBeliefRows({ members, home: HOME }, view)).toEqual([
      {
        label: 'They say',
        value:
          '“The land rose.” (yesterday)\n' +
          '50% see your might, 33% have not heard of it, 17% see only chance',
      },
    ]);
    expect(villageBeliefRows({ members: [pid(5)], home: HOME }, view)[0]?.value).toMatch(/^No/);
  });

  it('names the three heaviest stories', () => {
    // By weight neither the newest nor the oldest; the days ago tell them apart.
    const metres = [160, 10, 80, 20, 40];
    const events = metres.map((m, i) =>
      land(i + 1, { numbers: [m], tick: NOW - (6 - i) * TICKS_PER_DAY }),
    );
    const beliefs = events.map((e) => belief({ event: e.id }));
    const view = viewOf([person(1, { beliefs })], { events });
    const rows = villageBeliefRows({ members: [pid(1)], home: HOME }, view);
    expect(rows.map((r) => r.label)).toEqual(['They say', '', '']);
    expect(rows.map((r) => /\((\d+) days ago\)/.exec(r.value)?.[1])).toEqual(['6', '4', '2']);
  });

  it('lists its people by family, with where they are', () => {
    const [a, b] = GROUP.houses.map((h) => h.id) as [EntityId, EntityId];
    const persons = [
      person(1, { house: b }),
      person(2, { house: a, birth: NOW - 20 * TICKS_PER_YEAR }),
      person(3, { house: a }),
    ];
    const asleep = { act: Act.Sleep, block: Block.Sleep, why: null };
    const whereabouts = [where(1), where(2, { indoors: true, doing: asleep }), where(3)];
    const list = openCard({ at: 'people', settlement: pid(1) }, viewOf(persons, { whereabouts }));
    if (list?.kind !== 'people') throw new Error('no list');
    expect(list.title).toBe('3 people');
    expect(list.rows.map((r) => r.id)).toEqual([3, 2, 1]);
    expect(list.rows[1]?.text).toBe('Asleep in the hut');
  });

  it('has shares that come to 100', () => {
    expect(percents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(percents([0, 0])).toEqual([0, 0]);
    for (let n = 1; n < 60; n++) {
      const all = percents([n, 7, 3 * n, 0, 1]);
      expect(all.reduce((x, y) => x + y, 0)).toBe(100);
    }
  });
});

describe('where something happened', () => {
  it('is told from the village', () => {
    expect(whereText(at(10, 10), HOME)).toBe('in the village');
    expect(whereText(at(0, 400), HOME)).toBe('400 m north of the village');
    expect(whereText(at(-300, -300), HOME)).toBe('400 m south-west of the village');
    expect(whereText(at(1740, 0), HOME)).toBe('1.7 km east of the village');
    expect(whereText({ x: 0, y: 0, z: -1 }, HOME)).toBe('far from the village');
  });
});

describe('prayers (M5-38)', () => {
  const dry = land(1, { kind: EventKind.DrySpell, who: [pid(1)], numbers: [2] });
  const prayed = land(2, {
    ...{ kind: EventKind.Prayed, by: Author.People, at: null, who: [pid(1), pid(1)] },
    ...{ numbers: [Need.Thirst], cause: dry.id, tick: NOW - 200 },
  });
  const she = person(1, { history: [prayed.id] });
  const he = person(2);
  const open = (person: number, event: EventId) => ({
    ...{ event, until: NOW + 5000, person: pid(person), settlement: pid(1), need: Need.Thirst },
  });
  const signs: unknown[] = [PRAYER_SIGN, WAY_SIGN, LOST_SIGN];
  const prayerOf = (scene: Scene, who = she) =>
    cardOf(tapped(who.id), viewOf([she, he], scene)).lines.find((l) => signs.includes(l.mark ?? ''))
      ?.text;
  const rain = land(3, { kind: EventKind.Rain, who: [pid(1)], numbers: [70], cause: prayed.id });

  it('the card of who prays says for what, and what would help', () => {
    expect(prayerOf({ events: [dry, prayed], prayers: [open(1, prayed.id)] })).toBe(
      'Prays to you for rain. Rain over the village (20 faith) would help.',
    );
    expect(prayerOf({ events: [dry, prayed], prayers: [open(1, prayed.id)] }, he)).toBeUndefined();
  });

  it('then what came of it, for a few days', () => {
    expect(prayerOf({ events: [dry, prayed, rain] })).toMatch(
      /^Prayed to you for rain .*, and it came\.$/,
    );
    const over = land(4, {
      ...{ kind: EventKind.PrayerUnanswered, by: Author.Nature, at: null },
      ...{ who: [pid(1), pid(1)], numbers: [Need.Thirst], cause: prayed.id },
    });
    expect(prayerOf({ events: [dry, prayed, over] })).toMatch(/, and nothing came\.$/);
    // Nobody remembers what came of it.
    expect(prayerOf({ events: [dry, prayed] })).toMatch(/^Prayed to you for rain [^,]*\.$/);
    const old = { ...prayed, tick: NOW - 4 * TICKS_PER_DAY };
    expect(prayerOf({ events: [dry, old] })).toBeUndefined();
  });

  it('the card of the village names who prays', () => {
    const rows = (prayers: CardView['prayers']) =>
      prayerRows({ id: pid(1) }, viewOf([she, he], { prayers }));
    expect(rows([])).toEqual([]);
    expect(rows([open(1, prayed.id)])[0]?.value).toBe(
      'Ana prays for rain. Rain over the village (20 faith) would help.',
    );
    expect(rows([open(1, prayed.id), open(2, eid(9))])[0]?.value).toMatch(/^Ana and Bor pray for/);
  });

  it('has a mark for each thing they ask for (M5-58)', () => {
    const markOf = (need: Plea) => {
      const e = land(2, {
        ...{ kind: EventKind.Prayed, by: Author.People, at: null, who: [pid(1), pid(1)] },
        ...{ numbers: [need], tick: NOW - 200 },
      });
      const p = { ...open(1, e.id), need };
      const { lines } = cardOf(tapped(she.id), viewOf([she, he], { events: [e], prayers: [p] }));
      return lines.find((l) => l.text.startsWith('Prays to you'))?.mark;
    };
    expect(markOf(Plea.Water)).toBe(PRAYER_SIGN);
    expect(markOf(Plea.Way)).toBe(WAY_SIGN);
    expect(markOf(Plea.Lost)).toBe(LOST_SIGN);
  });

  it('says what would open a way to the water (M5-40)', () => {
    const need = Plea.Way;
    const cut = land(1, {
      kind: EventKind.WayCut,
      by: Author.Nature,
      who: [pid(1)],
      numbers: [50],
    });
    const asks = { ...prayed, numbers: [need], cause: cut.id };
    expect(prayerOf({ events: [cut, asks], prayers: [{ ...open(1, asks.id), need }] })).toBe(
      'Prays to you for a way to the water. ' +
        'Lowering or raising the land where the path is too steep (5 faith) would help.',
    );
  });

  it('tells the player of the first prayer and of the answer, once each', () => {
    const second = { ...prayed, id: eid(4), who: [pid(2), pid(1)] };
    const view = viewOf([she, he], {
      events: [dry, prayed, second],
      prayers: [open(1, prayed.id), open(2, second.id)],
    });
    expect(prayerNotice(prayed, view)?.text).toBe(
      'Ana prays for rain. Rain over the village (20 faith) would help.',
    );
    expect(prayerNotice(second, view)).toBeNull();
    expect(prayerNotice(rain, view)?.text).toBe('Ana prayed for rain, and it came.');
    expect(prayerNotice({ ...rain, cause: dry.id }, view)).toBeNull();
    expect(prayerNotice({ ...rain, kind: EventKind.PrayerUnanswered }, view)).toBeNull();
  });
});
