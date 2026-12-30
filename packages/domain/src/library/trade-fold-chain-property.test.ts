// 3 台が順に重ねても、まとめた売買をちょうど 1 度だけ数える (docs/assets.md の「まとめ方」)。
// まとめた ID を忘れるほど多い数も混ぜる。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import type { Product, Trade } from './product.ts';
import { careIdOf, date, stock } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOT = careIdOf(1);
const base: Product = { ...stock, lots: [{ id: LOT, quantity: 1000, cost: 10 }] };
const dated = (first: number, count: number, from: string): Trade[] =>
  Array.from({ length: count }, (_, index) => ({
    ...{ id: careIdOf(100 + first + index), lotId: LOT, on: addDays(date(from), index) },
    ...{ kind: 'buy' as const, quantity: first + index, price: 100 },
  }));
const totals = ({ trades = [], tradeSums = [] }: Product) => ({
  count: trades.length + tradeSums.reduce((all, each) => all + each.count, 0),
  quantity:
    trades.reduce((all, each) => all + BigInt(each.quantity * 10_000), 0n) +
    tradeSums.reduce((all, each) => all + BigInt(each.quantity), 0n),
});
function merged(from: Product | null, mine: Product, theirs: Product) {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') return expect.fail(JSON.stringify(result));
  return result.product;
}

it('3 台が別々に足してまとめ、順に重ねても、どの売買もちょうど 1 度だけ数える', async () => {
  const sizes = fc.record({
    shared: fc.integer({ min: 0, max: 130 }),
    added: fc.tuple(fc.nat({ max: 70 }), fc.nat({ max: 70 }), fc.nat({ max: 70 })),
    keeps: fc.tuple(fc.nat({ max: 40 }), fc.nat({ max: 40 }), fc.nat({ max: 40 })),
    first: fc.nat({ max: 130 }),
  });
  await fc.assert(
    fc.property(sizes, ({ shared, added, keeps, first }) => {
      const start = dated(1, shared, '2024-01-01');
      const from = foldTrades({ ...base, trades: start }, Math.max(0, shared - first));
      const own = added.map((count, side) => dated(1000 * (side + 1), count, '2025-01-01'));
      const sides = own.map((trades, side) =>
        foldTrades({ ...from, trades: [...(from.trades ?? []), ...trades] }, keeps[side] ?? 0),
      );
      const [a, b, c] = sides as [Product, Product, Product];
      const all = totals({ ...base, trades: [...start, ...own.flat()] });
      const ab = merged(from, a, b);
      expect(totals(ab)).toEqual(
        totals({ ...base, trades: [...start, ...own.slice(0, 2).flat()] }),
      );
      expect(totals(merged(from, ab, c))).toEqual(all);
      expect(totals(merged(from, c, ab))).toEqual(all);
    }),
  );
});
