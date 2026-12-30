// 現金・預金の残高を 2 台でばらばらに直して、まとめる。中身は架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { removeBalance, setBalance } from './balance.ts';
import type { CalendarDate } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { type Balance, MAX_QUOTES, type Product } from './product.ts';

const day = (index: number) =>
  new Date(Date.UTC(2024, 0, 1 + index * 7)).toISOString().slice(0, 10) as CalendarDate;
const amount = fc.nat({ max: 3 });
const balances = fc
  .uniqueArray(fc.tuple(fc.nat({ max: 79 }), amount), { selector: ([on]) => on, maxLength: 40 })
  .map((found): Balance[] =>
    found.map(([on, value]) => ({ on: day(on), amount: value, checkedAt: 1 })),
  );
const operation = fc.record({
  on: fc.nat({ max: 79 }),
  amount: fc.option(amount),
  at: fc.integer({ min: 2, max: 9 }),
});
const operations = fc.array(operation, { maxLength: 8 });

type Operation = typeof operation extends fc.Arbitrary<infer Value> ? Value : never;
const apply = (product: Product, all: readonly Operation[]): Product =>
  all.reduce((each, { on, amount: value, at }) => {
    if (value === null) return removeBalance(each, day(on), at);
    const next = setBalance(each, { on: day(on), amount: value }, at);
    return typeof next === 'string' ? each : next;
  }, product);

describe('2 台の残高をまとめる', () => {
  it('どちらから見ても同じで、日付は重ならず、40 個までで、いちばん新しいものは残る', async () => {
    await fc.assert(
      fc.property(balances, operations, operations, (start, first, second) => {
        const base: Product = {
          ...{ format: 5, kind: 'asset', name: 'ゆきだるま口座', asset: { type: 'cash' } },
          ...{ warranties: [], documents: [], editedAt: 1, balances: start },
        };
        const [mine, theirs] = [apply(base, first), apply(base, second)];
        const one = mergeProducts({ base, mine, theirs });
        const other = mergeProducts({ base, mine: theirs, theirs: mine });
        if (one.status !== 'merged' || other.status !== 'merged') throw new Error('聞かれた');
        const kept = one.product.balances ?? [];
        expect(other.product.balances ?? []).toEqual(kept);
        expect(one.product.format).toBe(5);
        expect(new Set(kept.map(({ on }) => on)).size).toBe(kept.length);
        expect(kept.length).toBeLessThanOrEqual(MAX_QUOTES);
        // 両方が持っている、いちばん後の日は、間引かれない
        const theirDays = new Set((theirs.balances ?? []).map(({ on }) => on));
        const newest = [...(mine.balances ?? []), ...(theirs.balances ?? [])]
          .map(({ on }) => on)
          .sort()
          .at(-1);
        if (newest && theirDays.has(newest) && mine.balances?.some(({ on }) => on === newest)) {
          expect(kept.at(-1)?.on).toBe(newest);
        }
      }),
    );
  });
});
