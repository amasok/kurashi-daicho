// 外から受ける文字と日付の読み取りを、性質で確かめる。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { agentText } from './agent-text.ts';
import {
  addDays,
  addMonths,
  type CalendarDate,
  dateInJapan,
  daysBetween,
  parseCalendarDate,
} from './calendar-date.ts';
import { readFetchUrl } from './fetch-url.ts';
import { readLinkUrl } from './link-url.ts';
import { readPriceSheet } from './price-sheet.ts';
import { fold } from './search.ts';

const DAY = 24 * 60 * 60_000;
const dayBetween = (from: string, to: string) =>
  fc
    .integer({ min: Date.parse(from) / DAY, max: Date.parse(to) / DAY })
    .map((days) => new Date(days * DAY).toISOString().slice(0, 10) as CalendarDate);
const anyDay = dayBetween('1900-01-01', '2999-12-31');
const nearDay = dayBetween('1990-01-01', '2080-12-31');

it('暦にある日だけを読む', async () => {
  await fc.assert(
    fc.property(anyDay, (day) => {
      expect(parseCalendarDate(day)).toBe(day);
    }),
  );
  await fc.assert(
    fc.property(fc.stringMatching(/^(?:19|2\d)\d\d-[01]\d-[0-3]\d$/), (text) => {
      const time = Date.parse(text);
      const isReal = !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
      expect(parseCalendarDate(text) !== undefined).toBe(isReal);
    }),
  );
});

it('日を足して数えると元の日数に戻り、月を足しても前後が入れ替わらない', async () => {
  await fc.assert(
    fc.property(nearDay, fc.integer({ min: -3000, max: 3000 }), (day, days) => {
      expect(daysBetween(day, addDays(day, days))).toBe(days);
    }),
  );
  await fc.assert(
    fc.property(nearDay, nearDay, fc.nat({ max: 1200 }), (a, b, months) => {
      const [first, last] = a <= b ? [a, b] : [b, a];
      expect(parseCalendarDate(addMonths(first, months))).toBeDefined();
      expect(addMonths(first, months) <= addMonths(last, months)).toBe(true);
    }),
  );
});

it('どんな時刻でも、書ける日になる', async () => {
  await fc.assert(
    fc.property(fc.double({ noNaN: true }), (time) => {
      expect(parseCalendarDate(dateInJapan(time))).toBeDefined();
    }),
  );
});

const PIECES = [
  ...['\u200b', '\u200d', '\ufe0f', '\ufe0e', '\ufe00', '\u{E0100}', '\u{E0067}', '\u{E0062}'],
  ...['\u{E007F}', '\u{1F3F4}', '\u{1F600}', '\u{1F3FB}', '\u20e3', '\u2028', '\u202e', '\u2800'],
  ...['漢', '1', '#', 'a', ' ', '\n', '\u0000'],
  // 対のないサロゲートと、離れた濁点。間の文字を落とすと、つながる
  ...['\udb40', '\udc01', '\ude00', 'か', 'カ', '\u3099', '゛', 'e', '\u0301', '´', '-', 'İ'],
];
const pieces = fc.array(fc.constantFrom(...PIECES), { maxLength: 14 }).map((each) => each.join(''));
/** 文字の種類によらない、あらゆる符号位置 */
const anyText = fc.oneof(pieces, fc.string({ unit: 'binary' }));

it('見えない文字を落とした文と、検索で比べる形は、もう 1 度通しても変わらない', async () => {
  await fc.assert(
    fc.property(anyText, (text) => {
      const shown = agentText(text);
      expect(agentText(shown)).toBe(shown);
      const key = fold(text);
      expect(fold(key)).toBe(key);
    }),
  );
});

const pastedUrl = fc.oneof(
  fc.webUrl(),
  fc.string(),
  fc
    .tuple(
      fc.constantFrom('https://', 'https:', 'https:\\\\', 'HTTPS://', ' https://'),
      fc.stringMatching(/^[a-z0-9.@:/\\#?%[\]-]{0,30}$/),
    )
    .map((parts) => parts.join('')),
);

it('受け付けた URL は、読み直しても同じで、https のほか・利用者名・内側の行き先にならない', async () => {
  await fc.assert(
    fc.property(pastedUrl, (text) => {
      const { url } = readLinkUrl(text);
      if (url !== undefined) {
        expect(readLinkUrl(url).url).toBe(url);
        expect(url).toMatch(/^https:\/\/[^@/?#]+(?:[/?#]|$)/);
      }
      const fetched = readFetchUrl(text, ['example.com']);
      if (fetched === undefined) return;
      const [, host = ''] = /^https:\/\/([^/?#]+)/.exec(fetched) ?? [];
      expect(host).not.toMatch(/^[\d.]+$|:|\]|(?:^|\.)(?:localhost|example\.com)\.?$/);
    }),
  );
});

it('値段の記録は、どんな JSON でも例外を投げない', async () => {
  const sheet = { format: 3, kind: 'prices', name: '値段', warranties: [], documents: [] };
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      readPriceSheet(value);
      readPriceSheet({ ...sheet, editedAt: 0, year: 2026, agents: [value], prices: {} });
      readPriceSheet({ ...sheet, editedAt: 0, year: 2026, agents: [], prices: { a: value } });
    }),
  );
});
