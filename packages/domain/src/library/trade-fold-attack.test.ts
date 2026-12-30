// まとめた数の境目と、細工した合計 (docs/assets.md の「まとめ方」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type Trade, type TradeSum } from './product.ts';
import { careIdOf, date, dollar } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOT = careIdOf(1);
const base: Product = { ...dollar, lots: [{ id: LOT, quantity: 1000, cost: 10 }] };

/** 値段のないもの、レートのないものも混ぜる */
const tradeOf = (index: number): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: LOT, on: addDays(date('2024-01-01'), index >> 2) },
  ...{ kind: index % 7 < 5 ? ('buy' as const) : ('sell' as const), quantity: index + 1 },
  ...(index % 5 !== 0 && { price: 10 + (index % 11) }),
  ...(index % 3 !== 0 && { usdSen: 14_000 + index }),
});

function totals({ trades = [], tradeSums = [] }: Product) {
  const found: Record<string, bigint[]> = {};
  const add = (key: string, values: bigint[]) => {
    found[key] = values.map((value, index) => value + (found[key]?.[index] ?? 0n));
  };
  for (const { kind, quantity, price, usdSen } of trades) {
    const amount = BigInt(quantity) * BigInt(price ?? 0) * 100_000_000n;
    add(kind, [
      ...[1n, BigInt(quantity) * 10_000n, amount, price === undefined ? 1n : 0n],
      ...[amount * BigInt(usdSen ?? 0), price !== undefined && usdSen === undefined ? 1n : 0n],
    ]);
  }
  for (const { kind, unpriced = 0, yen = '0', unrated = 0, ...sum } of tradeSums) {
    add(kind, [
      ...[BigInt(sum.count), BigInt(sum.quantity), BigInt(sum.amount), BigInt(unpriced)],
      ...[BigInt(yen), BigInt(unrated)],
    ]);
  }
  return found;
}

function merged(from: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') return expect.fail(JSON.stringify(result));
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}

describe('値の残る 30 個と、ID の残る 90 個の境目', () => {
  const counts = [1, 29, 30, 31, 89, 90, 91];
  const from = { ...base, trades: Array.from({ length: 91 }, (_, index) => tradeOf(index)) };
  const folded = (count: number): Product => foldTrades(from, 91 - count);
  // 元の記録は、まとめる前のもの。どれも消していない
  it.each(counts.flatMap((mine) => counts.map((theirs) => [mine, theirs] as const)))(
    '%i 個と %i 個をまとめた 2 台',
    (mine, theirs) => {
      expect(totals(merged(from, folded(mine), folded(theirs)))).toEqual(totals(from));
    },
  );
});

const sum = (number: number, part: Partial<TradeSum> = {}): TradeSum => ({
  ...{ id: careIdOf(5000 + number), lotId: LOT, kind: 'buy' },
  ...{ from: date('2024-01-01'), to: date('2024-02-01') },
  ...{ count: 1, quantity: '10000', amount: '100000000' },
  ...part,
});
const many = (length: number, part: (index: number) => Partial<TradeSum>): TradeSum[] =>
  Array.from({ length }, (_, index) => sum(index, part(index)));

const crafted: Record<string, Partial<Product>> = {
  '合計が 400 個': { tradeSums: many(400, () => ({})) },
  'ありえない合計が 400 個': { tradeSums: many(400, (i) => ({ unpriced: i % 2 ? 2 : -1 })) },
  '同じ ID の合計が 300 個': { tradeSums: many(300, () => ({ id: careIdOf(5000) })) },
  件数が合わない: { tradeSums: many(5, (i) => ({ count: i * 1000 })) },
  負と大きすぎる件数: {
    tradeSums: many(6, (i) => ({ count: [-5, 1e300, 0][i % 3] ?? 0, unrated: -1e300 })),
  },
  桁の上限の額: {
    tradeSums: many(4, () => ({ quantity: '9'.repeat(40), yen: '9'.repeat(40) })),
  },
  '値が 500 個で、指す先が半分ない': {
    tradeSums: many(10, () => ({})),
    tradeFolded: Array.from({ length: 500 }, (_, i) => ({
      ...{ id: careIdOf(7000 + i), sum: careIdOf(5000 + (i % 20)), quantity: -1e300, price: 1e300 },
    })),
  },
  '同じ ID の値': {
    tradeSums: many(2, () => ({})),
    tradeFolded: Array.from({ length: 100 }, () => ({
      ...{ id: careIdOf(7000), sum: careIdOf(5000), quantity: 1, price: 1, usdSen: -1 },
    })),
  },
};

describe('細工した合計でも、例外を投げず、読める形で返す', () => {
  const normal = foldTrades(
    { ...base, trades: Array.from({ length: 40 }, (_, index) => tradeOf(index)) },
    5,
  );
  it.each(Object.entries(crafted))('%s', (_, part) => {
    const broken: Product = { ...base, ...part };
    for (const from of [base, broken, normal, null]) {
      for (const [mine, theirs] of [
        [broken, normal],
        [normal, broken],
        [broken, { ...broken, tradeSums: broken.tradeSums?.slice(1) ?? [] }],
      ] as const) {
        const versions = { base: from, mine, theirs };
        const asked = mergeProducts(versions);
        const keys = asked.status === 'conflicted' ? asked.conflicts.map(({ key }) => key) : [];
        const result = mergeProducts(versions, Object.fromEntries(keys.map((k) => [k, 'mine'])));
        if (result.status !== 'merged') return expect.fail(result.status);
        expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
      }
    }
  });
});
