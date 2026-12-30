// 暗号資産の単位を壊しにいく (docs/assets.md の「暗号資産」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addLot, setQuote, withAsset } from './asset-record.ts';
import type { Product } from './product.ts';
import { shownQuantity, storedPrice, storedQuantity } from './coin.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { careIdOf, date, stock, without } from './test-support.ts';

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

describe('per の違う 2 つをまとめる', () => {
  it('どちらの持ち方にも直せない 2 つを、黙ってまとめて単位を混ぜない', () => {
    // 片方は 8 桁の枚数、もう片方は 100 万枚を超える。どちらの持ち方にも直せない
    const base = coin();
    const mine = held(coin(), 0.000_000_01, 100, 200, 1);
    const theirs = held(coin(true), 5_000_000_000, 0.001, 0.002, 2);
    const expected = new Map(
      [...amounts(mine), ...amounts(theirs)].map(({ id, quantity }) => [id, quantity]),
    );
    const first = mergeProducts({ base, mine, theirs });
    const choices =
      first.status === 'conflicted'
        ? Object.fromEntries(first.conflicts.map(({ key }) => [key, 'mine' as const]))
        : {};
    const result = mergeProducts({ base, mine, theirs }, choices);
    if (result.status !== 'merged') return;
    for (const { id, quantity } of amounts(result.product)) {
      expect([id, quantity]).toEqual([id, expected.get(id)]);
    }
  });
});
