// 暗号資産の持ち方が 2 台で違っても、重ねた後の枚数と値段が、入れたときと同じになることを確かめる
// (docs/assets.md の「暗号資産」の「重なり」)。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addLot, setQuote, withAsset } from './asset-record.ts';
import { perOf } from './asset.ts';
import { shownPrice, shownQuantity, storedPrice, storedQuantity } from './coin.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { careIdOf, date, stock, without } from './test-support.ts';

const blank: Product = {
  ...without(stock, 'asset', 'lots', 'quotes', 'dividends', 'dividendLog', 'trades', 'benefits'),
  name: '架空コイン',
  asset: { type: 'other' },
};

/** 1 枚を単位にした値。片方の持ち方にしか収まらないものも混ぜる */
const entry = fc.record({
  quantity: fc.constantFrom(0.000_000_01, 0.25, 3, 1234.5678, 5_000_000),
  price: fc.constantFrom(0.000_000_000_1, 0.5, 200, 1500, 9_000_000),
});
const edit = fc.record({
  /** 数と値段を消して、持ち方を選び直す */
  switchTo: fc.option(fc.boolean(), { nil: undefined }),
  lot: fc.option(entry, { nil: undefined }),
  quote: fc.option(entry, { nil: undefined }),
  renames: fc.boolean(),
});
type Edit = typeof edit extends fc.Arbitrary<infer Value> ? Value : never;

/** 持ち分と値段を足す。持ち方に収まらない値は、入れられないので足さない */
function added(product: Product, number: number, { lot, quote }: Edit): Product {
  let next = product;
  if (lot) {
    const quantity = storedQuantity(next.asset, lot.quantity);
    const cost = storedPrice(next.asset, lot.price);
    if (quantity !== undefined && cost !== undefined) {
      const changed = addLot(next, { id: careIdOf(number), quantity, cost }, number);
      if (typeof changed !== 'string') next = changed;
    }
  }
  const price = quote && storedPrice(next.asset, quote.price);
  if (price !== undefined) {
    const on = date(`2026-10-${String(number).padStart(2, '0')}`);
    const changed = setQuote(next, { on, price, checkedAt: number }, number);
    if (typeof changed !== 'string') next = changed;
  }
  return next;
}

function edited(from: Product, number: number, change: Edit): Product {
  let next = from;
  if (change.switchTo !== undefined) {
    const emptied: Product = { ...without(next, 'quotes', 'trades'), lots: [] };
    const changed = withAsset(
      emptied,
      { type: 'crypto', code: 'KKK', cheapCoin: change.switchTo },
      number,
    );
    if (typeof changed !== 'string') next = changed;
  }
  next = added(next, number, change);
  return change.renames ? { ...next, note: `直し ${String(number)}`, editedAt: number } : next;
}

/** 持ち分と値段を、1 枚を単位にして見たもの */
const shown = ({ asset, lots = [], quotes = [] }: Product) =>
  new Map<string, readonly number[]>([
    ...lots.map(
      ({ id, quantity, cost = 0 }) =>
        [id, [shownQuantity(asset, quantity), shownPrice(asset, cost)]] as const,
    ),
    ...quotes.map(({ on, price }) => [on, [shownPrice(asset, price)]] as const),
  ]);

const OTHER = { mine: 'theirs', theirs: 'mine' } as const;
function settle(base: Product, mine: Product, theirs: Product, choice: Side) {
  const first = mergeProducts({ base, mine, theirs });
  if (first.status !== 'conflicted') return { asked: false, result: first };
  const choices = Object.fromEntries(first.conflicts.map(({ key }) => [key, choice]));
  return { asked: true, result: mergeProducts({ base, mine, theirs }, choices) };
}

it('持ち方が違っても、残る持ち分と値段は、入れたときと同じ枚数と値段。入れ替えても同じ', async () => {
  const input = fc.record({
    cheapCoin: fc.boolean(),
    start: edit,
    mine: edit,
    theirs: edit,
    choice: fc.constantFrom<Side>('mine', 'theirs'),
  });
  await fc.assert(
    fc.property(input, ({ cheapCoin, start, mine: left, theirs: right, choice }) => {
      const coin = withAsset(blank, { type: 'crypto', code: 'KKK', cheapCoin }, 1);
      if (typeof coin === 'string') throw new Error(coin);
      const base = added(coin, 1, start);
      const [mine, theirs] = [edited(base, 2, left), edited(base, 3, right)];
      const { asked, result } = settle(base, mine, theirs, choice);
      const reversed = settle(base, theirs, mine, OTHER[choice]);
      expect(reversed.asked).toBe(asked);
      if (result.status !== 'merged' || reversed.result.status !== 'merged') {
        return expect.fail(`${result.status} ${reversed.result.status}`);
      }
      const { product } = result;
      expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
      expect(shown(reversed.result.product)).toEqual(shown(product));
      expect(perOf(reversed.result.product.asset)).toBe(perOf(product.asset));
      // どれも、入れた側の枚数と値段のまま。違う単位の数は混ざらない
      const sources = [shown(base), shown(mine), shown(theirs)];
      for (const [key, value] of shown(product)) {
        expect(sources.flatMap((source) => source.get(key) ?? [])).toEqual(
          expect.arrayContaining([...value]),
        );
        expect(sources.map((source) => source.get(key))).toContainEqual(value);
      }
      // 聞かずにまとめたなら、どちらが足したものも残る
      if (!asked) {
        for (const side of [mine, theirs]) {
          for (const key of shown(side).keys()) {
            if (!shown(base).has(key)) expect([...shown(product).keys()]).toContain(key);
          }
        }
      }
    }),
  );
});
