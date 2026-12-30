// まとめた結果から記録が消えず、必ず読める形になる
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
import { stockSplitIdOf } from './stock-split-record.ts';
import { careIdOf, date, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const isReadable = (product: Product) =>
  parseProduct(JSON.stringify(product)).status === 'editable';

/** 重なりは、すべて `side` を選ぶ */
function merged(base: Product | null, mine: Product, theirs: Product, side: Side = 'mine') {
  for (const each of [mine, theirs, ...(base ? [base] : [])]) expect(isReadable(each)).toBe(true);
  const choices: Record<string, Side> = {};
  for (let round = 0; round < 5; round += 1) {
    const result = mergeProducts({ base, mine, theirs }, choices);
    if (result.status === 'merged') {
      expect(isReadable(result.product)).toBe(true);
      return result.product;
    }
    if (result.status !== 'conflicted') throw new Error(result.status);
    for (const { key } of result.conflicts) choices[key] = side;
  }
  throw new Error('選んでも進まない');
}

const lotId = careIdOf(1);
const trade = (index: number): Trade => ({
  ...{ id: careIdOf(100 + index), lotId, kind: 'buy', quantity: 1, price: 100 },
  on: date(new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10)),
});
const trades = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => trade(from + index));
const lots = [{ id: lotId, quantity: 1 }];
const plain: Product = {
  ...{ format: 1, kind: 'asset', name: '架空の銘柄', warranties: [], documents: [], editedAt: 1 },
  ...{ asset: { type: 'other' }, lots },
};

describe('捨てる側の「まとめ済み ID」で、選んだ側の売買を消さない', () => {
  const base = { ...plain, trades: trades(60) };
  /** 値も残る 30 個を超えてまとめると、古いものは ID だけになる */
  const folded = (count: number, from: Product = base) =>
    foldTrades({ ...from, trades: trades(60 + count) }, 60);

  it.each([30, 31, 35, 60])('暗号資産の持ち方をそろえられない (%i 個)', (count) => {
    const converted = withCoinPer({ ...base, asset: { type: 'crypto', per: 1 } }, 10_000);
    if (!converted) throw new Error('直せない');
    // 片方は小数が細かく、もう片方は数が大きいので、どちらの持ち方にも直せない
    const mine = { ...converted, lots: [{ ...lots[0], id: lotId, quantity: 1234.5678 }] };
    const theirs = folded(count, { ...base, lots: [{ id: lotId, quantity: 2_000_000 }] });
    for (const from of [base, null]) {
      const kept = merged(from, mine, theirs);
      expect(kept.trades).toEqual(mine.trades);
      expect(kept.tradeSums).toBeUndefined();
      expect(kept.tradeFoldedIds).toBeUndefined();
      const swapped = merged(from, theirs, mine, 'theirs');
      expect(swapped.trades).toEqual(mine.trades);
      // 捨てる側を選べば、まとめたものが残る
      expect(merged(from, mine, theirs, 'theirs')).toMatchObject({
        tradeSums: theirs.tradeSums,
        ...(theirs.tradeFoldedIds && { tradeFoldedIds: theirs.tradeFoldedIds }),
      });
    }
  });

  it('片方が通貨を替えて、替えていないほうを選んだ', () => {
    const yen = { ...base, asset: { type: 'etf' } };
    const theirs = withFormat({ ...folded(35, yen), asset: { type: 'etf', currency: 'usd' } });
    const mine = { ...yen, lots: [{ id: lotId, quantity: 2 }] };
    expect(theirs.tradeFoldedIds).toHaveLength(5);
    const ids = new Set(merged(yen, mine, theirs).trades?.map(({ id }) => id));
    expect(base.trades.filter(({ id }) => !ids.has(id))).toEqual([]);
  });
});

it('元が分からず、片方がまとめた後に持ち分ごと消していても、残した側の売買を消さない', () => {
  const other = careIdOf(2);
  const both = { ...plain, lots: [...lots, { id: other, quantity: 1 }] };
  const extra = Array.from({ length: 2 }, (_, index) => ({
    ...{ ...trade(index), id: careIdOf(300 + index), lotId: other },
  }));
  const mine = { ...both, trades: [...trades(60), ...extra] };
  const { tradeSums = [], ...folded } = foldTrades(mine, 20);
  // 持ち分 1 を、売買と合計と一緒に消した
  const theirs = {
    ...folded,
    lots: both.lots.filter(({ id }) => id === other),
    trades: (folded.trades ?? []).filter((each) => each.lotId === other),
    tradeSums: tradeSums.filter((each) => each.lotId === other),
  };
  expect(theirs.tradeFoldedIds).toHaveLength(12);
  const ids = merged(null, mine, theirs)
    .trades?.filter((each) => each.lotId === lotId)
    .map(({ id }) => id);
  expect(ids).toEqual(trades(60).map(({ id }) => id));
});

it('分割の日付に範囲外の値段があっても、同じ日付の値段を 2 つにしない', () => {
  const on = date('2026-12-10');
  const split: StockSplit = { id: stockSplitIdOf(on), on, from: 1, to: 5, done: true, lots: [] };
  // 日本の株は、2 営業日前から分割の後の値段になる
  const bad = { on: date('2026-12-08'), price: 1e300, checkedAt: 5 };
  const base = { ...stock, stockSplits: [split] };
  const theirs = { ...base, quotes: [...(stock.quotes ?? []).slice(0, 1), bad] };
  const mine = { ...theirs, note: 'メモ', quotes: (stock.quotes ?? []).slice(0, 1) };
  for (const from of [mine, null]) {
    expect(merged(from, mine, theirs).quotes?.filter((quote) => quote.on === bad.on)).toEqual([
      bad,
    ]);
  }
});

describe('まとめた売買の合計が、壊れていても読める', () => {
  const sum = (id: number, lot: string, more: Partial<TradeSum> = {}): TradeSum => ({
    ...{ id: careIdOf(id), lotId: lot, kind: 'buy', count: 1, quantity: '10000', amount: '1' },
    ...{ from: date('2025-01-01'), to: date('2025-01-02'), ...more },
  });

  it('暗号資産の持ち方をそろえて、40 桁を超える', () => {
    const base = { ...plain, asset: { type: 'crypto', per: 1 } };
    const large = sum(200, lotId, { quantity: '9'.repeat(40) });
    const theirs = { ...base, lots: [{ id: lotId, quantity: 2 }], tradeSums: [large] };
    // 小数が細かく、もう片方を、こちらの大きい `per` に合わせるしかない
    const mine = {
      ...{ ...plain, asset: { type: 'crypto', per: 10_000 } },
      lots: [{ id: careIdOf(2), quantity: 1.5 }],
    };
    expect(merged(base, mine, theirs, 'theirs').tradeSums).toMatchObject([
      { quantity: '9'.repeat(40) },
    ]);
  });

  it('数を足すと、JSON に書けない大きさになる', () => {
    const wrong = { count: 1.7e308, unpriced: 1.7e308 };
    const [mine, theirs] = [200, 200].map((id, index) => ({
      ...plain,
      tradeSums: [sum(id, lotId, { ...wrong, amount: String(index) })],
    }));
    if (!mine || !theirs) throw new Error('ない');
    expect(merged(plain, mine, theirs).tradeSums).toMatchObject([
      { count: Number.MAX_SAFE_INTEGER, unpriced: Number.MAX_SAFE_INTEGER },
    ]);
  });

  it('同じ ID の合計が、2 つの持ち分にある。数を落とさず、どちらの端末でも同じになる', () => {
    const other = careIdOf(2);
    const base = { ...plain, lots: [...lots, { id: other, quantity: 1 }] };
    const entry = { id: careIdOf(300), sum: careIdOf(200), quantity: 1 };
    const [mine, theirs] = [lotId, other].map((lot) => ({
      ...base,
      tradeSums: [sum(200, lot)],
      tradeFolded: [entry],
    }));
    if (!mine || !theirs) throw new Error('ない');
    const all = [merged(base, mine, theirs), merged(base, theirs, mine)].map(
      ({ tradeSums = [], tradeFolded }) => {
        expect(tradeFolded).toEqual([entry]);
        return [...tradeSums].sort((a, b) => (a.lotId < b.lotId ? -1 : 1));
      },
    );
    expect(all[0]).toEqual(all[1]);
    expect(all[0]).toMatchObject([
      { id: careIdOf(200), lotId, quantity: '10000' },
      { lotId: other, quantity: '10000' },
    ]);
  });

  it('替えた ID がまた同じになる、細工した ID でも止まる', () => {
    // shortHash('000000000200 f7b318b113a2c') が '000000000200' になる組
    const crafted = 'f7b318b113a2c';
    const base = { ...plain, lots: [...lots, { id: crafted, quantity: 1 }] };
    const mine = { ...base, tradeSums: [sum(200, lotId)] };
    const theirs = { ...base, tradeSums: [sum(200, crafted)] };
    expect(shortHash(`${careIdOf(200)} ${crafted}`)).toBe(careIdOf(200));
    const ids = merged(base, mine, theirs).tradeSums?.map(({ id }) => id);
    expect(new Set(ids).size).toBe(2);
  });

  it('両方が持ち分だけをなくした売買を、2 つにして戻さない', () => {
    const base: Product = {
      ...{ ...plain, trades: trades(2), tradeSums: [sum(200, lotId)] },
      tradeFolded: [{ id: careIdOf(100), sum: careIdOf(200), quantity: 1 }],
    };
    const left = without(base, 'lots');
    expect(
      merged(base, left, left)
        .trades?.map(({ id }) => id)
        .sort(),
    ).toEqual([careIdOf(100), careIdOf(101)]);
  });
});
