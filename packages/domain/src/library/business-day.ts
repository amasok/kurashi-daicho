import { addDays, type CalendarDate } from './calendar-date.ts';

// 国内の営業日 (docs/assets.md の「積立と再投資」)。祝日は「国民の祝日に関する法律」の決まりから計算し、外には
// 取りに行かない。2022 年からの決まりで書いてあり、オリンピックで祝日を動かした 2021 年までとは合わない。
// 法律が変わったら、ここを直す

const DAY = 24 * 60 * 60_000;

/** 0 が日曜 */
const weekdayOf = (date: CalendarDate): number => (Date.parse(date) / DAY + 4) % 7;
const isSunday = (date: CalendarDate): boolean => weekdayOf(date) === 0;

/** 月ごとの、日の決まった祝日 */
const FIXED: Readonly<Partial<Record<number, readonly number[]>>> = {
  1: [1],
  2: [11, 23],
  4: [29],
  5: [3, 4, 5],
  8: [11],
  11: [3, 23],
};
/** 何番目かの月曜の祝日 */
const MONDAYS: Readonly<Partial<Record<number, number>>> = { 1: 2, 7: 3, 9: 3, 10: 2 };

/**
 * 春分・秋分の日。前の年の 2 月に官報で決まるので、天文の計算の近似で求める (1980 年から 2099 年まで)
 * @param first 1980 年の、日の端数まで
 */
const equinox = (year: number, first: number): number =>
  Math.floor(first + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4);

const dateOf = (year: number, month: number, day: number): CalendarDate =>
  `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` as CalendarDate;

/** 「国民の祝日」。振替休日と、祝日に挟まれた休日は入らない */
function namedHolidays(year: number): CalendarDate[] {
  const fixed = Object.entries(FIXED).flatMap(([month, days = []]) =>
    days.map((day) => dateOf(year, Number(month), day)),
  );
  const mondays = Object.entries(MONDAYS).map(([month, turn = 1]) => {
    const first = weekdayOf(dateOf(year, Number(month), 1));
    return dateOf(year, Number(month), ((8 - first) % 7) + 1 + (turn - 1) * 7);
  });
  return [
    ...[...fixed, ...mondays],
    dateOf(year, 3, equinox(year, 20.8431)),
    dateOf(year, 9, equinox(year, 23.2488)),
  ];
}

/** 祝日・振替休日・祝日に挟まれた休日 */
function holidaysIn(year: number): ReadonlySet<CalendarDate> {
  const named = new Set(namedHolidays(year));
  const found = new Set(named);
  for (const holiday of named) {
    let next = addDays(holiday, 1);
    if (named.has(addDays(holiday, 2))) found.add(next);
    if (!isSunday(holiday)) continue;
    // 日曜の祝日の後の、はじめの祝日でない日
    while (named.has(next)) next = addDays(next, 1);
    found.add(next);
  }
  return found;
}

/** 年ごとに 1 度だけ計算する。サーバーでは 1 度に何百もの日を調べるため。日付の年は 1900 から 2999 まで */
const known = new Map<string, ReadonlySet<CalendarDate>>();
export function isHoliday(date: CalendarDate): boolean {
  const year = date.slice(0, 4);
  const holidays = known.get(year) ?? holidaysIn(Number(year));
  known.set(year, holidays);
  return holidays.has(date);
}

/** 年末年始 (12/31 から 1/3) は、証券会社も取引所も休む */
const isYearEnd = (date: CalendarDate): boolean =>
  ['12-31', '01-01', '01-02', '01-03'].includes(date.slice(5));

export function isBusinessDay(date: CalendarDate): boolean {
  const weekday = weekdayOf(date);
  return weekday !== 0 && weekday !== 6 && !isYearEnd(date) && !isHoliday(date);
}

/** その日か、休みなら、次の営業日 */
export function businessDayFrom(date: CalendarDate): CalendarDate {
  let found = date;
  while (!isBusinessDay(found)) found = addDays(found, 1);
  return found;
}

export const nextBusinessDay = (date: CalendarDate): CalendarDate =>
  businessDayFrom(addDays(date, 1));

/** 数えて `days` 日前の営業日 */
export function businessDaysBefore(date: CalendarDate, days: number): CalendarDate {
  let found = date;
  for (let left = days; left > 0; left -= 1) {
    do found = addDays(found, -1);
    while (!isBusinessDay(found));
  }
  return found;
}
