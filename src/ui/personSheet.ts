/**
 * The full sheet of a person (M5-09): everything the game knows of them, in six tabs, as plain
 * text. Pure, tested; `personFlow.ts` says which tab is open and `sheetView.ts` draws it. It keeps to
 * the rules of the small card: nothing of what lies under the fog, and nothing that the game does not
 * really have. See docs/ARCHITECTURE.md, "Beliefs" ("The person sheet").
 */

import { Author, type ChronicleEvent, type EventId, EventKind, Reading } from '../shared/chronicle';
import type { SignMark } from '../shared/readingMarks';
import type { EntityId, Tick } from '../shared/types';
import { findEvent } from '../sim/chronicle';
import { TICKS_PER_YEAR, dayOf } from '../sim/clock';
import { Act, NEEDS, Need, SMALL_CHILD_AGE, ageGroup } from '../sim/daily';
import type { Whereabouts } from '../sim/movement';
import {
  BELIEFS,
  type Belief,
  type Dead,
  DeathCause,
  type Feelings,
  type Kin,
  LIKES,
  type Like,
  type Person,
  SKILL_NAMES,
  Sex,
  Skill,
  TRAITS,
  type TraitInfo,
  ageAt,
  beliefShares,
  beliefWeight,
  feelingsOf,
} from '../sim/people';
import {
  type CardView,
  SHEET_TABS,
  type SheetTab,
  type Step,
  TRAIL_ENDS,
  agoText,
  capital,
  devotionText,
  doingText,
  fullName,
  heaviestBelief,
  homeOf,
  isOutOfSight,
  prayersOf,
  sourceLine,
  toldPrayer,
  truthText,
  whereText,
} from './personCard';
import {
  HIDDEN_STORY,
  authorText,
  factParts,
  findKin,
  isEventHidden,
  pronounsOf,
  sureText,
  thinksText,
  toldText,
} from './storyText';

export interface SheetLink {
  readonly name: string;
  readonly go: Step;
}

/** One line of a tab. Every field that is there is shown, in this order. */
export interface SheetRow {
  /** On the left, in a column of its own. */
  readonly label?: string;
  /** This mark stands in place of the label. */
  readonly mark?: SignMark;
  readonly text: string;
  /** Smaller, below the text. */
  readonly note?: string;
  /** 0-1, as a bar: the fuller, the better or the more. */
  readonly level?: number;
  /** The bar is that of a need which is not to be put off. */
  readonly isLow?: true;
  /** The bare number, for developer mode. */
  readonly raw?: string;
  /** The whole line leads to somebody. */
  readonly go?: Step;
  /** It names several: a button for each. */
  readonly links?: readonly SheetLink[];
}

export interface SheetGroup {
  readonly title?: string;
  readonly rows: readonly SheetRow[];
}

export interface PersonSheet {
  readonly kind: 'sheet';
  readonly id: EntityId;
  readonly title: string;
  readonly tab: SheetTab;
  /** Those there is something to say in: of the dead not all. */
  readonly tabs: readonly SheetTab[];
  readonly groups: readonly SheetGroup[];
  /** The story it is open at. */
  readonly event: EventId | null;
}

export const TAB_NAMES: Readonly<Record<SheetTab, string>> = {
  now: 'Now',
  body: 'Body',
  mind: 'Mind',
  family: 'Family',
  faith: 'Faith',
  life: 'Life',
};

/** What is kept of the dead. */
const TABS_OF_DEAD: readonly SheetTab[] = ['family', 'life'];

export interface SheetOptions {
  /** With the bare numbers (developer mode). */
  readonly developer?: boolean;
}

/** The first of `words` whose bound is above `x`, else the last. */
const wordFor = (x: number, words: readonly (readonly [below: number, word: string])[]): string =>
  words.find(([below]) => x < below)?.[1] ?? words.at(-1)?.[1] ?? '';

const goTo = (id: EntityId): Step => ({ at: 'person', id, event: null, via: null });
const isLiving = (kin: Kin | Dead): kin is Person => !('death' in kin);

// Now

/** By `Need`: what it is about, and how it is, up to 0.4, 0.75 and 1 of what breaks their day. */
const NEED_WORDS: readonly (readonly [string, string, string, string, string])[] = [
  ['Food', 'Not hungry', 'A little hungry', 'Hungry', 'Very hungry'],
  ['Water', 'Not thirsty', 'A little thirsty', 'Thirsty', 'Very thirsty'],
  ['Sleep', 'Rested', 'A little tired', 'Tired', 'Worn out'],
  ['Warmth', 'Warm', 'A little cold', 'Cold', 'Freezing'],
  ['Company', 'Not lonely', 'Would like some company', 'Lonely', 'Very lonely'],
];

function needRows({ needs }: Whereabouts): readonly SheetRow[] {
  return Object.values(Need).map((need) => {
    const [label, ...words] = NEED_WORDS[need] as (typeof NEED_WORDS)[0];
    const { full, urgent } = NEEDS[need] as (typeof NEEDS)[0];
    const has = needs[need] ?? 0;
    const [fine, little, much, most] = words;
    const text = wordFor(has / urgent, [
      [0.4, fine],
      [0.75, little],
      [1, much],
      [Infinity, most],
    ]);
    return {
      label,
      text,
      level: 1 - has / full,
      ...(has >= urgent && { isLow: true as const }),
      raw: `${has} of ${full}, urgent from ${urgent}`,
    };
  });
}

/** There are no jobs yet (M5-06): what the hours of work are for them. */
function workText(person: Person, age: number): string {
  if (age <= SMALL_CHILD_AGE) return 'Too small to work.';
  const group = ageGroup(age);
  if (group === 'child') return 'Too young to work, but lends a hand.';
  if (group === 'elder') return 'Need not work any more, but lends a hand.';
  const { they } = pronounsOf(person);
  return `Has no trade yet. Like every adult, ${they} goes out and brings back what the village needs.`;
}

const unseenText = (person: Person): string => {
  const { they } = pronounsOf(person);
  return `You cannot see how ${they} is while ${they} is out of your sight.`;
};

const whereaboutsOf = ({ id }: Person, { whereabouts }: CardView): Whereabouts | undefined =>
  whereabouts.find((w) => w.id === id);

function nowTab(person: Person, view: CardView): readonly SheetGroup[] {
  const w = whereaboutsOf(person, view);
  const doing = { title: 'Right now', rows: [{ text: doingText(w, person, view) }] };
  const work = { title: 'Work', rows: [{ text: workText(person, ageAt(person, view.tick)) }] };
  if (!w) return [doing, work];
  const needs = {
    title: `How ${pronounsOf(person).they} is`,
    rows: isOutOfSight(w, view) ? [{ text: unseenText(person) }] : needRows(w),
  };
  // What is said of who cannot be seen must not tell that they are lost.
  return w.doing.act === Act.Astray && !isOutOfSight(w, view)
    ? [doing, needs]
    : [doing, needs, work];
}

// Body

/** By `BodyPart`. */
const PART_NAMES = [
  'Head',
  'Body',
  'Left arm',
  'Right arm',
  'Left leg',
  'Right leg',
  'Eyes',
] as const;
const EYES = 6;

const soundText = (part: number, soundness: number): string =>
  part === EYES
    ? wordFor(soundness, [
        [1, 'Blind'],
        [40, 'Hardly see anything'],
        [70, 'See badly'],
        [100, 'See a little less well than they did'],
        [Infinity, 'See well'],
      ])
    : wordFor(soundness, [
        [1, 'Lost'],
        [40, 'Badly hurt'],
        [70, 'Hurt'],
        [100, 'Nearly healed'],
        [Infinity, 'Sound'],
      ]);

function bodyTab(person: Person, view: CardView): readonly SheetGroup[] {
  const age = ageAt(person, view.tick);
  const isFemale = person.sex === Sex.Female;
  const group = ageGroup(age);
  const who = group === 'child' ? (isFemale ? 'A girl' : 'A boy') : isFemale ? 'A woman' : 'A man';
  const years = age === 0 ? 'not yet a year old' : `${age} ${age === 1 ? 'year' : 'years'} old`;
  const w = whereaboutsOf(person, view);
  if (w && isOutOfSight(w, view)) {
    return [{ rows: [{ text: `${who}, ${years}.` }, { text: unseenText(person) }] }];
  }
  const isWhole = person.body.every((x) => x >= 100);
  return [
    {
      rows: [
        { text: `${who}, ${years}. ${isWhole ? 'Healthy, without a wound.' : 'Not unhurt.'}` },
      ],
    },
    {
      title: 'From head to toe',
      rows: PART_NAMES.map((label, part) => {
        const soundness = person.body[part] ?? 100;
        const text = soundText(part, soundness);
        return { label, text, level: soundness / 100, raw: `${soundness} of 100` };
      }),
    },
  ];
}

// Mind

const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** What somebody is quick to see in what happens. */
const SEES_SOON: Readonly<Record<Exclude<Reading, typeof Reading.Ease>, string>> = {
  [Reading.Mercy]: 'your kindness',
  [Reading.Wrath]: 'your anger',
  [Reading.Wonder]: 'your might',
  [Reading.Neglect]: 'your neglect',
  [Reading.Chance]: 'mere chance',
};

/** What a trait does as the game is now: moods and trades are still to come. */
function traitNote({ effects }: TraitInfo): string | undefined {
  const said: string[] = [];
  const [soon, late]: [string[], string[]] = [[], []];
  for (const e of effects) {
    if (e.on !== 'reading') continue;
    if (e.reading !== Reading.Ease) (e.points > 0 ? soon : late).push(SEES_SOON[e.reading]);
    else said.push(e.points > 0 ? 'Glad to leave work to you.' : 'Wants to do the work, not you.');
  }
  if (soon.length > 0) said.push(`Quick to see ${listed(soon)} in what happens.`);
  if (late.length > 0) said.push(`Slow to see ${listed(late)}.`);
  for (const e of effects) {
    if (e.on === 'trust') {
      said.push(e.points > 0 ? 'Trusts what others tell.' : 'Doubts what others tell.');
    } else if (e.on === 'growth') {
      said.push(e.points > 0 ? 'Makes a story larger.' : 'Tells a story as it was.');
    }
  }
  return said.length > 0 ? said.join(' ') : undefined;
}

/** Below this a skill is not worth a line of its own. */
const SOME_SKILL = 20;

function skillRows({ skills }: Person): readonly SheetRow[] {
  const all = Object.values(Skill)
    .map((skill) => ({ name: SKILL_NAMES[skill], points: skills[skill] ?? 0 }))
    .sort((a, b) => b.points - a.points);
  const some = all.filter((s) => s.points >= SOME_SKILL);
  if (some.length === 0) return [{ text: 'Has not learned any trade yet.' }];
  return some.map(({ name, points }) => ({
    label: capital(name),
    text: wordFor(points, [
      [40, 'Some practice'],
      [60, 'Good'],
      [80, 'Very good'],
      [Infinity, 'A master'],
    ]),
    level: points / 100,
    raw: `${points} of 100`,
  }));
}

function likesRows({ likes, dislikes }: Person): readonly SheetRow[] {
  const named = (list: readonly Like[]) => capital(list.map((l) => LIKES[l].name).join(', '));
  return [
    { label: 'Likes', text: likes.length > 0 ? named(likes) : 'Nothing in particular' },
    { label: 'Dislikes', text: dislikes.length > 0 ? named(dislikes) : 'Nothing in particular' },
  ];
}

/** What they feel for `other`; the other may feel differently. */
function regardText(regard: number, other: Kin): string {
  const { them } = pronounsOf(other);
  return wordFor(regard, [
    [-70, `Hates ${them}`],
    [-40, `Bears ${them} a grudge`],
    [0, `Does not get along with ${them}`],
    [40, `Likes ${them}`],
    [70, 'A friend'],
    [Infinity, 'A close friend'],
  ]);
}

/** The feuds of their house, each with the deed it began with. */
function feudRows({ id, house }: Person, view: CardView): readonly SheetRow[] {
  const { people, chronicle } = view;
  return people.feuds
    .filter((f) => f.houses.includes(house))
    .map((feud) => {
      const other = people.houses.find((h) => h.id !== house && feud.houses.includes(h.id));
      const text = `With the house of ${other?.name ?? 'someone'}.`;
      const event = findEvent(chronicle, feud.began);
      if (!event) return { text };
      if (isEventHidden(event, view.fog)) return { text, note: HIDDEN_STORY };
      const told = eventRow(event, id, view);
      return { ...told, text: `${text} ${told.text}`, note: whenText(event.tick, view) };
    });
}

function mindTab(person: Person, view: CardView): readonly SheetGroup[] {
  const { people } = view;
  const bonds = person.bonds
    .map(({ to, regard }) => ({ other: findKin(people, to), regard }))
    .filter((b): b is { other: Person | Dead; regard: number } => b.other !== undefined)
    .sort((a, b) => Math.abs(b.regard) - Math.abs(a.regard));
  const bondRows = (list: typeof bonds) =>
    list.map(({ other, regard }) => ({
      text: fullName(other, people),
      note: `${regardText(regard, other)}${isLiving(other) ? '' : ', dead now'}`,
      raw: `${regard} of 100`,
      go: goTo(other.id),
    }));
  const friends = bondRows(bonds.filter((b) => b.regard >= 0));
  const foes = bondRows(bonds.filter((b) => b.regard < 0));
  const feuds = feudRows(person, view);
  return [
    {
      title: 'Character',
      rows:
        person.traits.length > 0
          ? person.traits.map((t) => {
              const note = traitNote(TRAITS[t]);
              return { text: capital(TRAITS[t].name), ...(note !== undefined && { note }) };
            })
          : [{ text: 'Like most people.' }],
    },
    { title: 'Likes and dislikes', rows: likesRows(person) },
    { title: 'Skills', rows: skillRows(person) },
    { title: 'Friends', rows: friends.length > 0 ? friends : [{ text: 'No close friends.' }] },
    ...(foes.length > 0 ? [{ title: 'Bad blood', rows: foes }] : []),
    ...(feuds.length > 0 ? [{ title: 'Feuds of the house', rows: feuds }] : []),
  ];
}

// Family

/** The living and the dead: what a family is made of. */
const everyone = ({ people }: Pick<CardView, 'people'>): readonly (Person | Dead)[] => [
  ...people.persons,
  ...people.dead,
];

/** Words of kin by their sex. */
const RELATIONS = {
  parent: ['Mother', 'Father'],
  grandparent: ['Grandmother', 'Grandfather'],
  partner: ['Wife', 'Husband'],
  earlier: ['Earlier wife', 'Earlier husband'],
  child: ['Daughter', 'Son'],
  sibling: ['Sister', 'Brother'],
  half: ['Half-sister', 'Half-brother'],
  grandchild: ['Granddaughter', 'Grandson'],
} as const;
type Relation = keyof typeof RELATIONS;

const relationText = (relation: Relation, { sex }: Kin): string =>
  RELATIONS[relation][sex === Sex.Female ? 0 : 1];

export interface Relative {
  readonly kin: Person | Dead;
  readonly relation: Relation;
}

/** Everyone near to them, from the parents in the records and the weddings that are remembered. */
export function relativesOf(
  person: Person | Dead,
  view: Pick<CardView, 'people' | 'chronicle'>,
): readonly Relative[] {
  const { people, chronicle } = view;
  const all = everyone(view);
  const find = (id: EntityId) => findKin(people, id);
  const as = (relation: Relation, list: readonly (Person | Dead | undefined)[]): Relative[] =>
    [...new Set(list)]
      .filter((kin) => kin !== undefined && kin.id !== person.id)
      .map((kin) => ({ kin: kin as Person | Dead, relation }))
      .sort((a, b) => a.kin.birth - b.kin.birth || a.kin.id - b.kin.id);
  const childrenOf = (id: EntityId) => all.filter((k) => k.parents.some((p) => p === id));
  const parents = person.parents.map(find);
  const children = childrenOf(person.id);
  const weddings = person.history
    .map((id) => findEvent(chronicle, id))
    .filter((e) => e?.kind === EventKind.Married)
    .flatMap((e) => e?.who ?? []);
  const others = [...weddings, ...children.flatMap((c) => c.parents)].filter(
    (id) => id !== null && id !== person.spouse,
  );
  const siblings = person.parents.flatMap(childrenOf);
  const isFull = (k: Kin) => person.parents.every((p) => k.parents.some((x) => x === p));
  return [
    ...as('partner', person.spouse === null ? [] : [find(person.spouse)]),
    ...as(
      'earlier',
      others.map((id) => find(id as EntityId)),
    ),
    ...as('child', children),
    ...as('parent', parents),
    ...as('sibling', siblings.filter(isFull)),
    ...as(
      'half',
      siblings.filter((k) => !isFull(k)),
    ),
    ...as(
      'grandparent',
      parents.flatMap((p) => (p ? p.parents.map(find) : [])),
    ),
    ...as(
      'grandchild',
      children.flatMap((c) => childrenOf(c.id)),
    ),
  ];
}

/** `34 years old`, or `died at 43`. */
function ageText(kin: Person | Dead, now: Tick): string {
  const age = ageAt(kin, isLiving(kin) ? now : kin.death);
  if (!isLiving(kin)) return age === 0 ? 'died in the first year' : `died at ${age}`;
  return age === 0 ? 'not yet a year old' : `${age} ${age === 1 ? 'year' : 'years'} old`;
}

const FAMILY_GROUPS: readonly (readonly [string, readonly Relation[]])[] = [
  ['Marriage', ['partner', 'earlier']],
  ['Children', ['child']],
  ['Parents', ['parent']],
  ['Brothers and sisters', ['sibling', 'half']],
  ['Grandparents', ['grandparent']],
  ['Grandchildren', ['grandchild']],
];

function familyTab(person: Person | Dead, view: CardView): readonly SheetGroup[] {
  const { people, tick } = view;
  const relatives = relativesOf(person, view);
  const groups = FAMILY_GROUPS.map(([title, relations]) => ({
    title,
    rows: relatives
      .filter((r) => relations.includes(r.relation))
      .map(({ kin, relation }): SheetRow => ({
        text: fullName(kin, people),
        note: `${relationText(relation, kin)}, ${ageText(kin, tick)}`,
        go: goTo(kin.id),
      })),
  }));
  const { their } = pronounsOf(person);
  const unknown = { text: `Nobody remembers ${their} parents.` };
  return groups
    .map((g) => (g.title === 'Parents' && g.rows.length === 0 ? { ...g, rows: [unknown] } : g))
    .filter((g) => g.rows.length > 0);
}

// Faith

const FEELINGS = ['love', 'fear', 'awe'] as const satisfies readonly (keyof Feelings)[];

const feelingText = (points: number): string =>
  wordFor(Math.round(points), [
    [1, 'None'],
    [20, 'A little'],
    [45, 'Some'],
    [70, 'Strong'],
    [Infinity, 'Very strong'],
  ]);

/** What a belief adds to a feeling is worth telling from here on, of 100. */
const TOLD_SHARE = 1;

/** The three feelings, each with what lies behind it: the story that adds most, or older days. */
function feelingRows(person: Person, view: CardView): readonly SheetRow[] {
  const { chronicle, tick, people, fog } = view;
  const find = (id: EventId) => findEvent(chronicle, id);
  const day = dayOf(tick);
  const felt = feelingsOf(person, find, day);
  const shares = beliefShares(person.beliefs, find, day);
  const quote = ({ event: id, grown }: Belief): string => {
    const event = find(id);
    const isHidden = !event || isEventHidden(event, fog);
    return `\u201c${isHidden ? HIDDEN_STORY : toldText(event, grown, people)}\u201d`;
  };
  return FEELINGS.map((f) => {
    let [most, least] = [-1, -1];
    const of = (i: number): number => shares[i]?.[f] ?? 0;
    for (const i of shares.keys()) {
      if (of(i) >= TOLD_SHARE && of(i) > of(most)) most = i;
      if (of(i) <= -TOLD_SHARE && of(i) < of(least)) least = i;
    }
    const settled = person.feelings[f];
    let up = person.beliefs[most];
    const down = person.beliefs[least];
    const said: string[] = [];
    // Whoever feels nothing needs no reason for it.
    const isFelt = Math.round(felt[f]) >= 1;
    if (!isFelt) up = undefined;
    if (up && of(most) >= settled) said.push(`Mostly because of this: ${quote(up)}`);
    else if (isFelt && settled >= TOLD_SHARE) {
      said.push('Mostly from earlier days.');
      if (up) said.push(`Of late also because of this: ${quote(up)}`);
    }
    if (down) said.push(`Less because of this: ${quote(down)}`);
    return {
      label: capital(f),
      text: feelingText(felt[f]),
      level: felt[f] / 100,
      raw: `${felt[f].toFixed(1)} of 100, settled ${settled.toFixed(1)}`,
      ...(said.length > 0 && { note: said.join(' ') }),
    };
  });
}

/** One belief as on the small card: the story, what they think of it, the source and the truth. */
function beliefGroup(
  belief: Belief,
  event: ChronicleEvent,
  person: Person,
  trail: number | null,
  view: CardView,
): SheetGroup {
  const hidden = isEventHidden(event, view.fog);
  const story = hidden ? HIDDEN_STORY : toldText(event, belief.grown, view.people);
  const thinks = thinksText(hidden ? null : event.kind, belief.reading);
  return {
    rows: [
      { text: `\u201c${story}\u201d` },
      {
        mark: belief.reading,
        text: `${thinks} ${sureText(belief, person, hidden)}`,
        raw: `certainty ${belief.certainty}, weight ${beliefWeight(belief, event, dayOf(view.tick)).toFixed(1)}`,
      },
      sourceLine(person, belief, trail, view),
      { label: 'In truth', text: truthText(event, view, homeOf(person.id, view)) },
    ],
  };
}

function faithTab(
  person: Person,
  { event: open, via }: Step & { at: 'person' },
  view: CardView,
): readonly SheetGroup[] {
  const { chronicle, tick } = view;
  const day = dayOf(tick);
  const { they } = pronounsOf(person);
  const prayers = prayersOf(person, view);
  const beliefs = person.beliefs
    .flatMap((belief) => {
      const event = findEvent(chronicle, belief.event);
      return event ? [{ belief, event, weight: beliefWeight(belief, event, day) }] : [];
    })
    // The one that was followed here comes first, then what weighs most with them.
    .sort(
      (a, b) =>
        Number(b.event.id === open) - Number(a.event.id === open) ||
        b.weight - a.weight ||
        b.event.id - a.event.id,
    );
  const isLostTrail = via !== null && open !== null && beliefs[0]?.event.id !== open;
  const stories: SheetGroup[] = beliefs.map(({ belief, event }) =>
    beliefGroup(belief, event, person, event.id === open ? via : null, view),
  );
  const isYoung = ageAt(person, tick) < BELIEFS.fromAge;
  const none = isYoung ? 'Too young to wonder about you.' : 'No story about you.';
  const title = `What ${they} believes`;
  const forgotten = { text: `Has forgotten the story you followed. ${TRAIL_ENDS}` };
  if (isLostTrail || stories.length === 0) {
    stories.unshift({ rows: [isLostTrail ? forgotten : { text: none }] });
  }
  return [
    {
      title: `What ${they} feels for you`,
      rows: [{ label: 'Devotion', text: devotionText(person, view) }, ...feelingRows(person, view)],
    },
    {
      title: 'Prayers for help',
      rows:
        prayers.length === 0
          ? [{ text: 'None that is remembered.' }]
          : prayers.map((own, i) => {
              const next = prayers
                .slice(0, i)
                .reverse()
                .find((p) => p.numbers[0] === own.numbers[0]);
              const { mark, text } = toldPrayer(own, person, view, next?.id ?? null);
              return { text, ...(mark !== undefined && { mark }) };
            }),
    },
    ...stories.map((g, i) => (i === 0 ? { title, ...g } : g)),
  ];
}

// Life

/** By {@link DeathCause}, after the name. */
const DIED: Readonly<Record<DeathCause, string>> = {
  [DeathCause.OldAge]: 'died of old age',
  [DeathCause.Fever]: 'died of a fever',
  [DeathCause.Childbirth]: 'died in childbirth',
  [DeathCause.Drowned]: 'drowned',
  [DeathCause.Cold]: 'froze to death',
  [DeathCause.Fall]: 'died in a fall',
  [DeathCause.Beast]: 'was killed by a wild animal',
  [DeathCause.Slain]: 'was killed',
};

const whenText = (at: Tick, { tick }: CardView): string => capital(agoText(at, tick));

/** What happened, with the way to whom it names besides `self`. */
function eventRow(event: ChronicleEvent, self: EntityId, { people }: CardView): SheetRow {
  const parts = factParts(event, people);
  const links = parts.flatMap(({ text, person }) =>
    person === undefined || person === self ? [] : [{ name: text, go: goTo(person) }],
  );
  return withLinks(parts.map((p) => p.text).join(''), links);
}

/** To one person the whole line leads, to several a button each. */
function withLinks(text: string, all: readonly SheetLink[]): SheetRow {
  const links = all.filter((l, i) => all.findIndex((m) => m.name === l.name) === i);
  const [only] = links;
  if (!only) return { text };
  return links.length === 1 ? { text, go: only.go } : { text, links };
}

function lifeTab(
  person: Person | Dead,
  { via }: Step & { at: 'person' },
  view: CardView,
): readonly SheetGroup[] {
  const { people, chronicle, fog } = view;
  const { them, their } = pronounsOf(person);
  const home = homeOf(person.id, view);
  const end = isLiving(person) ? view.tick : person.death;
  /** When, how old they were, and what else there is to say of it. */
  const noteAt = (tick: Tick, ...more: readonly (string | null)[]): string => {
    const age = ageAt(person, tick);
    // Of what is lately past the title tells the age, but not that of the dead.
    const isLong = !isLiving(person) || view.tick - tick >= TICKS_PER_YEAR;
    const old = isLong && age >= 1 && `at the age of ${age}`;
    return [whenText(tick, view), old, ...more].filter(Boolean).join(', ');
  };
  const told: { readonly tick: Tick; readonly row: SheetRow }[] = [];
  const tell = (tick: Tick, row: SheetRow): void => {
    told.push({ tick, row: { ...row, note: noteAt(tick, row.note ?? null) } });
  };

  const parents = person.parents.map((id) => findKin(people, id)).filter((p) => p !== undefined);
  if (!isLiving(person)) tell(person.death, { text: `${capital(DIED[person.cause])}.` });
  let isSomeHidden = false;
  for (const id of person.history) {
    const event = findEvent(chronicle, id);
    if (!event) continue;
    if (isEventHidden(event, fog)) {
      isSomeHidden = true;
      continue;
    }
    const row = eventRow(event, person.id, view);
    const [x, y, z] = event.at ?? [0, 0, 0];
    const where = event.at && home ? whereText({ x, y, z }, home) : undefined;
    const isYours = event.by === Author.God || event.by === Author.Mixed;
    const text = isYours ? [row.text, authorText(event)].filter(Boolean).join(' ') : row.text;
    tell(event.tick, { ...row, text, ...(where !== undefined && { note: where }) });
  }
  for (const { kin, relation } of relativesOf(person, view)) {
    const isNear = relation === 'child' || relation === 'parent';
    if (!isNear && relation !== 'partner' && relation !== 'earlier') continue;
    const name = `${capital(their)} ${relationText(isNear ? relation : 'partner', kin).toLowerCase()} ${kin.name}`;
    const go = goTo(kin.id);
    if (relation === 'child' && kin.birth <= end)
      tell(kin.birth, { text: `${name} was born.`, go });
    if (!isLiving(kin) && kin.death > person.birth && kin.death <= end) {
      tell(kin.death, { text: `${name} ${DIED[kin.cause]}.`, go });
    }
  }
  const rows = told
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => b.tick - a.tick || b.i - a.i)
    .map((x) => x.row);
  // The first thing in any life comes last, whatever else happened that day.
  const born = withLinks(
    parents.length > 0
      ? `Born to ${listed(parents.map((p) => p.name))}.`
      : `Born. Nobody remembers ${their} parents.`,
    parents.map((p) => ({ name: p.name, go: goTo(p.id) })),
  );
  rows.push({ ...born, note: whenText(person.birth, view) });
  if (isSomeHidden) rows.push({ text: 'Some of it happened out of your sight.' });
  const first: SheetGroup[] =
    isLiving(person) || via === null
      ? []
      : [{ rows: [{ text: `Nobody can ask ${them} any more about the story. ${TRAIL_ENDS}` }] }];
  return [...first, { title: 'The latest first', rows }];
}

/** The sheet of a step with a tab, or null if nobody knows them (any more). */
export function openSheet(
  step: Step & { at: 'person' },
  view: CardView,
  { developer = false }: SheetOptions = {},
): PersonSheet | null {
  const person = findKin(view.people, step.id);
  if (!person) return null;
  const living = isLiving(person);
  const tabs = living ? SHEET_TABS : TABS_OF_DEAD;
  const wanted = step.tab ?? 'now';
  const tab = tabs.includes(wanted) ? wanted : 'life';
  const groupsOf = (): readonly SheetGroup[] => {
    if (tab === 'family') return familyTab(person, view);
    if (tab === 'life' || !living) return lifeTab(person, step, view);
    if (tab === 'now') return nowTab(person, view);
    if (tab === 'body') return bodyTab(person, view);
    return tab === 'mind' ? mindTab(person, view) : faithTab(person, step, view);
  };
  const plain = (row: SheetRow): SheetRow => {
    const { raw, ...rest } = row;
    return raw === undefined ? row : rest;
  };
  const groups = groupsOf();
  return {
    kind: 'sheet',
    id: person.id,
    title: `${fullName(person, view.people)}, ${living ? ageAt(person, view.tick) : 'dead'}`,
    tab,
    tabs,
    groups: developer ? groups : groups.map((g) => ({ ...g, rows: g.rows.map(plain) })),
    event: living ? (step.event ?? heaviestBelief(person, view)?.event ?? null) : null,
  };
}
