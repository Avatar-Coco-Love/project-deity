import { describe, expect, it } from 'vitest';
import type { EntityId } from '../../src/shared/types';
import {
  Author,
  BELIEFS,
  EVENTS,
  EventKind,
  Need,
  PRAYED_FOR,
  type EventKindInfo,
  READINGS,
  READING_REASON_NAMES,
  Reading,
  ReadingReason,
  Sex,
  Trait,
  generateGroup,
} from '../../src/sim';
import {
  ASKS_FOR,
  AUTHORS,
  HIDDEN_STORY,
  SEES,
  authorText,
  factText,
  sureText,
  thinksText,
  toldText,
} from '../../src/ui/storyText';

const { people } = generateGroup({ seed: 3, tick: 0 });
const [one, two] = people.persons;
if (!one || !two) throw new Error('nobody');
const nobody = 999_999 as EntityId;
const kinds = Object.values(EventKind);
const GROWN = Array.from({ length: BELIEFS.maxGrown + 1 }, (_, i) => i);

const infoOf = (kind: EventKind): EventKindInfo => EVENTS[kind];
/** An event of a kind with everybody it needs, or with people nobody remembers. */
const eventOf = (kind: EventKind, known = true) => ({
  kind,
  who: infoOf(kind).who.map((_, i) => (!known ? nobody : i === 0 ? one.id : two.id)),
  numbers: infoOf(kind).numbers.map(() => 7),
});
/** A plain sentence with nothing left to fill in. */
const expectSentence = (text: string): void => {
  expect(text).toMatch(/^[A-Z0-9][^{}\n]*[a-z]\.$/);
  expect(text).not.toMatch(/undefined|null|NaN| {2}|\s[,.]/);
};

describe('the words of a story', () => {
  it('has a sentence for every kind, reading, growth, reason and author', () => {
    let sentences = 0;
    for (const kind of kinds) {
      for (const known of [true, false]) {
        const event = eventOf(kind, known);
        const told = GROWN.map((grown) => toldText(event, grown, people));
        // Each step tells it larger, in other words.
        expect(new Set(told).size).toBe(GROWN.length);
        for (const text of [...told, factText(event, people)]) expectSentence(text);
        if (!known && infoOf(kind).who.some((w) => w.is === 'person')) {
          for (const text of told) expect(text).toMatch(/[Ss]omeone/);
        }
        for (const reading of READINGS.keys()) {
          for (const grown of GROWN) {
            for (const why of READING_REASON_NAMES.keys()) {
              for (const hidden of [true, false]) {
                const r = reading as Reading;
                const belief = { certainty: 72, reading: r, why: why as ReadingReason };
                const story = hidden ? HIDDEN_STORY : toldText(event, grown, people);
                const thinks = thinksText(hidden ? null : kind, r);
                for (const text of [story, thinks, sureText(belief, one, hidden)]) {
                  if (!/^[A-Z0-9][^{}]*\.$/.test(text)) throw new Error(text);
                  sentences++;
                }
              }
            }
          }
        }
      }
    }
    const reasons = READING_REASON_NAMES.length;
    expect(sentences).toBe(kinds.length * 2 * READINGS.length * 4 * reasons * 2 * 3);
    for (const by of Object.values(Author)) expectSentence(AUTHORS[by]);
    for (const reading of Object.values(Reading)) expect(SEES[reading]).toMatch(/^(see|leave) /);
    // Every reading of a kind says something else.
    for (const kind of kinds) {
      expect(new Set(READINGS.map((_, r) => thinksText(kind, r as Reading))).size).toBe(
        READINGS.length,
      );
    }
  });

  it('names who was in it at every size of the story', () => {
    for (const kind of kinds) {
      infoOf(kind).who.forEach(({ is }, i) => {
        if (is !== 'person') return;
        for (const grown of GROWN) {
          expect(toldText(eventOf(kind), grown, people)).toContain([one, two][i]?.name);
        }
      });
    }
  });

  it('tells how large it truly was', () => {
    const land = (metres: number) =>
      factText({ kind: EventKind.LandRaised, who: [], numbers: [metres] }, people);
    expect(land(8)).toBe('The land rose, a little.');
    expect(land(60)).toBe('The land rose, enough for a hill.');
    expect(land(400)).toBe('The land rose, enough for a landmark.');
  });

  it('gives the trait behind a reading, and how sure they are', () => {
    const doubter = { sex: one.sex, traits: [Trait.Lazy, Trait.Doubting] };
    const chance = { reading: Reading.Chance, why: ReadingReason.Character };
    expect(sureText({ ...chance, certainty: 90 }, doubter, false)).toMatch(
      /^Certain, because s?he is doubting\.$/,
    );
    const plain = { sex: one.sex, traits: [] };
    expect(sureText({ ...chance, certainty: 30 }, plain, false)).toMatch(
      /^Not very sure, because it is (her|his) nature\.$/,
    );
  });

  it('does not tell from under the fog what an event did to somebody', () => {
    const { Helped, EnemyHarmed } = ReadingReason;
    const texts = [];
    for (let why = Helped; why <= EnemyHarmed; why++) {
      const belief = { certainty: 50, reading: Reading.Wrath, why: why as ReadingReason };
      expect(sureText(belief, one, false)).toMatch(/helped|harmed/);
      texts.push(sureText(belief, one, true));
    }
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toMatch(/help|harm/);
  });

  it('tells of the weather in whole sentences, and under the fog of nothing (M5-36)', () => {
    const event = (kind: EventKind, ...numbers: number[]) => ({ kind, who: [nobody], numbers });
    expect(factText(event(EventKind.Storm, 80), people)).toBe(
      'A storm came over the village, a fierce one.',
    );
    expect(factText(event(EventKind.Rain, 10), people)).toBe('Rain came to the village.');
    expect(factText(event(EventKind.Rain, 80), people)).toBe(
      'Rain came to the village, where it had been very dry.',
    );
    expect(factText(event(EventKind.DrySpell), people)).toBe('A dry spell began.');
    const eased = { certainty: 70, why: ReadingReason.Eased, reading: Reading.Mercy };
    const she = { sex: Sex.Female, traits: [] };
    expect(sureText(eased, she, false)).toBe('Quite sure, because it came when she needed it.');
    expect(sureText(eased, she, true)).toBe('Quite sure, for reasons of her own.');
  });

  it('tells of lightning, and of what came down beside the village (M5-37)', () => {
    const [house] = people.houses;
    const bolt = (village: boolean, hut: boolean, times = 1) => ({
      kind: EventKind.Lightning,
      who: [village ? nobody : null, hut ? (house?.id ?? null) : null],
      numbers: [times],
    });
    expect(factText(bolt(true, false), people)).toBe('Lightning struck the village.');
    expect(factText(bolt(true, true, 2), people)).toBe(
      `Lightning struck the village twice. It hit a hut of the house of ${house?.name}.`,
    );
    expect(factText(bolt(false, false, 4), people)).toBe(
      'Lightning struck not far from here 4 times.',
    );
    const rain = { kind: EventKind.Rain, who: [null], numbers: [0] };
    expect(factText(rain, people)).toBe('Rain fell not far from here.');
    for (const event of [rain, bolt(false, false)]) {
      const told = GROWN.map((grown) => toldText(event, grown, people));
      expect(new Set(told).size).toBe(GROWN.length);
      for (const text of told) {
        expectSentence(text);
        expect(text).not.toMatch(/village/);
      }
    }
  });
});

describe('prayers (M5-38)', () => {
  const event = (kind: EventKind, need: Need) => ({ kind, who: [nobody, nobody], numbers: [need] });

  it('says what they prayed for, and that nothing came', () => {
    expect(factText(event(EventKind.Prayed, Need.Thirst), people)).toMatch(/ prayed for rain\.$/);
    expect(factText(event(EventKind.PrayerUnanswered, Need.Thirst), people)).toMatch(
      / prayed for rain, and nothing came\.$/,
    );
  });

  it('has a word for everything people pray for', () => {
    for (const { need } of PRAYED_FOR) expect(ASKS_FOR[need]).toBeTruthy();
  });

  it('names nobody who did it, where nobody did', () => {
    expect(authorText({ kind: EventKind.Prayed, by: Author.People })).toBeNull();
    expect(authorText({ kind: EventKind.PrayerUnanswered, by: Author.Nature })).toBeNull();
    expect(authorText({ kind: EventKind.Rain, by: Author.God })).toBeTruthy();
  });
});
