// その日の株数 (`quantityOn`) と、優待の月の振り分け (`benefitMonths`) を、素朴な計算と突き合わせる。値は架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { benefitMonths, benefitYear } from './benefit.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { quantityOn } from './holding.ts';
import type { Lot, Product, StockSplit, Trade } from './product.ts';
import { careIdOf, date } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const START = date('2024-01-01');
const DAYS = 40;
const dayAt = (at: number): CalendarDate => addDays(START, at);
const LOT = careIdOf(1);

const events = fc.array(
  fc.record({
    kind: fc.constantFrom('buy', 'sell', 'adjust'),
    at: fc.nat({ max: DAYS }),
    quantity: fc.integer({ min: 1, max: 60 }),
  }),
  { maxLength: 12 },
);
const splits = fc.uniqueArray(
  fc.record({
    at: fc.nat({ max: DAYS }),
    ratio: fc.constantFrom([1, 2], [1, 3], [2, 1], [5, 1], [2, 3]),
    // 当てていない持ち分は、分割の後の数で入れたもの
    isCounted: fc.boolean(),
  }),
  { maxLength: 2, selector: ({ at }) => at },
);
const history = fc.record({
  start: fc.integer({ min: 1, max: 100 }),
  boughtAt: fc.option(fc.nat({ max: 10 }), { nil: undefined }),
  events,
  splits,
});
type History = typeof history extends fc.Arbitrary<infer Value> ? Value : never;

function productOf({ start, boughtAt, events: made, splits: cut }: History) {
  const lot: Lot = {
    ...{ id: LOT, quantity: start },
    ...(boughtAt !== undefined && { boughtOn: dayAt(boughtAt) }),
  };
  // 買った日より前の売買は、ないものにする
  const trades = made
    .filter(({ at }) => at >= (boughtAt ?? 0))
    .map(({ kind, at, quantity }, index): Trade => ({
      ...{ id: careIdOf(100 + index), lotId: LOT, on: dayAt(at), kind, quantity },
    }));
  // アメリカの株は、効力の出る日がそのまま値段の日になる
  const stockSplits = cut
    .filter(({ at }) => at > (boughtAt ?? -1))
    .map(({ at, ratio: [from = 1, to = 1], isCounted }, index): StockSplit => ({
      ...{ id: careIdOf(500 + index), on: dayAt(at), from, to, done: true },
      lots: isCounted ? [{ id: LOT }] : [],
    }));
  const product: Product = {
    ...{ format: 1, kind: 'asset', name: 'ほしぞら海外', asset: { type: 'stock-foreign' } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...{ lots: [lot], trades, stockSplits },
  };
  return { product, lot, trades, stockSplits };
}

/** 記録を 1 日ずつ当てるだけの、素朴な計算。分割、買い、売り、実際の数の順 */
function naive({ product, lot, trades, stockSplits }: ReturnType<typeof productOf>) {
  const rank = { split: -1, buy: 0, sell: 1, adjust: 2 } as const;
  const steps = [
    ...trades.map((each) => ({
      ...{ on: each.on, id: each.id, quantity: each.quantity, from: 1, to: 1 },
      kind: each.kind as 'buy' | 'sell' | 'adjust',
    })),
    ...stockSplits
      .filter(({ lots }) => lots?.length)
      .map(({ on, id, from, to }) => ({
        ...{ on, id, from, to, quantity: 0 },
        kind: 'split' as const,
      })),
  ].sort(
    (a, b) => a.on.localeCompare(b.on) || rank[a.kind] - rank[b.kind] || a.id.localeCompare(b.id),
  );
  let held = lot.quantity;
  let isBroken = false;
  const states = steps.map(({ on, kind, quantity, from, to }) => {
    const before = isBroken ? undefined : held;
    // 整数の数なら、分割の端数は切り捨てる
    if (kind === 'split') held = Math.floor((held * to) / from);
    else if (kind === 'buy') held += quantity;
    else if (kind === 'sell') {
      held -= quantity;
      if (held < 0) isBroken = true;
    } else {
      held = quantity;
      isBroken = false;
    }
    return { on, kind, before, after: isBroken ? undefined : held };
  });
  return (on: CalendarDate) => {
    if (product.lots?.[0]?.boughtOn !== undefined && lot.boughtOn && lot.boughtOn > on) return 0;
    const past = states.filter((state) => state.on <= on);
    const now = past.length > 0 ? past.at(-1)?.after : lot.quantity;
    // 当てていない分割より前の数は、分からない
    const isBeforeEntry = stockSplits.some((split) => !split.lots?.length && split.on > on);
    const isUnsure =
      isBeforeEntry ||
      states.some(
        (state) =>
          state.on > on &&
          (state.after === undefined || (state.kind === 'adjust' && state.after !== state.before)),
      );
    return { now, isUnsure };
  };
}

describe('その日の株数', () => {
  it('買い・売り・実際の数・分割を混ぜても、素朴な計算と合い、決められない日は undefined にする', async () => {
    await fc.assert(
      fc.property(history, fc.nat({ max: DAYS + 2 }), (made, at) => {
        const built = productOf(made);
        const on = dayAt(at);
        const expected = naive(built)(on);
        const found = quantityOn(built.product, built.lot, on);
        if (expected === 0) expect(found).toBe(0);
        else if (expected.isUnsure || expected.now === undefined) expect(found).toBeUndefined();
        else expect(found).toBe(expected.now);
      }),
      { numRuns: 2000 },
    );
  });

  it('古い売買を合計にまとめても、違う数は返さない', async () => {
    await fc.assert(
      fc.property(history, fc.nat({ max: DAYS + 2 }), fc.nat({ max: 6 }), (made, at, keep) => {
        const built = productOf(made);
        const on = dayAt(at);
        const before = quantityOn(built.product, built.lot, on);
        const folded = foldTrades(built.product, keep);
        const after = quantityOn(folded, built.lot, on);
        if (before !== undefined && after !== undefined) expect(after).toBe(before);
        // まとめた合計の外の日で、分割が合計の中になければ、まとめる前と同じく戻せる
        const sums = folded.tradeSums ?? [];
        const isClear = sums.every(
          ({ from, to }) =>
            (on < from || on >= to) && built.stockSplits.every((s) => !(from < s.on && s.on <= to)),
        );
        const isAdjustInside = built.trades.some(
          (trade) =>
            trade.kind === 'adjust' &&
            sums.some(({ from, to }) => from <= trade.on && trade.on <= to),
        );
        if (isClear && !isAdjustInside) expect(after).toBe(before);
      }),
      { numRuns: 2000 },
    );
  });
});

const benefits = fc.array(
  fc.record({
    kind: fc.constantFrom('amount', 'percent', 'yearly'),
    months: fc.array(fc.integer({ min: 0, max: 13 }), { maxLength: 14 }),
    value: fc.integer({ min: 1, max: 100_000 }),
    least: fc.integer({ min: 1, max: 300 }),
  }),
  { maxLength: 4 },
);
const lots = fc.array(
  fc.record({
    holder: fc.constantFrom('はると', 'みお', undefined),
    quantity: fc.integer({ min: 1, max: 1000 }),
    isKept: fc.boolean(),
  }),
  { maxLength: 6 },
);

it('優待を月に分けた額と、月の決まらない額を足すと、残した持ち分の円になる', async () => {
  await fc.assert(
    fc.property(benefits, lots, (given, held) => {
      const whole = benefitYear(
        {
          ...{ kind: 'asset', asset: { type: 'stock-jp' } },
          benefits: given.map(({ kind, months, value, least }, index) => ({
            ...{ id: careIdOf(index), name: '架空の券', kind, months, spend: 1_000_000 },
            steps: [{ quantity: least, value: kind === 'percent' ? value % 101 : value }],
          })),
        },
        held.map(({ holder, quantity }) => ({ quantity, ...(holder !== undefined && { holder }) })),
      );
      const parts = [true, false].map((wanted) =>
        benefitMonths(whole, (index) => held[index]?.isKept === wanted),
      );
      let total = 0;
      for (const { byMonth, undated } of parts) {
        // 画面が読むのは、1 月から 12 月までだけ
        const read = byMonth.slice(0, 12);
        expect(read).toHaveLength(12);
        for (const yen of [...read, undated]) {
          expect(Number.isSafeInteger(yen) && yen >= 0).toBe(true);
        }
        total += undated + read.reduce((all, yen) => all + yen, 0);
      }
      expect(total).toBe(whole.yen);
    }),
    { numRuns: 2000 },
  );
});
