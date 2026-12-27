import { describe, expect, it } from 'vitest';
import { addDays, addMonths, type CalendarDate, lastDayOfPeriod } from '../library/index.ts';
import { isReminderRange, MAX_REMINDER_DAYS } from './days.ts';

describe('サーバーが受け取る範囲は、端末の送る範囲を、どの日でも含む', () => {
  it('2027 年から 2032 年の毎日で確かめる', () => {
    const wrong: CalendarDate[] = [];
    for (
      let today = '2027-01-01' as CalendarDate;
      today <= '2032-12-31';
      today = addDays(today, 1)
    ) {
      const now = Date.parse(`${today}T00:00:00+09:00`);
      const last = lastDayOfPeriod(today, 24);
      const end = addDays(addMonths(today, 24), 1);
      const length = (Date.parse(last) - Date.parse(today)) / 86_400_000 + 1;
      const inside = [addDays(today, -1), today, last, end];
      const fine =
        length <= MAX_REMINDER_DAYS &&
        inside.every((day) => isReminderRange([day], now)) &&
        !isReminderRange([addDays(today, -2)], now) &&
        !isReminderRange([addDays(end, 1)], now) &&
        // 日本の日付が変わる直前
        isReminderRange([addDays(today, -1)], now + 86_400_000 - 1);
      if (!fine) wrong.push(today);
    }
    expect(wrong).toEqual([]);
  });
});
