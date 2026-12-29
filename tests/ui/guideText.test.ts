import { describe, expect, it } from 'vitest';
import { Plea } from '../../src/sim/daily';
import { Sex } from '../../src/sim/people';
import {
  LIMIT_TEXT,
  MAX_LINE,
  carryLine,
  elsewhereNotice,
  fetchLine,
  helpLine,
  lookLine,
  outcomeLine,
  prayerLine,
  sawLine,
  timeLine,
  wonText,
  wordLine,
} from '../../src/ui/guideText';

// As long as a name of the first village gets, and longer than nearly all.
const who = { name: 'Famaemacor', sex: Sex.Female };
const lost = { name: 'Haelaenekor', sex: Sex.Female };
const PLEAS = Object.values(Plea);
const lines: readonly string[] = [
  lookLine(who, false),
  lookLine(who, true),
  ...PLEAS.flatMap((need) => [
    prayerLine(who, need),
    ...[true, false].map((isAsked) => helpLine(who, need, 20, { isAsked, isAffordable: true })),
    helpLine(who, need, 20, { isAsked: true, isAffordable: false }),
    ...[true, false, null].map((byGod) => outcomeLine(who, need, byGod)),
  ]),
  prayerLine(who, Plea.Lost, lost),
  ...[true, false].map((byGod) => outcomeLine(who, Plea.Lost, byGod, lost)),
  wordLine({ to: who, from: 'Haelaenekor' }),
  sawLine(who, true),
  sawLine(who, false),
  fetchLine(lost),
  carryLine(lost),
  wordLine(null),
  timeLine(who),
  ...Object.values(LIMIT_TEXT),
];

/** Rows of text in a card `width` px wide with 12 px around, at 15 px: a wide letter is ~8.2 px. */
function rowsIn(text: string, width: number): number {
  let rows = 1;
  let used = 0;
  for (const word of text.split(' ')) {
    if (used > 0 && (used + 1 + word.length) * 8.2 > width - 24) {
      rows++;
      used = 0;
    }
    used += (used > 0 ? 1 : 0) + word.length;
  }
  return rows;
}

describe('the lines of the first minutes (M5-45)', () => {
  it.each(lines)('is short enough for a phone: %s', (line) => {
    expect(line.length).toBeLessThanOrEqual(MAX_LINE);
    expect(rowsIn(line, 380)).toBeLessThanOrEqual(3);
    expect(rowsIn(line, 340)).toBeLessThanOrEqual(3);
    expect(line).not.toContain('undefined');
    expect(line).toMatch(/^[A-Z].*\.$/);
  });

  it('call them by name and as they are', () => {
    expect(lookLine(who, false)).toContain('Tap her');
    expect(lookLine({ ...who, sex: Sex.Male }, false)).toContain('Tap him');
    for (const line of lines.slice(0, -6)) {
      if (!line.startsWith('Soon')) expect(line).toContain(who.name);
    }
  });

  it('name the moment the village is won, and how they feel', () => {
    const { title, text } = wonText(who, true, 41, 'awe');
    expect(title).toBe('The village is yours');
    expect(text).toContain('41');
    expect(text).toContain('in awe');
    expect(wonText(who, true, 41, 'love').text).toContain('with love');
    expect(wonText(who, false, 41, 'fear').text).toContain('did not live');
  });

  it('say why the way back leads elsewhere', () => {
    expect(elsewhereNotice(who, true).text).toContain('out of your sight');
    expect(elsewhereNotice(who, false).text).toContain('is dead');
  });
});
