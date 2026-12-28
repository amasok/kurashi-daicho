// `namesDueToday` と `reminderDays` の答えが、でたらめな記録でも同じかを確かめる。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { addDays, type CalendarDate, dateInJapan, type Product } from '../library/index.ts';
import { namesDueToday, reminderDays } from './days.ts';

const START = Date.parse('2026-12-28T00:00:00+09:00');
const DAY = 24 * 60 * 60_000;

/** 同じ並びになる乱数 */
function random(seed: number) {
  let state = seed;
  const next = () => (state = (state * 48_271) % 2_147_483_647);
  return <T>(values: readonly T[]): T => values[next() % values.length] as T;
}

const DATES = [
  ...['2026-12-27', '2026-12-28', '2027-01-29', '2027-01-30', '2027-01-31', '2027-02-28'],
  ...['2028-02-28', '2028-02-29', '2028-03-01', '2024-02-29', '2025-11-30', '2029-06-30'],
] as CalendarDate[];

function sample(seed: number): Product {
  const pick = random(seed);
  const deadline = (id: string) => ({
    id,
    name: pick(['車検', '点検', '更新']),
    action: pick(['renew', 'auto', 'end', 'unknown']),
    dueOn: pick(DATES),
    ...(pick([true, false]) && { months: pick([0, 1, 2, 3, 12, 48, 1.5]) }),
    ...(pick([true, false]) && { notice: pick([[], [0], [1, 30, 31], [365, 366], [-1, 2000]]) }),
  });
  return {
    ...{ format: 1, name: '架空の機器', documents: [], editedAt: 1 },
    ...(pick([true, false]) && { kind: pick(['contract', 'person', 'car', 'todo', 'unknown']) }),
    ...(pick([true, false]) && { purchasedOn: pick(DATES) }),
    warranties: pick([
      [],
      [{ id: 'w', type: 'maker', months: pick([1, 12, 24]) }],
      [{ id: 'w', type: 'maker', endsOn: pick(DATES), notice: [0, 30] }],
    ]),
    deadlines: [deadline('a'), deadline('b')],
    care: [{ id: 'oil', name: 'オイル交換', every: pick([1, 6, 12]), unit: 'month' }],
    careLog: [{ id: 'r', taskId: 'oil', on: pick(['2026-07-31', '2026-12-10', '2026-02-28']) }],
    ...(pick([true, false, false, false]) && { disposedOn: '2026-12-01' }),
    ...(pick([true, false, false, false]) && { deletedAt: 5 }),
  } as unknown as Product;
}

describe('知らせる日と名前', () => {
  it('今日が知らせる日なら名前があり、ほかの日にはない', () => {
    let named = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const product = sample(seed * 7919);
      const days = new Set(reminderDays([product], START));
      for (let offset = 0; offset < 500; offset += 1) {
        const now = START + offset * DAY;
        const found = namesDueToday(product, now).length > 0;
        const today = addDays(dateInJapan(START), offset);
        expect(found, `${String(seed)} ${today}`).toBe(days.has(today));
        if (found) named += 1;
      }
    }
    expect(named).toBeGreaterThan(100);
  });
});
