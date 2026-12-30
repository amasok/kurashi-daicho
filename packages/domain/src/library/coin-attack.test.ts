// 暗号資産の単位を壊しにいく (docs/assets.md の「暗号資産」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addLot, setQuote, withAsset } from './asset-record.ts';
import type { Asset, Product, TradeSum } from './product.ts';
import {
  CHEAP_COIN_PER,
  FINE_COIN_PER,
  shownPrice,
  shownQuantity,
  storedPrice,
  storedQuantity,
  withCoinPer,
} from './coin.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { careIdOf, date, stock, without } from './test-support.ts';

const FINE: Asset = { type: 'crypto', per: FINE_COIN_PER };
const CHEAP: Asset = { type: 'crypto', per: CHEAP_COIN_PER };

const done = <T extends object>(changed: T | string | undefined): T => {
  if (changed === undefined || typeof changed === 'string') throw new Error(String(changed));
  return changed;
};
const need = (value: number | undefined): number => {
  if (value === undefined) throw new Error('細かすぎる');
  return value;
};
const blank: Product = {
  ...without(stock, 'asset', 'lots', 'quotes', 'dividends', 'dividendLog', 'trades', 'benefits'),
  name: '架空コイン',
  asset: { type: 'other' },
};
const coin = (cheapCoin = false): Product =>
  done(withAsset(blank, { type: 'crypto', code: 'KKK', cheapCoin }, 1));
/** 1 枚を単位にした数・買値・値段を入れる */
function held(product: Product, quantity: number, cost: number, price: number, n = 1): Product {
  const { asset } = product;
  const lot = done<Product>(
    addLot(
      product,
      {
        id: careIdOf(n),
        quantity: need(storedQuantity(asset, quantity)),
        cost: need(storedPrice(asset, cost)),
      },
      n,
    ),
  );
  return done<Product>(
    setQuote(
      lot,
      { on: date('2026-12-25'), price: need(storedPrice(asset, price)), checkedAt: n },
      n,
    ),
  );
}
/** 持ち分ごとの、1 枚を単位にした数と、評価額・買った額 */
const amounts = (product: Product) =>
  heldLots(product)
    .map((lot) => {
      const { value, cost } = lotFigures(product, lot, product.quotes?.at(-1)?.price);
      const quantity = shownQuantity(product.asset, lot.quantity ?? 0);
      return { id: lot.id, quantity, value, cost };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

/** 売買をまとめた合計のある記録。数は 0.0001 を 1、額は 0.00000001 を 1 とする整数 */
function summed(product: Product, quantity: number, price: number): Product {
  const { asset } = product;
  const q = BigInt(Math.round(need(storedQuantity(asset, quantity)) * 10_000));
  const p = BigInt(Math.round(need(storedPrice(asset, price)) * 10_000));
  const sum: TradeSum = {
    ...{ id: careIdOf(50), lotId: careIdOf(1), kind: 'buy' },
    ...{ from: date('2026-01-01'), to: date('2026-02-01'), count: 3 },
    ...{ quantity: q.toString(), amount: (q * p).toString() },
  };
  return { ...product, tradeSums: [sum] };
}

describe('境目の数の往復', () => {
  it.each([
    [FINE, 0.000_000_01],
    [FINE, 0.000_000_99],
    [FINE, 0.3],
    [FINE, 999_999.999],
    [FINE, 999_999.9999],
    [CHEAP, 0.0001],
    [CHEAP, 9_999_999_999],
  ] as const)('数 %j %d', (asset, quantity) => {
    expect(shownQuantity(asset, need(storedQuantity(asset, quantity)))).toBe(quantity);
  });

  it('0.00000001 刻みの大きい数と、安い値段を、乱れなく往復する', () => {
    for (let index = 0; index < 5000; index += 1) {
      const quantity = Number(`${String(99_999_000_000_000 - index * 104_729)}e-8`);
      expect(shownQuantity(FINE, need(storedQuantity(FINE, quantity)))).toBe(quantity);
      const price = Number(`${String(9_999_999_999 - index * 1_000_003)}e-10`);
      expect(shownPrice(CHEAP, need(storedPrice(CHEAP, price)))).toBe(price);
    }
  });

  it.each([
    [FINE, 999_999.999_900_01],
    [FINE, 1_000_000],
    [FINE, -0.000_000_01],
    [FINE, Number.POSITIVE_INFINITY],
    [FINE, 1e-9],
    [CHEAP, 10_000_000_000],
  ] as const)('数 %j %d は断る', (asset, quantity) => {
    expect(storedQuantity(asset, quantity)).toBeUndefined();
  });

  it.each([1e-11, 1000, 999.999_999_1, 1e21, -1])('安い値段 %d は断る', (price) => {
    expect(storedPrice(CHEAP, price)).toBeUndefined();
  });
});

describe('per の違う 2 つをまとめる', () => {
  const both = (base: Product | null, mine: Product, theirs: Product) => {
    const results = [
      mergeProducts({ base, mine, theirs }),
      mergeProducts({ base, mine: theirs, theirs: mine }),
    ].map((result) => {
      if (result.status !== 'merged') throw new Error(JSON.stringify(result));
      return { per: result.product.asset?.per, amounts: amounts(result.product) };
    });
    expect(results[0]).toEqual(results[1]);
    const [first] = results;
    if (!first) throw new Error('結果がない');
    return first;
  };

  it('両方に持ち分があれば、額を変えずに、順によらず同じになる', () => {
    const mine = held(coin(), 12.5, 400, 500, 1);
    const theirs = held(coin(true), 3_000, 0.5, 500, 2);
    const merged = both(coin(), mine, theirs);
    expect(merged.amounts).toEqual([
      { id: careIdOf(1), quantity: 12.5, value: 6250, cost: 5000 },
      { id: careIdOf(2), quantity: 3000, value: 1_500_000, cost: 1500 },
    ]);
  });

  it('base がなくても、同じ中身を別の持ち方で持っていれば、聞かずに同じになる', () => {
    const mine = held(coin(), 12.5, 400, 500);
    const theirs = done<Product>(withCoinPer(mine, CHEAP_COIN_PER));
    expect(both(null, mine, theirs).amounts).toEqual(amounts(mine));
  });

  it('売買の合計があっても、換算で額が変わらず、戻せる', () => {
    const product = summed(held(coin(), 12.5, 400, 500), 2, 450);
    const cheap = done<Product>(withCoinPer(product, CHEAP_COIN_PER));
    expect(amounts(cheap)).toEqual(amounts(product));
    expect(withCoinPer(cheap, FINE_COIN_PER)).toEqual(product);
  });

  it('売買の合計のあるものと、ほかの持ち方を、まとめても同じになる', () => {
    const mine = summed(held(coin(), 12.5, 400, 500), 2, 450);
    const theirs = coin(true);
    const merged = both(coin(), mine, theirs);
    expect(merged.amounts).toEqual(amounts(mine));
  });
});
