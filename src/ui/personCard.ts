/**
 * The small card of a person (M5-35), that of the dead, the list of a settlement's people and what
 * a village believes, as plain text. Pure, tested; `personFlow.ts` says which one is open and
 * `personPanel.ts` shows it. Nothing here may tell what lies under the fog. See
 * docs/ARCHITECTURE.md, "Beliefs".
 */

import { type ChronicleEvent, type EventId, EventKind } from '../shared/chronicle';
import { localPlane } from '../shared/localPlane';
import { PRAYER_SIGN, type SignMark } from '../shared/readingMarks';
import { type EntityId, type SurfacePoint, type Tick, assertNever } from '../shared/types';
import { isAnswerTo } from '../sim/beliefs';
import { findEvent } from '../sim/chronicle';
import { TICKS_PER_DAY, TICKS_PER_YEAR, dayOf } from '../sim/clock';
import {
  ACTS,
  Act,
  Block,
  type Doing,
  NEEDS,
  Need,
  Plea,
  SMALL_CHILD_AGE,
  ageGroup,
} from '../sim/daily';
import { isRevealedIn } from '../sim/fog';
import {
  arrivalTick,
  createWalkPose,
  isIndoors,
  metresBetween,
  walkPose,
  type Whereabouts,
} from '../sim/movement';
import {
  BELIEFS,
  type Belief,
  DEATH_CAUSE_NAMES,
  type Dead,
  type Kin,
  type People,
  type Person,
  ageAt,
  beliefWeight,
  devotion,
  feelingsOf,
} from '../sim/people';
import type { Settlement } from '../sim/settlements';
import type { SimView } from '../sim/sim';
import { prayedFor } from '../sim/worship';
import type { InspectorRow } from './inspectorFormat';
import { POWERS } from './powers';
import type { SaveNotice } from './saveText';
import {
  ASKS_FOR,
  HIDDEN_STORY,
  HIDDEN_TRUTH,
  SEES,
  authorText,
  factText,
  findKin,
  isEventHidden,
  pronounsOf,
  sureText,
  thinksText,
  toldText,
} from './storyText';

/** What the cards read. */
export type CardView = Pick<
  SimView,
  'people' | 'chronicle' | 'whereabouts' | 'settlements' | 'fog' | 'tick' | 'prayers'
> &
  Partial<Pick<SimView, 'held' | 'favourites'>>;

/** What can be open. */
export type Step =
  | {
      readonly at: 'person';
      readonly id: EntityId;
      /** The story to show; null: the one that weighs most with them. */
      readonly event: EventId | null;
      /**
       * `Belief.hops` of whoever was told by them, if the player followed a story here. It goes on
       * only while this falls, as in `chainOf`.
       */
      readonly via: number | null;
      /** The full sheet is open at this tab (M5-09); left out: the small card. */
      readonly tab?: SheetTab;
    }
  | { readonly at: 'people'; readonly settlement: EntityId }
  /** Whom the player has marked (M5-09). */
  | { readonly at: 'favourites' };

/** The tabs of the full sheet (M5-09), in this order. */
export const SHEET_TABS = ['now', 'body', 'mind', 'family', 'faith', 'life'] as const;
export type SheetTab = (typeof SHEET_TABS)[number];

export interface CardLine {
  readonly label: string;
  /** Lines are parted by `\n`. */
  readonly text: string;
  /** This mark stands in place of the label. */
  readonly mark?: SignMark;
  /** Leads on to somebody. */
  readonly go?: Step;
}

export interface PersonCard {
  readonly kind: 'person';
  readonly title: string;
  readonly lines: readonly CardLine[];
  /** The story shown. */
  readonly event: EventId | null;
}

export interface PeopleCard {
  readonly kind: 'people';
  readonly title: string;
  /** In place of the rows, if there are none. */
  readonly empty?: string;
  /** The list belongs to a place whose card opens again on the way back. */
  readonly hasPlace: boolean;
  readonly rows: readonly {
    readonly id: EntityId;
    readonly name: string;
    readonly text: string;
    readonly isFavourite: boolean;
  }[];
}

export type OpenCard = PersonCard | PeopleCard;

export const TRAIL_ENDS = 'The trail ends here.';

export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** `Oda Heron`: a house is the family name. */
export function fullName({ name, house }: Kin, { houses }: Pick<People, 'houses'>): string {
  const family = houses.find((h) => h.id === house)?.name;
  return family ? `${name} ${family}` : name;
}

/** On the way to it; when they are there, `ACTS[act].name` says it. */
const GOING: Readonly<Record<Act, string>> = {
  [Act.Stroll]: 'taking a walk',
  [Act.ByFire]: 'going to the fire',
  [Act.Eat]: 'going to the store to eat',
  [Act.Drink]: 'going to the store to drink',
  [Act.Sleep]: 'going to bed',
  [Act.Work]: 'going out to work',
  [Act.Haul]: 'bringing something to the store',
  [Act.Worship]: 'going to pray',
  [Act.Shelter]: 'going to the hut for shelter',
  [Act.Visit]: 'going to your effigy to pray',
  [Act.Astray]: 'lost, and looking for the way home',
};

/**
 * Why, when no need breaks their day: what they eat or drink for, else the hour. Work is for the
 * grown, though the others lend a hand, and prayer not for the smallest.
 */
function hourText({ act, block }: Doing, age: number): string {
  if (act === Act.Eat || act === Act.Drink) {
    return `of ${NEEDS[act === Act.Eat ? Need.Hunger : Need.Thirst]?.name ?? ''}`;
  }
  if (act === Act.Shelter) return 'it is no weather to be out in';
  const group = ageGroup(age);
  switch (block) {
    case Block.Sleep:
      return act === Act.Sleep ? 'it is time to sleep' : 'there is no way to bed yet';
    case Block.Free:
      return 'it is a free hour';
    case Block.Worship:
      if (act === Act.Worship) return 'it is the hour of prayer';
      // The others of a village that does not believe (M5-40).
      if (act === Act.Visit) return 'nobody else believes in you yet';
      return age <= SMALL_CHILD_AGE
        ? 'the smallest need not pray'
        : 'there is no way to the prayer';
    case Block.Work:
      if (group !== 'adult') {
        const who = group === 'child' ? 'children' : 'the old';
        return act === Act.Haul ? `${who} lend a hand` : `${who} need not work`;
      }
      return act === Act.Work || act === Act.Haul
        ? 'it is time to work'
        : 'there is no work just now';
    default:
      return assertNever(block);
  }
}

const pose = createWalkPose();

export function isOutOfSight(w: Whereabouts, { fog, tick }: CardView): boolean {
  const { x, y, z } = walkPose(w.walk, tick, pose);
  return !isRevealedIn(fog, x, y, z);
}

const isInHand = ({ id }: Whereabouts, { held }: CardView): boolean =>
  held?.kind === 'person' && held.person === id;

/** What they do: `going to the fire`; for a list also where they are out of reach. */
function actText(w: Whereabouts | undefined, view: CardView): string {
  if (!w) return 'looking for a place to live';
  if (isOutOfSight(w, view)) return 'out of your sight';
  const { act } = w.doing;
  if (isInHand(w, view)) return 'in your hand';
  if (view.tick < arrivalTick(w.walk)) return GOING[act];
  const there = ACTS[act]?.name ?? '';
  return isIndoors(w, view.tick) ? `${there} in the hut` : there;
}

/** `By the fire, because of cold.` */
export function doingText(
  w: Whereabouts | undefined,
  person: Pick<Person, 'birth'>,
  view: CardView,
): string {
  const text = capital(actText(w, view));
  // Nobody chose to be lost, or in the hand of a god.
  const isChosen = w?.doing.act !== Act.Astray && !(w && isInHand(w, view));
  if (!w || !isChosen || isOutOfSight(w, view)) return `${text}.`;
  const { why } = w.doing;
  if (why !== null) return `${text}, because of ${NEEDS[why]?.name ?? ''}.`;
  return `${text}, because ${hourText(w.doing, ageAt(person, view.tick))}.`;
}

/** `64 of 100, mostly awe`. */
export function devotionText(person: Person, { chronicle, tick }: CardView): string {
  // Of this one only: `SimView.feelings` works out everyone's.
  const felt = feelingsOf(person, (id) => findEvent(chronicle, id), dayOf(tick));
  const points = Math.round(devotion(felt));
  if (points === 0) return 'None';
  const strongest = (['love', 'fear', 'awe'] as const).reduce((a, b) =>
    felt[b] > felt[a] ? b : a,
  );
  return `${points} of 100, mostly ${strongest}`;
}

/** The belief that weighs most with them today; of equals the newer event. */
export function heaviestBelief(
  { beliefs }: Pick<Person, 'beliefs'>,
  { chronicle, tick }: Pick<CardView, 'chronicle' | 'tick'>,
): Belief | null {
  const day = dayOf(tick);
  let heaviest: Belief | null = null;
  let most = -1;
  for (const belief of beliefs) {
    const event = findEvent(chronicle, belief.event);
    if (!event) continue;
    const weight = beliefWeight(belief, event, day);
    if (weight < most || (weight === most && belief.event < (heaviest?.event ?? 0))) continue;
    most = weight;
    heaviest = belief;
  }
  return heaviest;
}

/**
 * Days by the calendar, but years as they passed, like ages: who is 33 was born 33 years ago.
 */
export function agoText(then: Tick, now: Tick): string {
  const years = Math.floor((now - then) / TICKS_PER_YEAR);
  if (years >= 1) return years === 1 ? 'a year ago' : `${years} years ago`;
  const days = dayOf(now) - dayOf(then);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

const WINDS = [
  'east',
  'north-east',
  'north',
  'north-west',
  'west',
  'south-west',
  'south',
  'south-east',
] as const;
/** Nearer than this (metres) it was at their home; farther than the other a direction says little. */
const AT_HOME_M = 60;
const FAR_M = 5000;

/** `700 m north-west of the village`. */
export function whereText(at: SurfacePoint, home: SurfacePoint): string {
  const metres = metresBetween(at, home);
  if (metres < AT_HOME_M) return 'in the village';
  if (metres > FAR_M) return 'far from the village';
  const out: [number, number] = [0, 0];
  localPlane(home).locate(at, out);
  const eighth = Math.round((4 * Math.atan2(out[1], out[0])) / Math.PI);
  const near = metres < 1000;
  const far = near
    ? `${Math.max(50, 50 * Math.round(metres / 50))} m`
    : `${(metres / 1000).toFixed(1)} km`;
  return `${far} ${WINDS[(eighth + 8) % 8] ?? ''} of the village`;
}

export const homeOf = (id: EntityId, { settlements }: CardView): SurfacePoint | null =>
  settlements.find((s) => s.members.includes(id))?.home ?? null;

/** What truly happened, who did it, where and when; or that it is under the fog. */
export function truthText(
  event: ChronicleEvent,
  view: CardView,
  home: SurfacePoint | null,
): string {
  if (isEventHidden(event, view.fog)) return HIDDEN_TRUTH;
  const { at } = event;
  const where = at && home ? whereText({ x: at[0], y: at[1], z: at[2] }, home) : null;
  const when = agoText(event.tick, view.tick);
  const place = capital([where, when].filter((x) => x !== null).join(', '));
  const cause = event.cause === null ? undefined : findEvent(view.chronicle, event.cause);
  const asked =
    cause?.kind === EventKind.Prayed && event.kind !== EventKind.PrayerUnanswered
      ? `${findKin(view.people, cause.who[0] as EntityId)?.name ?? 'Someone'} had prayed for it.`
      : null;
  const facts = [factText(event, view.people), asked, authorText(event)];
  return `${facts.filter((x) => x !== null).join(' ')}\n${place}.`;
}

/** What the god can do about it. */
const HELP: Readonly<Record<Plea, string>> = {
  [Plea.Water]: 'Rain over the village',
  [Plea.Way]: 'Lowering or raising the land where the path is too steep',
  [Plea.Lost]: 'Your hand can carry them home',
  [Plea.Wood]: 'Your hand can set down a tree at their store',
};

/** The power that would answer a prayer and its price: `Rain over the village (20 faith) would help.` */
function helpText(need: Plea): string {
  // The hand itself needs no power and no faith.
  if (prayedFor(need)?.miracles.length === 0) return ` ${HELP[need]}.`;
  const power = POWERS.find((p) => p.id === prayedFor(need)?.miracles[0]);
  // No miracle costs what an effigy does.
  const cost = power?.cost?.({ effigyCost: 0 });
  return power ? ` ${HELP[need]} (${cost} faith) would help.` : '';
}

/** How long a prayer is spoken of on the card of whoever said it. */
const PRAYER_TOLD_TICKS = 3 * TICKS_PER_DAY;

/**
 * What to tell the player of an event about prayers; null: nothing. Of several who pray at a time the
 * first is told, and an answer once for all of them.
 */
export function prayerNotice(
  event: ChronicleEvent,
  { chronicle, people, prayers }: Pick<CardView, 'chronicle' | 'people' | 'prayers'>,
): SaveNotice | null {
  const nameOf = ({ who }: ChronicleEvent): string =>
    findKin(people, who[0] as EntityId)?.name ?? 'Someone';
  const wordFor = ({ numbers }: ChronicleEvent): string => ASKS_FOR[numbers[0] as Plea] ?? 'help';
  if (event.kind === EventKind.Prayed) {
    const need = event.numbers[0] as Plea;
    const isFirst = !prayers.some(
      (p) => p.event < event.id && p.settlement === event.who[1] && p.need === need,
    );
    const text = `${nameOf(event)} prays for ${wordFor(event)}.${helpText(need)}`;
    return isFirst ? { text, reload: false } : null;
  }
  if (event.kind === EventKind.FoundHome) {
    // Also when whoever prayed for it has given up. It was not the god who answered.
    const name = findKin(people, event.who[1] as EntityId)?.name ?? 'Someone';
    return { text: `${name} was lost and has found the way home.`, reload: false };
  }
  const cause = event.cause === null ? undefined : findEvent(chronicle, event.cause);
  if (cause?.kind !== EventKind.Prayed || event.kind === EventKind.PrayerUnanswered) return null;
  const text = `${nameOf(cause)} prayed for ${wordFor(cause)}, and it came.`;
  return { text, reload: false };
}

/** What they have prayed for, as far as it is remembered, the latest first. */
export function prayersOf(
  person: Pick<Person, 'id' | 'history'>,
  { chronicle }: Pick<CardView, 'chronicle'>,
): readonly ChronicleEvent[] {
  return [...person.history]
    .reverse()
    .map((id) => findEvent(chronicle, id))
    .filter((e) => e !== undefined)
    .filter((e) => e.kind === EventKind.Prayed && e.who[0] === person.id);
}

/** What somebody prays for, or what came of their last prayer; null: nothing of late (M5-38). */
function prayerLine(person: Person, view: CardView): CardLine | null {
  const [own] = prayersOf(person, view);
  return own && view.tick - own.tick <= PRAYER_TOLD_TICKS ? toldPrayer(own, person, view) : null;
}

/** One of `prayersOf`: what for, and what would help or what came of it. */
export function toldPrayer(
  own: ChronicleEvent,
  person: Person,
  { chronicle, prayers, tick }: CardView,
  /** Their next prayer for the same: what came after it answered that one. */
  next: EventId | null = null,
): CardLine {
  const find = (id: EventId) => findEvent(chronicle, id);
  const need = own.numbers[0] as Plea;
  const what = ASKS_FOR[need] ?? 'help';
  const line = (text: string): CardLine => ({
    label: '',
    mark: prayedFor(need)?.sign ?? PRAYER_SIGN,
    text,
  });
  if (prayers.some((p) => p.event === own.id)) {
    return line(`Prays to you for ${what}.${helpText(need)}`);
  }
  const when = agoText(own.tick, tick);
  // An event names the first prayer it answered: one for the same need answers all of them.
  const isForThis = (cause: EventId): boolean => {
    const first = find(cause);
    return first?.kind === EventKind.Prayed && first.numbers[0] === need;
  };
  const came = chronicle.events.some(
    (e) =>
      e.cause !== null &&
      isForThis(e.cause) &&
      e.id > own.id &&
      (next === null || e.id < next) &&
      isAnswerTo(e, person, find),
  );
  return line(`Prayed to you for ${what} ${when}, and ${came ? 'it came' : 'nothing came'}.`);
}

/** Who prays for what in a settlement, for its card (M5-38); empty: nobody does. */
export function prayerRows(
  { id }: Pick<Settlement, 'id'>,
  { prayers, people }: Pick<CardView, 'prayers' | 'people'>,
): readonly InspectorRow[] {
  const here = prayers.filter((p) => p.settlement === id);
  return [...new Set(here.map((p) => p.need))].map((need) => {
    const names = here
      .filter((p) => p.need === need)
      .map((p) => findKin(people, p.person)?.name ?? 'someone');
    const last = names.pop() ?? '';
    const who = names.length > 0 ? `${names.join(', ')} and ${last} pray` : `${last} prays`;
    const text = `${capital(who)} for ${ASKS_FOR[need] ?? 'help'}.${helpText(need)}`;
    return { label: 'Prayers', value: text };
  });
}

/** Whom they have the story from, and on to them. */
export function sourceLine(
  person: Person,
  belief: Belief,
  trail: number | null,
  { people }: CardView,
): CardLine {
  const label = 'Source';
  const { from, hops } = belief;
  // Whom they have it from now is another story than the one that was followed.
  if (trail !== null && hops >= trail) {
    return {
      label,
      text: `Has heard it anew or sees it differently since. ${TRAIL_ENDS}`,
    };
  }
  if (from === null) {
    const saw = `Saw it with ${pronounsOf(person).their} own eyes.`;
    return { label, text: trail === null ? saw : `${saw} ${TRAIL_ENDS}` };
  }
  const teller = findKin(people, from);
  if (!teller) return { label, text: `Heard it from someone nobody remembers. ${TRAIL_ENDS}` };
  const go: Step = { at: 'person', id: from, event: belief.event, via: hops };
  return { label, text: `Heard it from ${teller.name}`, go };
}

function livingCard(person: Person, step: Step & { at: 'person' }, view: CardView): PersonCard {
  const { people, chronicle, tick, fog } = view;
  const age = ageAt(person, tick);
  const lines: CardLine[] = [
    {
      label: 'Now',
      text: doingText(
        view.whereabouts.find((w) => w.id === person.id),
        person,
        view,
      ),
    },
    { label: 'Devotion', text: devotionText(person, view) },
  ];
  const prayer = prayerLine(person, view);
  if (prayer) lines.push(prayer);
  const title = `${fullName(person, people)}, ${age}`;
  const pinned = person.beliefs.find((b) => b.event === step.event);
  if (step.event !== null && step.via !== null && !pinned) {
    const text = `Has forgotten the story. ${TRAIL_ENDS}`;
    return { kind: 'person', title, lines: [...lines, { label: 'Believes', text }], event: null };
  }
  const belief = pinned ?? heaviestBelief(person, view);
  const event = belief && findEvent(chronicle, belief.event);
  if (!belief || !event) {
    const text = age < BELIEFS.fromAge ? 'Too young to wonder about you.' : 'No story about you.';
    return { kind: 'person', title, lines: [...lines, { label: 'Believes', text }], event: null };
  }
  const hidden = isEventHidden(event, fog);
  const story = hidden ? HIDDEN_STORY : toldText(event, belief.grown, people);
  const thinks = thinksText(hidden ? null : event.kind, belief.reading);
  lines.push(
    { label: 'Believes', text: `\u201c${story}\u201d` },
    { label: '', mark: belief.reading, text: `${thinks} ${sureText(belief, person, hidden)}` },
    sourceLine(person, belief, step.via, view),
    { label: 'In truth', text: truthText(event, view, homeOf(person.id, view)) },
  );
  return { kind: 'person', title, lines, event: belief.event };
}

function deadCard(dead: Dead, step: Step & { at: 'person' }, view: CardView): PersonCard {
  const { them } = pronounsOf(dead);
  const trail = step.via === null ? '' : ` ${TRAIL_ENDS}`;
  return {
    kind: 'person',
    title: `${fullName(dead, view.people)}, dead`,
    lines: [
      {
        label: 'Died',
        text: `At the age of ${ageAt(dead, dead.death)}, ${agoText(dead.death, view.tick)}`,
      },
      { label: 'Cause', text: capital(DEATH_CAUSE_NAMES[dead.cause]) },
      { label: 'Believed', text: `Nobody can ask ${them} any more.${trail}` },
    ],
    event: null,
  };
}

/** A line of a list: who, how old, and what they do or that they are dead. */
function peopleRow(kin: Kin, w: Whereabouts | undefined, view: CardView): PeopleCard['rows'][0] {
  const { people, tick, favourites = [] } = view;
  const dead = people.dead.find((d) => d.id === kin.id);
  const name = fullName(kin, people);
  return {
    id: kin.id,
    name: dead ? name : `${name}, ${ageAt(kin, tick)}`,
    text: dead ? `Died at ${ageAt(dead, dead.death)}` : capital(actText(w, view)),
    isFavourite: favourites.includes(kin.id),
  };
}

/** Whom the player has marked, in that order (M5-09). */
function favouritesCard(view: CardView): PeopleCard {
  const { people, whereabouts, favourites = [] } = view;
  return {
    kind: 'people',
    title: 'Favourites',
    empty: 'Nobody yet. Tap the star on the card of somebody you want to find again.',
    hasPlace: false,
    rows: favourites
      .map((id) => findKin(people, id))
      .filter((kin) => kin !== undefined)
      .map((kin) =>
        peopleRow(
          kin,
          whereabouts.find((w) => w.id === kin.id),
          view,
        ),
      ),
  };
}

function peopleCard(settlement: Settlement, view: CardView): PeopleCard {
  const { people, whereabouts } = view;
  const places = new Map(whereabouts.map((w) => [w.id, w]));
  const members = new Set(settlement.members);
  // Families together, the eldest first: that order holds while people come and go.
  const persons = people.persons
    .filter((p) => members.has(p.id))
    .sort((a, b) => a.house - b.house || a.birth - b.birth || a.id - b.id);
  return {
    kind: 'people',
    title: persons.length === 1 ? '1 person' : `${persons.length} people`,
    hasPlace: true,
    rows: persons.map((p) => peopleRow(p, places.get(p.id), view)),
  };
}

/** The card of a step, or null if there is nothing (left) to show of it. */
export function openCard(step: Step, view: CardView): OpenCard | null {
  switch (step.at) {
    case 'person': {
      const { persons, dead } = view.people;
      const living = persons.find((p) => p.id === step.id);
      if (living) return livingCard(living, step, view);
      const gone = dead.find((p) => p.id === step.id);
      return gone ? deadCard(gone, step, view) : null;
    }
    case 'people': {
      const settlement = view.settlements.find((s) => s.id === step.settlement);
      return settlement ? peopleCard(settlement, view) : null;
    }
    case 'favourites':
      return favouritesCard(view);
    default:
      return assertNever(step);
  }
}

/** Where `Back` leads: `Oda`, `people`. */
export function stepName(step: Step, { people }: Pick<CardView, 'people'>): string {
  if (step.at === 'favourites') return 'Favourites';
  return step.at === 'people' ? 'People' : (findKin(people, step.id)?.name ?? 'someone');
}

/** Stories on the card of a settlement: the heaviest. */
const VILLAGE_STORIES = 3;

/** Whole percents of `counts` that come to 100: the largest remainders are rounded up. */
export function percents(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return counts.map(() => 0);
  const exact = counts.map((n) => (100 * n) / total);
  const whole = exact.map(Math.floor);
  const left = 100 - whole.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => [x - Math.floor(x), i] as const)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order.slice(0, left)) whole[i] = (whole[i] as number) + 1;
  return whole;
}

/**
 * Rows for the card of a settlement: the events that weigh most with its people, each with the share
 * of every reading among all who are old enough to believe something.
 */
export function villageBeliefRows(
  settlement: Pick<Settlement, 'members' | 'home'>,
  view: CardView,
): readonly InspectorRow[] {
  const { people, chronicle, fog, tick } = view;
  const day = dayOf(tick);
  const members = new Set(settlement.members);
  const adults = people.persons.filter(
    (p) => members.has(p.id) && ageAt(p, tick) >= BELIEFS.fromAge,
  );
  const label = 'They say';
  const stories = new Map<EventId, { event: ChronicleEvent; weight: number; counts: number[] }>();
  for (const { beliefs } of adults) {
    for (const belief of beliefs) {
      let story = stories.get(belief.event);
      if (!story) {
        const event = findEvent(chronicle, belief.event);
        if (!event) continue;
        story = { event, weight: 0, counts: Object.values(SEES).map(() => 0) };
        stories.set(belief.event, story);
      }
      story.weight += beliefWeight(belief, story.event, day);
      story.counts[belief.reading] = (story.counts[belief.reading] ?? 0) + 1;
    }
  }
  if (stories.size === 0) return [{ label, value: 'No stories about you yet' }];
  return [...stories.values()]
    .sort((a, b) => b.weight - a.weight || b.event.id - a.event.id)
    .slice(0, VILLAGE_STORIES)
    .map(({ event, counts }, i) => {
      const unaware = adults.length - counts.reduce((a, b) => a + b, 0);
      const shares = percents([...counts, unaware]);
      const parts = [...Object.values(SEES), 'have not heard of it']
        .map((words, k) => ({ words, count: [...counts, unaware][k] ?? 0, share: shares[k] ?? 0 }))
        .filter((x) => x.count > 0)
        .sort((a, b) => b.count - a.count)
        .map(({ words, share }) => `${share === 0 ? 'under 1' : share}% ${words}`);
      const hidden = isEventHidden(event, fog);
      const story = hidden ? HIDDEN_STORY : toldText(event, 0, people);
      const when = hidden ? '' : ` (${agoText(event.tick, tick)})`;
      return {
        label: i === 0 ? label : '',
        value: `\u201c${story}\u201d${when}\n${parts.join(', ')}`,
      };
    });
}
