import { describe, expect, it } from 'vitest';
import { parseProduct, type Product } from '../library/index.ts';
import { MAX_REMINDER_DAYS, reminderDays } from './days.ts';

// 実装の日付の関数を使わずに、1 日ずつ数えた答えと比べる
const DAY = 86_400_000;
const text = (time: number) => new Date(time).toISOString().slice(0, 10);
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** months か月後の同じ日。なければ月末 */
function later(day: string, months: number): string {
  const [year = 0, month = 0, date = 0] = day.split('-').map(Number);
  const end = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return text(Date.UTC(year, month - 1 + months, Math.min(date, end)));
}

interface Plan {
  readonly action: 'renew' | 'auto' | 'end';
  readonly dueOn: string;
  readonly months: number;
  readonly notice: readonly number[];
}

function naive(plans: readonly Plan[], today: string): string[] {
  const [year = 0, month = 0, date = 0] = today.split('-').map(Number);
  // 2 年後の同じ日の前の日まで。同じ日がない月なら、その月の末日まで
  const end = new Date(Date.UTC(year + 2, month, 0)).getUTCDate();
  const after = Date.UTC(year + 2, month - 1, date > end ? end + 1 : date);
  const wanted = new Set<string>();
  for (const { action, dueOn, months, notice } of plans) {
    const dues = new Set<string>();
    if (action === 'auto') {
      for (let k = 0; ; k += 1) {
        const due = later(dueOn, k * months);
        if (time(due) > after + 3651 * DAY) break;
        if (due >= today) dues.add(due);
      }
    } else {
      dues.add(dueOn);
    }
    for (let at = time(today); at < after; at += DAY) {
      if (notice.some((before) => dues.has(text(at + before * DAY)))) wanted.add(text(at));
    }
  }
  return [...wanted].sort();
}

const record = (deadlines: readonly object[]): Product =>
  ({
    ...{ format: 1, name: 'ほしぞら加湿器', warranties: [], documents: [], editedAt: 1 },
    deadlines: deadlines.map((fields, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      name: '点検',
      ...fields,
    })),
  }) as unknown as Product;

const noon = (day: string) => Date.parse(`${day}T12:00:00+09:00`);

/** 種を決めた乱数。失敗したら同じ並びで直せる */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

describe('素朴に数えた答えと同じ', () => {
  const EDGES = [
    ...['2024-02-29', '2026-01-31', '2026-02-28', '2026-12-31', '2027-01-01'],
    ...['2027-02-28', '2028-02-28', '2028-02-29', '2028-03-01', '2029-02-28'],
  ];

  it.each(EDGES)('今日が %s のとき', (today) => {
    const next = random(Number(today.replaceAll('-', '')));
    for (let round = 0; round < 40; round += 1) {
      const plans = Array.from({ length: 1 + next(4) }, (): Plan => {
        const base = next(3) === 0 ? EDGES[next(EDGES.length)] : undefined;
        return {
          action: (['renew', 'auto', 'end'] as const)[next(3)] ?? 'end',
          dueOn: base ?? text(time(today) + (next(3000) - 1200) * DAY),
          months: [1, 2, 3, 6, 11, 12, 13, 24, 25, 60, 1200][next(11)] ?? 1,
          notice: Array.from({ length: next(4) }, () =>
            next(2) ? next(3651) : ([0, 1, 29, 30, 31, 365, 366, 730, 3650][next(9)] ?? 0),
          ),
        };
      });
      expect(reminderDays([record(plans)], noon(today)), JSON.stringify(plans)).toEqual(
        naive(plans, today),
      );
    }
  });
});

describe('壊れた値の入った記録', () => {
  const NOW = noon('2027-01-01');
  const due = { dueOn: '2027-03-31', action: 'renew' };

  it.each([0, -1, 1.5, 1201, 1e300])('月数が %s の自動は、記録の日の分だけ', (months) => {
    const product = record([{ ...due, action: 'auto', months, notice: [1] }]);
    expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
    expect(reminderDays([product], NOW)).toEqual(['2027-03-30']);
  });

  it('使えない日数は捨て、使える日数だけを数える', () => {
    const notice = [-1, -30, 0.5, 3651, 1e308, -0, 1, 1, 1];
    expect(reminderDays([record([{ ...due, notice }])], NOW)).toEqual(['2027-03-30', '2027-03-31']);
    expect(reminderDays([record([{ ...due, notice: [-1, 3651] }])], NOW)).toEqual([]);
  });

  it('知らない動きは、進めない', () => {
    const product = record([{ dueOn: '2020-01-01', action: 'monthly', months: 1, notice: [0] }]);
    expect(reminderDays([product], NOW)).toEqual([]);
  });

  it('とても古い日と、とても先の日でも終わる', () => {
    const plans = ['1900-01-31', '2999-12-31'].flatMap((dueOn) =>
      [1, 1200].map((months) => ({ action: 'auto', dueOn, months, notice: [0, 3650] })),
    );
    const days = reminderDays([record(plans)], NOW);
    expect(days.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))).toBe(true);
    expect(days).toContain('2027-01-31');
  });
});

describe('上限と大きな記録', () => {
  it('どの日を今日にしても、731 個までで、近い順、重なりなし、1 万バイト未満', () => {
    const all = Array.from({ length: 3651 }, (_, days) => days);
    const product = record([{ action: 'renew', dueOn: '2033-01-01', notice: all }]);
    for (const today of ['2027-02-28', '2027-03-01', '2028-02-28', '2028-02-29', '2028-03-01']) {
      const days = reminderDays([product, product], noon(today));
      expect(days.length, today).toBeLessThanOrEqual(MAX_REMINDER_DAYS);
      expect(days, today).toEqual([...new Set(days)].sort());
      expect(days[0]).toBe(today);
      expect(JSON.stringify(days).length).toBeLessThan(10_000);
    }
  });

  it('数が、うるう日を挟むと 731 個になる', () => {
    const all = Array.from({ length: 3651 }, (_, days) => days);
    const product = record([{ action: 'renew', dueOn: '2030-01-01', notice: all }]);
    expect(reminderDays([product], noon('2027-03-01'))).toHaveLength(731);
  });

  it('500 件に、毎月の期限が 20 ずつでも終わる', { timeout: 30_000 }, () => {
    const deadlines = Array.from({ length: 20 }, (_, index) => ({
      ...{ action: 'auto', months: 1, notice: [30, 7] },
      dueOn: `2000-01-${String(index + 1).padStart(2, '0')}`,
    }));
    const products = Array.from({ length: 500 }, () => record(deadlines));
    expect(reminderDays(products, noon('2027-01-01')).length).toBeGreaterThan(400);
  });
});
