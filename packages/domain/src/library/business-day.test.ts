// 祝日と営業日。2026 年と 2027 年は、内閣府が公表している「国民の祝日・休日」の表 (2026-12-29 に確かめた) と比べる
import { describe, expect, it } from 'vitest';
import { businessDayFrom, isBusinessDay, isHoliday, nextBusinessDay } from './business-day.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { date } from './test-support.ts';

const holidaysIn = (year: number): string[] => {
  const found: string[] = [];
  for (
    let day: CalendarDate = date(`${String(year)}-01-01`);
    day.startsWith(String(year));
    day = addDays(day, 1)
  ) {
    if (isHoliday(day)) found.push(day.slice(5));
  }
  return found;
};

describe('祝日', () => {
  it.each([
    [
      2026,
      '01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23',
    ],
    [
      2027,
      '01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23',
    ],
    // 振替休日が多い年
    [
      2024,
      '01-01 01-08 02-11 02-12 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-15 08-11 08-12 09-16 09-22 09-23 10-14 11-03 11-04 11-23',
    ],
    [
      2023,
      '01-01 01-02 01-09 02-11 02-23 03-21 04-29 05-03 05-04 05-05 07-17 08-11 09-18 09-23 10-09 11-03 11-23',
    ],
  ])('%i 年が、公表されている表と合う', (year, days) => {
    expect(holidaysIn(year)).toEqual(days.split(' '));
  });
});

describe('営業日', () => {
  it.each([
    ['平日', '2026-12-10', '2026-12-10'],
    ['土曜', '2026-10-10', '2026-10-13'],
    ['日曜', '2027-01-10', '2027-01-12'],
    ['大みそかから三が日と週末', '2026-12-31', '2027-01-04'],
    ['年始が土日に続く', '2027-12-31', '2028-01-04'],
    ['連休と振替休日', '2026-05-02', '2026-05-07'],
    ['祝日に挟まれた休日', '2026-09-19', '2026-09-24'],
  ])('%s', (_, given, expected) => {
    expect(businessDayFrom(date(given))).toBe(expected);
  });

  it('12/30 と 1/4 は、平日なら営業日', () => {
    expect(isBusinessDay(date('2026-12-30'))).toBe(true);
    expect(isBusinessDay(date('2027-01-04'))).toBe(true);
    expect(nextBusinessDay(date('2026-12-30'))).toBe('2027-01-04');
  });
});
