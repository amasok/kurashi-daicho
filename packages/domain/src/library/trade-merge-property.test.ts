// 2 台が別々にまとめた売買を合わせる決まりを、性質で確かめる (docs/assets.md の「まとめ方」)。
// 「2 台で別々にまとめても、2 重に数えず、抜けもしない」。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import { heldLots } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { MAX_FOLDED_TRADE_IDS, parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, dollar } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOTS = [careIdOf(1), careIdOf(2)];
/** 円の額とレートの項目も確かめられるように、ドル建てにする */
const base: Product = { ...dollar, lots: LOTS.map((id) => ({ id, quantity: 1000, cost: 10 })) };

const part = fc.record({
  // 同じ日に、同じことの合計がいくつもできるように、狭い期間にも寄せる
  day: fc.oneof(fc.nat({ max: 3 }), fc.nat({ max: 60 })),
  lot: fc.nat({ max: 1 }),
  isSale: fc.boolean(),
  price: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
  usdSen: fc.option(fc.integer({ min: 10_000, max: 20_000 }), { nil: undefined }),
});
type Part = typeof part extends fc.Arbitrary<infer Value> ? Value : never;
/** 数を 2 の累乗にはせず、番号ごとに違う数にする。1 つでも抜けるか重なると、合計が変わる */
const tradeOf = (number: number, { day, lot, isSale, price, usdSen }: Part): Trade => ({
  ...{ id: careIdOf(100 + number), lotId: LOTS[lot] ?? '', on: addDays(date('2025-01-01'), day) },
  ...{ kind: isSale ? 'sell' : 'buy', quantity: number + 1 },
  ...(price !== undefined && { price }),
  ...(usdSen !== undefined && { usdSen }),
});

const versions = (max: number, maxAdded = 6) =>
  fc
    .record({
      parts: fc.array(part, { maxLength: max }),
      left: fc.array(part, { maxLength: maxAdded }),
      right: fc.array(part, { maxLength: maxAdded }),
      folds: fc.tuple(fc.nat({ max: 60 }), fc.nat({ max: 60 }), fc.nat({ max: 60 })),
    })
    .map(({ parts, left, right, folds: [first, mine, theirs] }) => {
      const [start, own, other] = [
        parts.map((each, index) => tradeOf(index, each)),
        left.map((each, index) => tradeOf(200 + index, each)),
        right.map((each, index) => tradeOf(300 + index, each)),
      ];
      const from = foldTrades({ ...base, trades: start }, Math.max(0, start.length - first));
      const edited = (added: readonly Trade[], count: number): Product => {
        const trades = [...(from.trades ?? []), ...added];
        return foldTrades({ ...from, trades }, Math.max(0, trades.length - count));
      };
      return {
        from,
        mine: edited(own, mine),
        theirs: edited(other, theirs),
        all: { ...base, trades: [...start, ...own, ...other] },
      };
    });

const units = (value: number): bigint => BigInt(value * 10_000);
/** 持ち分と、買ったか売ったかごとの、合計のすべての項目。並びに残るものと、合計に入ったものを合わせる */
function totals({ trades = [], tradeSums = [] }: Product) {
  const found = new Map<string, Record<string, bigint>>();
  const add = (key: string, values: Record<string, bigint>) => {
    const old = found.get(key) ?? {};
    const added = Object.entries(values).map(([name, value]) => [name, (old[name] ?? 0n) + value]);
    found.set(key, Object.fromEntries(added) as Record<string, bigint>);
  };
  for (const { lotId, kind, quantity, price, usdSen } of trades) {
    const amount = units(quantity) * units(price ?? 0);
    add(`${lotId} ${kind}`, {
      ...{ count: 1n, quantity: units(quantity), amount },
      unpriced: price === undefined ? 1n : 0n,
      yen: amount * BigInt(usdSen ?? 0),
      unrated: price !== undefined && usdSen === undefined ? 1n : 0n,
    });
  }
  for (const { lotId, kind, unpriced = 0, yen = '0', unrated = 0, ...sum } of tradeSums) {
    add(`${lotId} ${kind}`, {
      ...{ count: BigInt(sum.count), quantity: BigInt(sum.quantity), amount: BigInt(sum.amount) },
      ...{ unpriced: BigInt(unpriced), yen: BigInt(yen), unrated: BigInt(unrated) },
    });
  }
  return Object.fromEntries([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
}
/** いまの数と、丸めていない平均の買値 */
const holdings = (product: Product) =>
  heldLots(product).map(({ id, quantity, unitCost }) => {
    if (!unitCost) return { id, quantity };
    const divisor = divisorOf(unitCost.top, unitCost.bottom);
    return { id, quantity, cost: [unitCost.top / divisor, unitCost.bottom / divisor] };
  });
const divisorOf = (a: bigint, b: bigint): bigint => (b === 0n ? a : divisorOf(b, a % b));

function merged(from: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') return expect.fail(JSON.stringify(result));
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}

it('上のデータに、値が残らず ID だけになるほど多くまとめたものが入っている', async () => {
  const found = await fc.sample(versions(50), { numRuns: 200 });
  expect(found.some(({ mine }) => (mine.tradeFoldedIds ?? []).length > 0)).toBe(true);
});

it('2 台が別々に足してまとめても、どの売買も、ちょうど 1 度だけ数える', async () => {
  await fc.assert(
    fc.property(versions(50), ({ from, mine, theirs, all }) => {
      expect(totals(merged(from, mine, theirs))).toEqual(totals(all));
      expect(totals(merged(from, theirs, mine))).toEqual(totals(all));
    }),
  );
});

it('同じ売買を、2 台が違うところまでまとめても、数と平均の買値は、まとめる前と同じ', async () => {
  const folds = fc.record({
    parts: fc.array(part, { maxLength: 60 }),
    mine: fc.nat({ max: 60 }),
    theirs: fc.nat({ max: 60 }),
    isKnown: fc.boolean(),
  });
  await fc.assert(
    fc.property(folds, ({ parts, mine, theirs, isKnown }) => {
      const from = { ...base, trades: parts.map((each, index) => tradeOf(index, each)) };
      const product = merged(
        isKnown ? from : null,
        foldTrades(from, Math.min(mine, parts.length)),
        foldTrades(from, Math.min(theirs, parts.length)),
      );
      expect(holdings(product)).toEqual(holdings(from));
      expect(totals(product)).toEqual(totals(from));
    }),
  );
});

it('元の記録が分からなくても、まとめた売買を、2 度数えず、抜かさない', async () => {
  await fc.assert(
    fc.property(versions(30, 45), ({ mine, theirs, all }) => {
      // 忘れた ID と、どちらにも値が残っていないものは、確かめられない (docs/assets.md)
      const [own, other] = [mine, theirs].map(({ tradeFoldedIds = [] }) => tradeFoldedIds);
      fc.pre(Math.max(own?.length ?? 0, other?.length ?? 0) < MAX_FOLDED_TRADE_IDS);
      fc.pre(!own?.some((id) => other?.includes(id)));
      // 片方にしかない売買は、足したのか消したのか分からないので、人に聞く。足したほうを選んだことにする
      const result = mergeProducts({ base: null, mine, theirs });
      const choices =
        result.status === 'conflicted'
          ? Object.fromEntries(
              result.conflicts.map(({ key }) => {
                const isMine = mine.trades?.some(({ id }) => key === `trade:${id}`);
                return [key, isMine ? 'mine' : 'theirs'] as const;
              }),
            )
          : {};
      const done = mergeProducts({ base: null, mine, theirs }, choices);
      if (done.status !== 'merged') return expect.fail(done.status);
      expect(totals(done.product)).toEqual(totals(all));
    }),
  );
});
