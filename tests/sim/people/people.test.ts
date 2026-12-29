import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/shared/rng';
import { type ChronicleEvent, type EventId, EventKind } from '../../../src/shared/chronicle';
import { type EntityId, entityId } from '../../../src/shared/types';
import { EVENTS, eventInfo, packChronicle, readChronicle } from '../../../src/sim/chronicle';
import { TICKS_PER_YEAR } from '../../../src/sim/clock';
import {
  ADULT_AGE,
  DEATH_CAUSE_NAMES,
  DeathCause,
  type Dead,
  type Effect,
  FOUNDING_SIZE,
  GROUP_SIZE_LIMITS,
  type Group,
  HOUSE_NAMES,
  type Kin,
  LIKES,
  Like,
  type LikeInfo,
  MAX_MAJOR_EVENTS,
  MAX_MINOR_EVENTS,
  MOMENTS,
  NAMING_CUSTOMS,
  type People,
  type Person,
  SKILL_COUNT,
  Skill,
  TRAITS,
  Trait,
  type TraitInfo,
  ageAt,
  closeKin,
  devotion,
  generateGroup,
  isAdult,
  isFitName,
  lookAlike,
  pickName,
  readPeople,
  remember,
  type Told,
  traitsClash,
} from '../../../src/sim/people';
import { fastExpect } from '../../support/fastExpect';

const YEAR = TICKS_PER_YEAR;
/** Founding groups of many seeds and moments, a village of the largest size and one of the least. */
const TICK = 123_456;
const GROUPS: readonly (readonly [string, Group])[] = [
  ...Array.from(
    { length: 40 },
    (_, i) => [`seed ${i}`, generateGroup({ seed: i, tick: TICK })] as const,
  ),
  // Where a mother who died giving birth once took part in a feud later that year.
  ...(
    [
      [332, 112],
      [392, 112],
      [392, 122],
      [492, 112],
      [492, 122],
    ] as const
  ).map(
    ([seed, size]) =>
      [`seed ${seed} of ${size}`, generateGroup({ seed, tick: TICK, size })] as const,
  ),
  ['small', generateGroup({ seed: 'deity', tick: TICK, size: GROUP_SIZE_LIMITS[0] })],
  ['large', generateGroup({ seed: 'deity', tick: TICK, size: GROUP_SIZE_LIMITS[1] })],
];
const LARGE = (GROUPS.at(-1) as readonly [string, Group])[1];

type Anyone = Kin & { readonly death?: number };
const byId = (g: People): Map<EntityId, Anyone> =>
  new Map([...g.persons, ...g.dead].map((x) => [x.id, x]));
type GetEvent = (id: EventId) => ChronicleEvent;
const eventsOf = ({ events }: Group): GetEvent => {
  const all = new Map(events.map((e) => [e.id, e]));
  return (id) => all.get(id) as ChronicleEvent;
};
const each = (
  check: (g: People, get: (id: EntityId) => Anyone, event: GetEvent, group: Group) => void,
): void => {
  for (const [name, group] of GROUPS) {
    const all = byId(group.people);
    try {
      check(group.people, (id) => all.get(id) as Anyone, eventsOf(group), group);
    } catch (err) {
      throw new Error(`group ${name}: ${err instanceof Error ? err.message : err}`, { cause: err });
    }
  }
};

describe('registries', () => {
  const effects: [string, readonly Effect[]][] = [
    ...TRAITS.map((t): [string, readonly Effect[]] => [t.name, t.effects]),
    ...LIKES.flatMap((l): [string, readonly Effect[]][] => [
      [`likes ${l.name}`, l.liked],
      [`dislikes ${l.name}`, l.disliked],
    ]),
  ];

  it('gives every trait, like and dislike an effect that changes something', () => {
    for (const [name, list] of effects) {
      expect(list.length, name).toBeGreaterThan(0);
      for (const e of list) {
        if ('points' in e) {
          expect(Math.abs(e.points), name).toBeGreaterThan(0);
          expect(Math.abs(e.points), name).toBeLessThanOrEqual(30);
        } else {
          expect(e.factor, name).not.toBe(1);
          expect(e.factor, name).toBeGreaterThan(0.4);
          expect(e.factor, name).toBeLessThan(2.5);
        }
        if (e.on === 'mood') expect(MOMENTS, name).toContain(e.when);
      }
    }
  });

  it('does not compile an entry without an effect', () => {
    // @ts-expect-error at least one effect
    const trait: TraitInfo = { name: 'tall', effects: [] };
    // @ts-expect-error a dislike needs one too
    const like: LikeInfo = { name: 'tea', liked: LIKES[0].liked, disliked: [] };
    expect([trait, like]).toHaveLength(2);
  });

  it('has one entry per id, with names of their own', () => {
    for (const [ids, list] of [
      [Trait, TRAITS],
      [Like, LIKES],
      [EventKind, EVENTS],
      [DeathCause, DEATH_CAUSE_NAMES.map((name) => ({ name }))],
      [Skill, Array.from({ length: SKILL_COUNT }, (_, name) => ({ name }))],
    ] as const) {
      expect(Object.values(ids)).toEqual(list.map((_, i) => i));
      expect(new Set(list.map((x) => x.name)).size).toBe(list.length);
    }
  });

  it('uses every moment, so none is there for nothing', () => {
    const used = new Set(
      effects.flatMap(([, l]) => l.map((e) => (e.on === 'mood' ? e.when : null))),
    );
    expect(MOMENTS.filter((m) => !used.has(m))).toEqual([]);
  });

  it('names opposites in both directions', () => {
    TRAITS.forEach((info: TraitInfo, i) => {
      if (info.opposite === undefined) return;
      expect(traitsClash(info.opposite, i as Trait), info.name).toBe(true);
      expect(info.opposite).not.toBe(i);
    });
  });
});

describe('history', () => {
  const told = (tick: number, kind: EventKind = EventKind.Befriended): Told => ({
    tick,
    kind,
    numbers: [],
  });
  const add = (history: readonly Told[], event: Told) => remember(history, event, (e) => e);

  it('keeps major facts and drops the oldest minor ones past the cap', () => {
    let history: readonly Told[] = [];
    for (let t = 0; t < 40; t++) {
      history = add(history, told(t, t % 4 === 0 ? EventKind.Slew : EventKind.Quarrelled));
    }
    const major = history.filter((f) => EVENTS[f.kind].major);
    const minor = history.filter((f) => !EVENTS[f.kind].major);
    expect(major).toHaveLength(10);
    expect(minor).toHaveLength(MAX_MINOR_EVENTS);
    expect(minor[0]?.tick).toBe(25);
    expect(minor.at(-1)?.tick).toBe(39);
  });

  it('stays in order of time', () => {
    const history = [5, 1, 9, 3].reduce<readonly Told[]>((h, t) => add(h, told(t)), []);
    expect(history.map((f) => f.tick)).toEqual([1, 3, 5, 9]);
  });

  it('gives up the lightest major events of a very long life, of equal ones the oldest', () => {
    const { Slew, TakenIn, Jilted } = EventKind;
    let history: readonly Told[] = [];
    for (let t = 0; t < MAX_MAJOR_EVENTS; t++) {
      history = add(history, told(t, t === 9 ? TakenIn : t === 20 ? Jilted : Slew));
    }
    expect(history).toHaveLength(MAX_MAJOR_EVENTS);
    history = add(history, told(100, Slew));
    expect(history.map((e) => e.tick)).not.toContain(9);
    history = add(history, told(101, Slew));
    expect(history.map((e) => e.tick)).not.toContain(20);
    history = add(history, told(102, Slew));
    expect(history).toHaveLength(MAX_MAJOR_EVENTS);
    expect(history[0]?.tick).toBe(1);
    // A new one that is lighter than all the rest is not kept at all.
    expect(add(history, told(103, TakenIn))).toEqual(history);
  });
});

describe('kinship', () => {
  // 1+2 -> 3, 4; 3+5 -> 6; 4+7 -> 8; 6+9 -> 10; 8+11 -> 12
  const parents: Record<number, [number, number]> = {
    3: [1, 2],
    4: [1, 2],
    6: [3, 5],
    8: [4, 7],
    10: [6, 9],
    12: [8, 11],
  };
  const near = (a: number, b: number): boolean =>
    closeKin(entityId(a), entityId(b), (id) => ({
      id,
      parents: (parents[id] ?? []) as unknown as Kin['parents'],
    }));

  it('covers ancestors, siblings, uncles and first cousins, not further', () => {
    for (const [a, b] of [
      [3, 1],
      [6, 1],
      [3, 4],
      [6, 4],
      [6, 8],
    ] as const) {
      expect(near(a, b), `${a}-${b}`).toBe(true);
      expect(near(b, a), `${b}-${a}`).toBe(true);
    }
    expect(near(10, 12)).toBe(false);
    expect(near(3, 5)).toBe(false);
  });
});

describe('age and devotion', () => {
  it('ages one year per game year, also from before tick 0', () => {
    const p = { birth: -20 * YEAR };
    expect(ageAt(p, 0)).toBe(20);
    expect(ageAt(p, YEAR - 1)).toBe(20);
    expect(ageAt(p, YEAR)).toBe(21);
    expect(isAdult({ birth: 0 }, ADULT_AGE * YEAR - 1)).toBe(false);
    expect(isAdult({ birth: 0 }, ADULT_AGE * YEAR)).toBe(true);
  });

  it('derives devotion from the feelings', () => {
    expect(devotion({ love: 0, fear: 0, awe: 0 })).toBe(0);
    expect(devotion({ love: 100, fear: 0, awe: 0 })).toBe(100);
    const one = devotion({ love: 40, fear: 0, awe: 0 });
    expect(devotion({ love: 40, fear: 30, awe: 0 })).toBeGreaterThan(one);
  });
});

describe('names', () => {
  it('sees which names look alike', () => {
    expect(lookAlike('Taren', 'Tarin')).toBe(true);
    expect(lookAlike('Taren', 'Tarena')).toBe(true);
    expect(lookAlike('Taren', 'Taren')).toBe(true);
    expect(lookAlike('Taren', 'Tomin')).toBe(false);
    expect(lookAlike('Ana', 'Anana')).toBe(false);
  });

  it.each(NAMING_CUSTOMS)('never runs out in the $name custom', (custom) => {
    const taken = new Set<string>();
    const rng = createRng(1);
    for (let i = 0; i < 400; i++) pickName(rng, custom, (i % 2) as 0 | 1, taken);
    expect(taken.size).toBe(400);
    expect(Math.max(...[...taken].map((n) => n.length))).toBeLessThanOrEqual(16);
  });
});

describe('fit names', () => {
  // Plain words, apart from the patterns in the code: those in the first list anywhere in a name,
  // those in the second as the whole name or its beginning.
  const ANYWHERE =
    'penis vagin vulva semen sperm anus anal homo fagg nazi kike nigg niger nigar neger negro coon ' +
    'cunt cock kock shit fuck fuk dick dik piss pisse porn slut whor bitch wank boob bugger turd rape ' +
    'moron idiot retard trann chink jude judia yid heeb gook spic paki kanak hure hora fotz fick arsch ' +
    'hoden nutte muschi pimmel puta puto pute polla culo kulo kula cojon marica marika maricon mamad ' +
    'merde merda conna couill encul salop pede pedo foder foda foll chulo sudak kurva suka hitler ' +
    'stalin satan devil allah jesus koran hamas vomi gonad gonor sodom sadis labia chocho';
  const BEGINNING = 'fag jig hell kill thug suck pen pis pedi rapi cum kum jiz tit nob bum';

  it('forms no rude name or slur, whichever syllables come together', () => {
    const names: string[] = [];
    for (const { onsets, vowels, links, ends } of NAMING_CUSTOMS) {
      const middles = vowels.flatMap((v) => links.map((l) => v + l));
      const stems = onsets.flatMap((o) => middles.map((m) => o + m));
      for (const end of ends.flat()) {
        for (const stem of stems) {
          names.push(stem + end);
          for (const middle of middles) names.push(stem + middle + end);
        }
      }
    }
    const fit = names.filter(isFitName);
    expect(fit.length).toBeGreaterThan(0.75 * names.length);
    const text = fit.join('\n');
    const anywhere = new RegExp(`.*(${ANYWHERE.split(' ').join('|')}).*`, 'gi');
    expect(text.match(anywhere) ?? []).toEqual([]);
    const beginning = new RegExp(`^(${BEGINNING.split(' ').join('|')})(is|us|ys|[aeiou])?$`, 'gim');
    expect(text.match(beginning) ?? []).toEqual([]);
  });

  it('keeps the names of houses and most common names', () => {
    for (const name of [...HOUSE_NAMES, 'Brenna', 'Torvald', 'Danika', 'Selan']) {
      expect(isFitName(name), name).toBe(true);
    }
  });
});

describe('generateGroup', () => {
  it('is the same for the same seed and different for another', () => {
    const again = generateGroup({ seed: 0, tick: TICK });
    expect(again).toEqual(GROUPS[0]?.[1]);
    expect(generateGroup({ seed: 1, tick: TICK })).not.toEqual(again);
  });

  it('makes the size asked for, else a founding group', () => {
    each((g) => {
      expect(g.persons.length).toBeGreaterThanOrEqual(GROUP_SIZE_LIMITS[0]);
    });
    for (const [, g] of GROUPS.slice(0, 40)) {
      expect(g.people.persons.length).toBeGreaterThanOrEqual(FOUNDING_SIZE[0]);
      expect(g.people.persons.length).toBeLessThanOrEqual(FOUNDING_SIZE[1]);
    }
    expect(LARGE.people.persons).toHaveLength(150);
    expect(() => generateGroup({ seed: 1, tick: 0, size: 5 })).toThrow(RangeError);
    expect(() => generateGroup({ seed: 1, tick: 0.5 })).toThrow(RangeError);
  });

  it('makes records that pass their own check, before and after storage', () => {
    each((g, _get, _event, { events }) => {
      const past = { nextId: (events.length + 1) as EventId, events };
      expect(readPeople(JSON.parse(JSON.stringify(g)), TICK, past)).toEqual(g);
      expect(readPeople(structuredClone(g), TICK, past)).toEqual(g);
      expect(readChronicle(structuredClone(packChronicle(past)), TICK)).toEqual(past);
    });
  });

  it('has children, grown-ups and a few elders in several houses', () => {
    each((g) => {
      const ages = g.persons.map((x) => ageAt(x, TICK));
      const share = (of: (age: number) => boolean) => ages.filter(of).length / ages.length;
      expect(share((a) => a < ADULT_AGE)).toBeGreaterThanOrEqual(0.2);
      expect(share((a) => a < ADULT_AGE)).toBeLessThanOrEqual(0.5);
      expect(share((a) => a >= 60)).toBeLessThanOrEqual(0.2);
      expect(Math.max(...ages)).toBeLessThan(105);
      const women = g.persons.filter((x) => x.sex === 0).length / ages.length;
      expect(women).toBeGreaterThan(0.2);
      expect(women).toBeLessThan(0.8);
      expect(new Set(g.persons.map((x) => x.house)).size).toBeGreaterThan(1);
    });
  });

  it('gives everyone parents of a fitting age who were alive', () => {
    each((g, get) => {
      for (const x of byId(g).values()) {
        if (x.parents.length === 0) continue;
        const [mother, father] = x.parents.map(get) as [Anyone, Anyone];
        expect([mother.sex, father.sex]).toEqual([0, 1]);
        for (const p of [mother, father]) {
          expect(x.birth - p.birth).toBeGreaterThanOrEqual(18 * YEAR);
          expect(p.death ?? Infinity).toBeGreaterThanOrEqual(x.birth);
        }
        expect(x.birth - mother.birth).toBeLessThanOrEqual(43 * YEAR);
        expect(closeKin(mother.id, father.id, (id) => get(id))).toBe(false);
      }
    });
  });

  it('knows ancestors: most grown-ups have parents, many grandparents', () => {
    each((g, get) => {
      const known = g.persons.filter((x) => x.parents.length === 2);
      expect(known.length / g.persons.length).toBeGreaterThan(0.6);
      expect(known.some((x) => x.parents.some((id) => get(id).parents.length === 2))).toBe(true);
    });
  });

  it('spaces the children of a mother', () => {
    each((g) => {
      const last = new Map<number, number>();
      for (const x of [...byId(g).values()].sort((a, b) => a.birth - b.birth)) {
        const mother = x.parents[0];
        if (mother === undefined) continue;
        expect(x.birth - (last.get(mother) ?? -Infinity)).toBeGreaterThan(YEAR);
        last.set(mother, x.birth);
      }
    });
  });

  it('marries grown-ups to each other, never close kin, never across a feud', () => {
    each((g, get, event) => {
      for (const x of g.persons) {
        if (x.spouse === null) continue;
        const spouse = get(x.spouse);
        expect(spouse.spouse).toBe(x.id);
        expect(closeKin(x.id, spouse.id, (id) => get(id))).toBe(false);
        const wedding = x.history
          .map(event)
          .find((f) => f.kind === EventKind.Married && f.who.includes(spouse.id)) as ChronicleEvent;
        // One event, not a copy for each.
        expect(spouse.history).toContain(wedding.id);
        for (const y of [x, spouse]) expect(ageAt(y, wedding.tick)).toBeGreaterThanOrEqual(18);
        if (spouse.death === undefined) expect(spouse.house).toBe(x.house);
      }
    });
  });

  it('has a feud whose deed both sides know, and grudges from it', () => {
    let grudges = 0;
    each((g, get, event) => {
      expect(g.feuds.length).toBeGreaterThan(0);
      for (const { houses, began: id } of g.feuds) {
        const began = event(id);
        expect(eventInfo(began.kind).startsFeud).toBe(true);
        for (const one of began.who) {
          const x = get(one as EntityId);
          expect(x.history).toContain(began.id);
          expect(ageAt(x, began.tick)).toBeGreaterThanOrEqual(ADULT_AGE);
        }
        if (began.kind === EventKind.Slew) {
          const victim = get(began.who[1] as EntityId) as Dead;
          expect([victim.death, victim.cause]).toEqual([began.tick, DeathCause.Slain]);
        }
        for (const h of houses) expect(g.persons.some((x) => x.house === h)).toBe(true);
        for (const x of g.persons.filter((y) => houses.includes(y.house))) {
          for (const b of x.bonds) {
            const other = get(b.to).house;
            if (other !== x.house && houses.includes(other) && b.regard < 0) grudges++;
          }
        }
      }
    });
    expect(grudges).toBeGreaterThan(5 * GROUPS.length);
  });

  it('leaves the wronged with a grudge against who did it', () => {
    let both = 0;
    // In seed 1091 they were friends.
    for (const group of [...GROUPS.map((x) => x[1]), generateGroup({ seed: 1091, tick: TICK })]) {
      const g = group.people;
      const event = eventsOf(group);
      for (const { began } of g.feuds) {
        const [doer, wronged] = event(began).who.map((id) => g.persons.find((x) => x.id === id));
        if (!doer || !wronged) continue;
        both++;
        const regard = (a: Person, b: Person) => a.bonds.find((x) => x.to === b.id)?.regard;
        expect(regard(wronged, doer)).toBeLessThanOrEqual(-60);
        expect(regard(doer, wronged)).toBeLessThan(0);
      }
    }
    expect(both).toBeGreaterThan(5);
  });

  it('mourns for a year before marrying again', () => {
    each((g, get, event) => {
      for (const x of byId(g).values()) {
        const weddings = x.history.map(event).filter((f) => f.kind === EventKind.Married);
        weddings.slice(1).forEach((f, i) => {
          const late = get(weddings[i]?.who.find((id) => id !== x.id) as EntityId);
          expect(f.tick - (late.death ?? Infinity)).toBeGreaterThanOrEqual(YEAR);
        });
      }
    });
  });

  it('gives nobody a liking that goes against their traits', () => {
    each((g) => {
      for (const x of g.persons) {
        if (!x.traits.includes(Trait.Timid)) continue;
        expect(x.likes).not.toContain(Like.Storms);
        expect(x.likes).not.toContain(Like.Hunting);
      }
    });
  });

  it('lets everyone only take part in what they lived to see', () => {
    each((g, get, event) => {
      for (const x of byId(g).values()) {
        for (const f of x.history.map(event)) {
          expect(f.who).toContain(x.id);
          expect(f.tick).toBeLessThanOrEqual(TICK);
          for (const id of f.who) {
            const y = get(id as EntityId);
            fastExpect(ageAt(y, f.tick)).toBeGreaterThanOrEqual(3);
            fastExpect(y.death ?? Infinity).toBeGreaterThanOrEqual(f.tick);
          }
        }
      }
    });
  });

  it('gives names that nobody shares or mistakes', () => {
    each((g) => {
      const names = [...byId(g).values()].map((x) => x.name);
      expect(new Set(names).size).toBe(names.length);
      expect(new Set(g.houses.map((h) => h.name)).size).toBe(g.houses.length);
      names.forEach((a, i) =>
        names.slice(i + 1).forEach((b) => fastExpect(lookAlike(a, b), `${a}, ${b}`).toBe(false)),
      );
    });
  });

  it('starts everyone healthy, with skills that come with age', () => {
    each((g) => {
      for (const x of g.persons) {
        expect(x.body).toEqual([100, 100, 100, 100, 100, 100, 100]);
        expect(x.traits.length).toBeGreaterThan(0);
        expect(x.likes.length).toBeGreaterThan(0);
        const best = Math.max(...x.skills);
        const age = ageAt(x, TICK);
        if (age <= 6) expect(best).toBe(0);
        else if (age < 12) expect(best).toBeLessThan(45);
        else if (age >= 30) expect(best).toBeGreaterThanOrEqual(20);
      }
    });
  });

  it('believes in the god as told: a founding group firmly, a village of doubters not', () => {
    const mean = (g: People): number => {
      const adults = g.persons.filter((x) => isAdult(x, TICK));
      return adults.reduce((sum, x) => sum + devotion(x.feelings), 0) / adults.length;
    };
    each((g) => expect(mean(g)).toBeGreaterThan(62));
    const none = [0, 5] as const;
    const village = generateGroup({
      seed: 3,
      tick: TICK,
      feelings: { love: none, fear: none, awe: none },
    }).people;
    expect(mean(village)).toBeLessThan(15);
    // Nothing else about them changes.
    expect(village.persons.map((x) => x.name)).toEqual(
      generateGroup({ seed: 3, tick: TICK }).people.persons.map((x) => x.name),
    );
  });

  it('has a past that people of it lived through, each event once and in order of time', () => {
    each((g, get, _event, { events }) => {
      expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
      const known = new Set([
        ...[...byId(g).values()].flatMap((x) => x.history),
        ...g.feuds.map((f) => f.began),
      ]);
      expect([...known].sort((a, b) => a - b)).toEqual(events.map((e) => e.id));
      const told = new Set(events.map((e) => JSON.stringify([e.tick, e.kind, e.who, e.numbers])));
      expect(told.size).toBe(events.length);
      events.forEach((e, i) => {
        fastExpect(e.tick).toBeGreaterThanOrEqual(events[i - 1]?.tick ?? -Infinity);
        for (const id of e.who) fastExpect(get(id as EntityId) !== undefined).toBe(true);
      });
    });
  });

  it('stays small enough to save', () => {
    const perPerson = JSON.stringify(LARGE.people.persons).length / LARGE.people.persons.length;
    expect(perPerson).toBeLessThan(600);
    expect(JSON.stringify(LARGE).length).toBeLessThan(130_000);
  });
});

it('has no more doubting grown-ups than asked for, and is the same group where there are fewer', () => {
  let others = 0;
  for (let seed = 0; seed < 40; seed++) {
    const free = generateGroup({ seed, tick: TICK });
    const some = generateGroup({ seed, tick: TICK, mostDoubting: 0.2 });
    const share = ({ people }: typeof free): number => {
      const grown = people.persons.filter((p) => isAdult(p, TICK));
      return grown.filter((p) => p.traits.includes(Trait.Doubting)).length / grown.length;
    };
    expect(share(some)).toBeLessThanOrEqual(0.2);
    if (share(free) > 0.2) others++;
    else expect(some).toEqual(free);
  }
  expect(others).toBeGreaterThan(0);
});
