// まとめた結果が読めることと、選んだ側の売買が残ることを、境界の値で壊しにいく
import { describe, expect, it } from 'vitest';
import { withCoinPer } from './coin.ts';
import { withFormat } from './currency.ts';
import { mergeProducts, type Side } from './merge.ts';
import {
  parseProduct,
  type Product,
  type StockSplit,
  type Trade,
  type TradeSum,
} from './product.ts';
import { shortHash } from './short-hash.ts';
import { settleSplits } from './stock-split-copy.ts';
import { stockSplitIdOf } from './stock-split-record.ts';
import { careIdOf, date, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const isReadable = (product: Product) =>
  parseProduct(JSON.stringify(product)).status === 'editable';

/** 重なりは、`sides` にあればその側、なければ `side` を選ぶ */
function merged(
  base: Product | null,
  mine: Product,
  theirs: Product,
  side: Side = 'mine',
  sides: Record<string, Side> = {},
) {
  const choices: Record<string, Side> = {};
  for (let round = 0; round < 5; round += 1) {
    const result = mergeProducts({ base, mine, theirs }, choices);
    if (result.status === 'merged') {
      expect(isReadable(result.product)).toBe(true);
      return result.product;
    }
    if (result.status !== 'conflicted') throw new Error(result.status);
    for (const { key } of result.conflicts) choices[key] = sides[key] ?? side;
  }
  throw new Error('選んでも進まない');
}

const lotIds = [careIdOf(1), careIdOf(2), careIdOf(3)] as const;
const [first, second, third] = lotIds;
const trade = (index: number): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: first, kind: 'buy', quantity: 1, price: 100 },
  on: date(new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10)),
});
const trades = Array.from({ length: 95 }, (_, index) => trade(index));
const plain: Product = {
  ...{ format: 1, kind: 'asset', name: '架空の銘柄', warranties: [], documents: [], editedAt: 1 },
  asset: { type: 'other' },
  lots: [{ id: first, quantity: 1 }],
};
const sortedIds = (product: Product) => product.trades?.map(({ id }) => id).sort();

describe('持ち方をそろえられない 2 台で、製品の削除が絡む', () => {
  const base: Product = { ...plain, trades: trades.slice(0, 60) };
  const converted = withCoinPer({ ...base, asset: { type: 'crypto', per: 1 } }, 10_000);
  if (!converted) throw new Error('直せない');
  const live: Product = { ...converted, lots: [{ id: first, quantity: 1234.5678 }] };
  const gone: Product = {
    ...foldTrades({ ...base, lots: [{ id: first, quantity: 2_000_000 }], trades }, 60),
    deletedAt: 10,
  };

  it.each([base, null])('削除を選んでも、残す側を選んでも、混ざらない (元の記録 %#)', (from) => {
    expect(gone.tradeFoldedIds).toHaveLength(5);
    for (const [mine, theirs, liveSide, goneSide] of [
      [live, gone, 'mine', 'theirs'],
      [gone, live, 'theirs', 'mine'],
    ] as const) {
      // 削除を選ぶ。持ち分と売買は、消した側のものになる
      const removed = merged(from, mine, theirs, goneSide);
      expect(removed.trades).toEqual(gone.trades);
      expect(removed.tradeSums).toEqual(gone.tradeSums);
      // 削除を選ばず、数は、残す側を選ぶ
      const restored = merged(from, mine, theirs, liveSide);
      expect(sortedIds(restored)).toEqual(sortedIds(live));
      expect(restored.tradeSums).toBeUndefined();
      expect(restored.tradeFoldedIds).toBeUndefined();
    }
  });
});

describe('通貨を替えた側と、まとめた側', () => {
  const yen: Product = { ...plain, asset: { type: 'etf' }, trades: trades.slice(0, 60) };
  const usd = withFormat({ ...yen, asset: { type: 'etf', currency: 'usd' } });

  it.each(['mine', 'theirs'] as const)('元と同じ通貨を選ぶと、値段も数も欠けない (%s)', (side) => {
    const folded = foldTrades({ ...yen, trades }, 60);
    const other = { ...usd, lots: [{ id: first, quantity: 2 }] };
    const [mine, theirs] = side === 'mine' ? [folded, other] : [other, folded];
    const kept = merged(yen, mine, theirs, side);
    expect(kept.trades).toEqual(folded.trades);
    expect(kept.tradeSums).toEqual(folded.tradeSums);
    expect(kept.tradeFoldedIds).toEqual(folded.tradeFoldedIds);
  });
});

describe('同じ ID の合計', () => {
  const sum = (id: string, lotId: string, amount = '1'): TradeSum => ({
    ...{ id, lotId, kind: 'buy', count: 1, quantity: '10000', amount },
    ...{ from: date('2025-01-01'), to: date('2025-01-02') },
  });
  const same = careIdOf(200);
  const base: Product = { ...plain, lots: lotIds.map((id) => ({ id, quantity: 1 })) };
  const withSums = (...tradeSums: TradeSum[]): Product => ({ ...base, tradeSums });
  const bySum = (product: Product) =>
    [...(product.tradeSums ?? [])].sort((a, b) => (a.lotId < b.lotId ? -1 : 1));

  it('3 つの持ち分にあっても、どれも残り、もう一度まとめても増えない', () => {
    const mine = withSums(sum(same, first), sum(same, third, '3'));
    const theirs = withSums(sum(same, second, '2'));
    for (const from of [base, null]) {
      const one = merged(from, mine, theirs);
      expect(bySum(one).map(({ lotId, amount }) => [lotId, amount])).toEqual([
        [first, '1'],
        [second, '2'],
        [third, '3'],
      ]);
      expect(new Set(bySum(one).map(({ id }) => id)).size).toBe(3);
      expect(bySum(merged(from, theirs, mine))).toEqual(bySum(one));
      // まとめた端末と、まだ前のままの端末
      for (const old of [mine, theirs]) {
        for (const again of [merged(old, one, old), merged(old, old, one)]) {
          expect(bySum(again)).toEqual(bySum(one));
        }
      }
      expect(bySum(merged(one, one, one))).toEqual(bySum(one));
      for (const old of [mine, theirs]) {
        const again = merged(null, one, old);
        expect(bySum(again)).toEqual(bySum(one));
      }
    }
  });

  it('替えた後の ID が、もうある合計と重なっても、数を落とさない', () => {
    const taken = shortHash(`${same} ${second}`);
    const mine = withSums(sum(same, first), sum(taken, third, '3'));
    const theirs = withSums(sum(same, second, '2'));
    const one = merged(base, mine, theirs);
    expect(bySum(one).map(({ amount }) => amount)).toEqual(['1', '2', '3']);
    expect(new Set(bySum(one).map(({ id }) => id)).size).toBe(3);
    // もうある合計の ID は、替えない
    expect(bySum(one)[2]?.id).toBe(taken);
    expect(bySum(merged(base, theirs, mine))).toEqual(bySum(one));
  });

  it('40 桁ちょうどは、そのまま残る', () => {
    const large = { ...sum(same, first, '9'.repeat(40)), quantity: '9'.repeat(40) };
    const one = merged(base, withSums(large), withSums(sum(same, second)));
    expect(bySum(one)[0]).toEqual(large);
  });

  it('持ち分をすべてなくしても、合計と重なった ID が残らず読める', () => {
    const mine = without(withSums(sum(same, first)), 'lots');
    const theirs = without(withSums(sum(same, second)), 'lots');
    expect(merged(base, mine, theirs).tradeSums ?? []).toEqual([]);
  });
});

describe('株式分割の日付に、範囲外の値段がある', () => {
  const on = date('2026-12-10');
  const day = date('2026-12-08');
  const split: StockSplit = { id: stockSplitIdOf(on), on, from: 1, to: 5, done: true, lots: [] };
  const good = (stock.quotes ?? []).slice(0, 1);

  it.each([0, -1, 1e300, 0.000_001])(
    'settleSplits を直接呼んでも、値段 %d の日付は 1 つ',
    (price) => {
      const bad = { on: day, price, checkedAt: 5 };
      for (const quotes of [
        [...good, bad],
        [bad, ...good],
      ]) {
        const once = settleSplits({ ...stock, stockSplits: [split], quotes });
        expect(once.quotes?.filter((quote) => quote.on === day)).toEqual([bad]);
        expect(isReadable(once)).toBe(true);
        expect(settleSplits(once)).toEqual(once);
      }
    },
  );

  it('直した値段を置いた端末と、範囲外の値段の端末をまとめる', () => {
    const base: Product = { ...stock, stockSplits: [split], quotes: good };
    const carried = settleSplits(base);
    expect(carried.quotes).toContainEqual(expect.objectContaining({ on: day }));
    for (const checkedAt of [0, 1, 5]) {
      const bad = { ...base, quotes: [...good, { on: day, price: 1e300, checkedAt }] };
      expect(isReadable(bad)).toBe(true);
      for (const from of [base, carried, null]) {
        for (const [mine, theirs] of [
          [carried, bad],
          [bad, carried],
        ] as const) {
          const quotes = merged(from, mine, theirs).quotes ?? [];
          expect(new Set(quotes.map((quote) => quote.on)).size).toBe(quotes.length);
        }
      }
    }
  });
});
