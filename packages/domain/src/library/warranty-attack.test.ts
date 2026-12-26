import { describe, expect, it } from 'vitest';
import { daysBetween, lastDayOfPeriod } from './calendar-date.ts';
import { date } from './test-support.ts';

const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const length = (year: number, month: number) =>
  [31, leap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
const text = (year: number, month: number, day: number) =>
  `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** Date を使わず、月と日を 1 つずつ進める素朴な計算 */
function naive(start: string, months: number): string {
  const [first = 0, second = 0, day = 0] = start.split('-').map(Number);
  let [year, month] = [first, second];
  for (let step = 0; step < months; step += 1) {
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
  if (day > length(year, month)) return text(year, month, length(year, month));
  if (day > 1) return text(year, month, day - 1);
  month -= 1;
  if (month === 0) [year, month] = [year - 1, 12];
  return text(year, month, length(year, month));
}

describe('期限を、素朴な計算と突き合わせる', () => {
  it('うるう年と 100 年の切れ目をまたぐ、すべての日', () => {
    const wrong: string[] = [];
    let days = 0;
    for (const first of [1900, 1999, 2027, 2099, 2399]) {
      let previous = '';
      for (let year = first; year < first + 3; year += 1) {
        for (let month = 1; month <= 12; month += 1) {
          for (let day = 1; day <= length(year, month); day += 1) {
            const start = date(text(year, month, day));
            if (previous) days += daysBetween(date(previous), start) === 1 ? 0 : 1;
            previous = start;
            for (const months of [1, 2, 6, 11, 12, 13, 24, 48, 60, 1200]) {
              const actual = lastDayOfPeriod(start, months);
              if (actual !== naive(start, months))
                wrong.push(`${start} +${String(months)} = ${actual}`);
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(days).toBe(0);
  });
});
