// 片方が、売買をまとめてから持ち分ごと消し、もう片方の直しで持ち分が戻っても、売買が黙って減らない
// (docs/assets.md の「まとめ方」)。値は架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { removeLot } from './asset-record.ts';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, stock } from './test-support.ts';
import { foldTrades, withoutStaleFolds } from './trade-fold.ts';

const [KEPT, LOT] = [careIdOf(1), careIdOf(2)];
const base: Product = {
  ...stock,
  lots: [KEPT, LOT].map((id) => ({ id, quantity: 10_000, cost: 10 })),
};
const tradesOf = (lotId: string, first: number, count: number): Trade[] =>
  Array.from({ length: count }, (_, index) => ({
    ...{ id: careIdOf(first + index), lotId, on: addDays(date('2024-01-01'), index) },
    ...{ kind: 'buy' as const, quantity: 1 + (index % 7), price: 5 + (index % 3) },
  }));
const withTrades = (product: Product, ...added: readonly Trade[]): Product => ({
  ...product,
  trades: [...(product.trades ?? []), ...added],
});
/** 画面が持ち分を直したことにする */
const edited = (product: Product, quantity: number): Product => ({
  ...product,
  lots: product.lots?.map((lot) => (lot.id === LOT ? { ...lot, quantity } : lot)) ?? [],
});
const removed = (product: Product): Product => {
  const result = removeLot(product, LOT, 5000);
  return typeof result === 'string' ? expect.fail(result) : result;
};

/** 重なりは、自分の側を選ぶ */
function merged(from: Product | null, mine: Product, theirs: Product): Product {
  const versions = { base: from, mine, theirs };
  let result = mergeProducts(versions);
  if (result.status === 'conflicted') {
    const choices = Object.fromEntries(result.conflicts.map(({ key }) => [key, 'mine' as const]));
    result = mergeProducts(versions, choices);
  }
  if (result.status !== 'merged') return expect.fail(result.status);
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}
/** 持ち分と、買ったか売ったかごとの、件数・数・額 */
function totals({ trades = [], tradeSums = [] }: Product) {
  const found: Record<string, [number, number, number]> = {};
  const add = (key: string, count: number, quantity: number, amount: number) => {
    const [counted, units, paid] = found[key] ?? [0, 0, 0];
    found[key] = [counted + count, units + quantity, paid + amount];
  };
  for (const { lotId, kind, quantity, price = 0 } of trades) {
    add(`${lotId} ${kind}`, 1, quantity, quantity * price);
  }
  for (const { lotId, kind, count, quantity, amount } of tradeSums) {
    add(`${lotId} ${kind}`, count, Number(quantity) / 1e4, Number(amount) / 1e8);
  }
  return found;
}
/** 売買に触れずに、2 台が別々の所を直して重ねる */
const touched = (product: Product, times: number): Product => {
  let now = product;
  for (let time = 0; time < times; time += 1) {
    const name = `ほしぞら ${String(time)}`;
    now = merged(now, { ...now, name }, { ...now, nickname: name });
  }
  return now;
};

describe('まとめて消した持ち分が、もう片方の直しで戻ったとき', () => {
  const start = withTrades(base, ...tradesOf(LOT, 200, 40), ...tradesOf(KEPT, 400, 5));
  const gone = removed(foldTrades(start, 0));
  const mine = edited(start, 9000);

  it('前提: 消した側に、消した持ち分の売買の ID だけが残っている', () => {
    const lost = gone.tradeFoldedIds?.filter((id) => id < careIdOf(400)) ?? [];
    expect(lost.length).toBeGreaterThan(0);
    expect(gone.tradeSums?.every(({ lotId }) => lotId === KEPT)).toBe(true);
  });

  it.each([
    ['分かる', start],
    ['分からない', null],
  ])('元の記録が%sとき、何度重ねても、戻った売買は消えない', (_, from) => {
    const first = merged(from, mine, gone);
    expect(totals(first)).toEqual(totals(start));
    expect(totals(touched(first, 3))).toEqual(totals(start));
    // 戻った売買は、またまとめられる
    expect(totals(foldTrades(first, 0))).toEqual(totals(start));
  });

  it('前の版が残した、並びにあるのにまとめたことになっている記録も、減らさずに直る', () => {
    const stale: Product = {
      ...start,
      tradeSums: gone.tradeSums ?? [],
      tradeFoldedIds: start.trades?.slice(0, 20).map(({ id }) => id) ?? [],
      tradeFolded: tradesOf(LOT, 220, 10).map(({ id, quantity }) => ({
        ...{ id, quantity, sum: careIdOf(999) },
      })),
      trades: tradesOf(LOT, 200, 40),
    };
    const after = touched(stale, 2);
    expect(totals(after)).toEqual(totals(stale));
    expect(withoutStaleFolds(after)).toBe(after);
    expect(totals(foldTrades(stale, 0))).toEqual(totals(stale));
  });

  it('前の版が残した印を外して、ID が上限より少なくなっても、忘れた売買があることは分かる', () => {
    const [shared, own] = [tradesOf(KEPT, 400, 3), tradesOf(KEPT, 500, 95)];
    const from = withTrades(base, ...shared);
    // 忘れるほど多くまとめた後で、並びにある売買の印が、ID の場所を取っている
    const folded = foldTrades(withTrades(from, ...own), 0);
    const listed = tradesOf(LOT, 700, 20);
    const theirs: Product = {
      ...withTrades(folded, ...listed),
      tradeFoldedIds: [...(folded.tradeFoldedIds?.slice(20) ?? []), ...listed.map(({ id }) => id)],
    };
    const mine = foldTrades(from, 0);
    const all = totals(withTrades(from, ...own, ...listed));
    expect(totals(merged(from, mine, theirs))).toEqual(all);
    expect(totals(merged(from, theirs, mine))).toEqual(all);
  });

  it('合計に入っている売買の値は、並びに同じ ID があっても外さない', () => {
    const [trade] = tradesOf(LOT, 200, 1) as [Trade];
    const folded = foldTrades(withTrades(base, trade), 0);
    const both = { ...folded, trades: [trade] };
    expect(withoutStaleFolds(both)).toBe(both);
  });
});

it('元の記録でまとめてあり、相手の並びに戻っている売買は、並びに残す', () => {
  const start = withTrades(base, ...tradesOf(LOT, 200, 3), ...tradesOf(KEPT, 400, 2));
  // 1 台がまとめて送り、もう 1 台が持ち分を消し、3 台目が、まとめる前の記録で持ち分を直した
  const folded = foldTrades(start, 0);
  const back = merged(start, edited(start, 9000), removed(folded));
  expect(back.trades?.filter(({ lotId }) => lotId === LOT)).toHaveLength(3);
  const away = withTrades(folded, ...tradesOf(KEPT, 500, 1));
  const all = withTrades(start, ...tradesOf(KEPT, 500, 1));
  expect(totals(merged(folded, away, back))).toEqual(totals(all));
  expect(totals(merged(folded, back, away))).toEqual(totals(all));
});

it('並びに残した売買には、まとめた印を残さず、次にまとめても読めて、2 度数えない', () => {
  const start = withTrades(base, ...tradesOf(LOT, 200, 3), ...tradesOf(KEPT, 400, 2));
  const folded = foldTrades(start, 0);
  const back = merged(start, edited(start, 9000), removed(folded));
  // まとめた 1 台が、同じ持ち分に売買を足してまとめていたので、印の指す合計は残っている
  const more = foldTrades(withTrades(folded, ...tradesOf(LOT, 300, 1)), 0);
  const all = withTrades(start, ...tradesOf(LOT, 300, 1));
  for (const product of [merged(folded, more, back), merged(folded, back, more)]) {
    expect(totals(product)).toEqual(totals(all));
    const again = foldTrades(product, 0);
    expect(parseProduct(JSON.stringify(again)).status).toBe('editable');
    expect(totals(again)).toEqual(totals(all));
    const [mine, theirs] = [700, 800].map((first) =>
      foldTrades(withTrades(product, ...tradesOf(LOT, first, 1)), 0),
    ) as [Product, Product];
    expect(totals(merged(product, mine, theirs))).toEqual(
      totals(withTrades(all, ...tradesOf(LOT, 700, 1), ...tradesOf(LOT, 800, 1))),
    );
  }
});

it('同じ数と値段の別々の売買をまとめて、合計がぴったり同じでも、同じものとみなさない', () => {
  // ほかの持ち分を多くまとめたので、値が残っていない。覚えている ID だけが違う
  const [shared, others] = [tradesOf(KEPT, 1000, 1), tradesOf(LOT, 1500, 31)];
  const from = foldTrades(withTrades(base, ...shared), 0);
  const sides = [2000, 3000].map((first) =>
    foldTrades(withTrades(from, ...tradesOf(KEPT, first, 1), ...others), 0),
  );
  const [mine, theirs] = sides as [Product, Product];
  const sumsOf = ({ tradeSums = [] }: Product) => tradeSums.filter(({ lotId }) => lotId === KEPT);
  expect(sumsOf(mine)).toEqual(sumsOf(theirs));
  expect(mine.tradeFolded?.every(({ id }) => id >= careIdOf(1500) && id < careIdOf(2000))).toBe(
    true,
  );
  const kept = [...shared, ...tradesOf(KEPT, 2000, 1), ...tradesOf(KEPT, 3000, 1)];
  const found = totals(merged(from, mine, removed(theirs)))[`${KEPT} buy`];
  expect(found).toEqual(totals(withTrades(base, ...kept))[`${KEPT} buy`]);
});

it('片方が持ち分を消し、もう片方が直しても、直した側の売買がちょうど 1 度だけ残り、まとめ直しても減らない', async () => {
  const count = fc.nat({ max: 70 });
  const parts = fc.record({
    shared: fc.tuple(count, count),
    first: count,
    left: fc.tuple(count, count),
    right: fc.tuple(count, count),
    keeps: fc.tuple(count, count),
    isSwapped: fc.boolean(),
  });
  await fc.assert(
    fc.property(parts, ({ shared, first, left, right, keeps, isSwapped }) => {
      const at = (offset: number, [kept, lot]: readonly [number, number]) => [
        ...tradesOf(KEPT, offset, kept),
        ...tradesOf(LOT, offset + 500, lot),
      ];
      const start = foldTrades(withTrades(base, ...at(1000, shared)), first);
      const gone = removed(foldTrades(withTrades(start, ...at(2000, left)), keeps[0]));
      const other = edited(foldTrades(withTrades(start, ...at(3000, right)), keeps[1]), 9000);
      const product = isSwapped ? merged(start, gone, other) : merged(start, other, gone);
      const all = withTrades(
        base,
        ...at(1000, shared),
        ...at(3000, right),
        ...tradesOf(KEPT, 2000, left[0]),
      );
      expect(totals(product)).toEqual(totals(all));
      expect(totals(touched(product, 2))).toEqual(totals(all));
    }),
  );
});
