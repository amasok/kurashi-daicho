// まとめで前の額に戻った配当の予定に、続けて当てた分割を順に当てる (docs/assets.md の「株式分割・併合」の「重なり」)。
// 値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import type { Product } from './product.ts';
import { addStockSplit, withSplitDividends } from './stock-split-record.ts';
import { careIdOf, date, stock } from './test-support.ts';

const at = { today: date('2026-12-30'), now: Date.parse('2026-12-30T03:00:00Z') };
const paying = (amount: number): Product => ({
  ...stock,
  dividends: [
    {
      ...{ id: careIdOf(51), amount, month: 6 },
      checkedAt: Date.parse('2025-01-05T00:00:00Z'),
    },
  ],
});
const amountOf = ({ dividends = [] }: Product) => dividends[0]?.amount;

/** 併合で元に戻る組み合わせと、割り切れないものを混ぜる */
const ratio = fc.constantFrom([1, 2], [2, 1], [1, 5], [5, 1], [1, 3], [3, 1], [1, 10], [10, 1]);

it('途中のどの額に戻っても、何度直し直しても、続けて当てた後の額になる', async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom<number>(0.0001, 1, 7, 40, 1000),
      fc.array(ratio, { minLength: 1, maxLength: 6 }),
      (amount, ratios) => {
        let product = paying(amount);
        const seen = [amount];
        for (const [index, [from = 1, to = 1]] of ratios.entries()) {
          // 分割の間は、同じ分割とみなされないように離す
          const on = addDays(date('2026-01-15'), index * 40);
          const next = addStockSplit(product, { on, from, to }, at);
          // 数が大きくなりすぎる組み合わせは、断られる
          fc.pre(typeof next !== 'string');
          product = next;
          seen.push(amountOf(product) ?? 0);
        }
        const last = amountOf(product);
        for (const old of seen) {
          const back: Product = {
            ...product,
            dividends: (product.dividends ?? []).map((each) => ({ ...each, amount: old })),
          };
          const fixed = withSplitDividends(back);
          expect(amountOf(fixed)).toBe(last);
          expect(amountOf(withSplitDividends(fixed))).toBe(last);
        }
      },
    ),
  );
});

it('前後の額がつながらない分割があっても、もう 1 度直して動く額にはしない', async () => {
  const amount = fc.integer({ min: 1, max: 5 });
  const changes = fc.array(fc.record({ before: amount, after: amount }), { maxLength: 5 });
  await fc.assert(
    fc.property(amount, changes, (start, parts) => {
      const product: Product = {
        ...paying(start),
        stockSplits: parts.map((change, index) => ({
          ...{ id: careIdOf(60 + index), on: addDays(date('2026-01-15'), index * 40) },
          ...{ from: 1, to: 2, checkedAt: at.now, done: true as const },
          dividends: [{ id: careIdOf(51), ...change }],
        })),
      };
      const fixed = withSplitDividends(product);
      expect(withSplitDividends(fixed)).toEqual(fixed);
    }),
  );
});
