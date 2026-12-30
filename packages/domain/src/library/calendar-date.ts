declare const calendar: unique symbol;

/** `2026-03-14` の形の日付。時刻と時差は持たない。文字列のまま比べると、日付の順になる */
export type CalendarDate = string & { readonly [calendar]: true };

const DAY = 24 * 60 * 60_000;
const JAPAN_OFFSET = 9 * 60 * 60_000;
// 月を足しても年が 4 桁に収まり、文字列の順が崩れない範囲
const PATTERN = /^(?:19|2\d)\d{2}-\d{2}-\d{2}$/;

/** 暦にない日 (2026-02-29 など) は断る */
export function parseCalendarDate(text: string): CalendarDate | undefined {
  if (!PATTERN.test(text)) return undefined;
  const { year, month, day } = parts(text);
  return month >= 1 && month <= 12 && day >= 1 && day <= lastDayOf(year, month)
    ? (text as CalendarDate)
    : undefined;
}

/** months か月の期間の、最後の日。進めた日の前の日で、同じ日がない月なら、その月の末日 */
export function lastDayOfPeriod(start: CalendarDate, months: number): CalendarDate {
  const { year, month, day, last } = monthLater(start, months);
  // 日に 0 を渡すと、前の月の末日になる
  return format(Date.UTC(year, month - 1, Math.min(day - 1, last)));
}

/** months か月後の同じ日。同じ日がない月なら、その月の末日 */
export function addMonths(date: CalendarDate, months: number): CalendarDate {
  const { year, month, day, last } = monthLater(date, months);
  // ローンの計算で何千回も呼ぶので、遅い `Date` を通さない
  return `${String(year)}-${twoDigits(month)}-${twoDigits(Math.min(day, last))}` as CalendarDate;
}

const twoDigits = (value: number): string => (value < 10 ? `0${String(value)}` : String(value));

/** days 日後。負の数なら、前の日 */
export function addDays(date: CalendarDate, days: number): CalendarDate {
  const later = Number(date.slice(8)) + days;
  // 同じ月の中なら、遅い `Date` を通さない。28 日までは、どの月にもある
  return Number.isInteger(later) && later >= 1 && later <= 28
    ? (`${date.slice(0, 8)}${twoDigits(later)}` as CalendarDate)
    : format(Date.parse(date) + days * DAY);
}

/** 日を見ずに数えた、from の月から to の月までの月数 */
export function calendarMonthsBetween(from: CalendarDate, to: CalendarDate): number {
  const [start, end] = [parts(from), parts(to)];
  return (end.year - start.year) * 12 + end.month - start.month;
}

/** from から to までの日数。to が前なら負の数 */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return (Date.parse(to) - Date.parse(from)) / DAY;
}

/** `CalendarDate` で書ける、はじめと終わりの時刻 */
const [FIRST_TIME, LAST_TIME] = [Date.UTC(1900, 0, 1), Date.UTC(3000, 0, 1) - 1];

/**
 * 日本の日付。使う人の時差が分からない、サーバーで使う。記録の時刻も渡すので、書けない日になるものは、
 * 端の日にする。`Date` の限りを超えると例外になり、細工した記録で画面が消える
 */
export const dateInJapan = (now: number): CalendarDate =>
  format(Math.min(Math.max(now + JAPAN_OFFSET, FIRST_TIME), LAST_TIME));

/** months か月後の月と、その末日。`day` は、元の日のまま */
function monthLater(date: CalendarDate, months: number) {
  const { year, month, day } = parts(date);
  const total = year * 12 + (month - 1) + months;
  const [laterYear, laterMonth] = [Math.floor(total / 12), (total % 12) + 1];
  return { year: laterYear, month: laterMonth, day, last: lastDayOf(laterYear, laterMonth) };
}

function parts(date: string) {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

function lastDayOf(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function format(time: number): CalendarDate {
  return new Date(time).toISOString().slice(0, 10) as CalendarDate;
}
