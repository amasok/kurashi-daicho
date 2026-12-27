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
  const { year, month, day } = parts(start);
  const total = year * 12 + (month - 1) + months;
  const [endYear, endMonth] = [Math.floor(total / 12), (total % 12) + 1];
  const last = lastDayOf(endYear, endMonth);
  // 日に 0 を渡すと、前の月の末日になる
  return format(Date.UTC(endYear, endMonth - 1, Math.min(day - 1, last)));
}

/** from から to までの日数。to が前なら負の数 */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return (Date.parse(to) - Date.parse(from)) / DAY;
}

/** 日本の日付。使う人の時差が分からない、サーバーで使う */
export const dateInJapan = (now: number): CalendarDate => format(now + JAPAN_OFFSET);

function parts(date: string) {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

function lastDayOf(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function format(time: number): CalendarDate {
  return new Date(time).toISOString().slice(0, 10) as CalendarDate;
}
