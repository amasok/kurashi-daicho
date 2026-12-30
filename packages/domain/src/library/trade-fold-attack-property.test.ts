// 合計の足し引きを壊しにいく: 重さの違う金、消した・直した売買との組み合わせ、入れた合計のない tradeFolded
// (docs/assets.md の「まとめ方」)。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, dollar, gold } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOT = careIdOf(1);
const lots = [{ id: LOT, quantity: 1000, cost: 10 }];
const WEIGHTS = [100, 500, 1000] as const;

const part = fc.record({
  day: fc.oneof(fc.nat({ max: 3 }), fc.nat({ max: 60 })),
  isSale: fc.boolean(),
  quantity: fc.integer({ min: 1, max: 50 }),
  price: fc.option(fc.integer({ min: 1, max: 900 }), { nil: undefined }),
  usdSen: fc.option(fc.integer({ min: 10_000, max: 20_000 }), { nil: undefined }),
  weight: fc.constantFrom(...WEIGHTS),
});
type Part = typeof part extends fc.Arbitrary<infer Value> ? Value : never;
const tradeOf = (
  number: number,
  { day, isSale, quantity, price, usdSen, weight }: Part,
  isGold: boolean,
): Trade => ({
  ...{ id: careIdOf(100 + number), lotId: LOT, on: addDays(date('2025-01-01'), day) },
  ...{ kind: isSale ? ('sell' as const) : ('buy' as const), quantity },
  ...(price !== undefined && { price }),
  ...(isGold ? { weight } : usdSen !== undefined && { usdSen }),
});

const units = (value: number): bigint => BigInt(value * 10_000);
/** 買ったか売ったかと重さごとの、合計のすべての項目 */
function totals({ trades = [], tradeSums = [] }: Product) {
  const found: Record<string, bigint[]> = {};
  const add = (key: string, values: bigint[]) => {
    found[key] = values.map((value, index) => value + (found[key]?.[index] ?? 0n));
  };
  for (const { kind, weight = 0, quantity, price, usdSen } of trades) {
    const amount = units(quantity) * units(price ?? 0);
    add(`${kind} ${String(weight)}`, [
      ...[1n, units(quantity), amount, price === undefined ? 1n : 0n],
      ...[amount * BigInt(usdSen ?? 0), price !== undefined && usdSen === undefined ? 1n : 0n],
    ]);
  }
  for (const sum of tradeSums) {
    const { kind, weight = 0, unpriced = 0, yen = '0', unrated = 0 } = sum;
    // 円の資産の合計には、レートのことを書かない
    add(`${kind} ${String(weight)}`, [
      ...[BigInt(sum.count), BigInt(sum.quantity), BigInt(sum.amount), BigInt(unpriced)],
      ...[BigInt(yen), BigInt(unrated)],
    ]);
  }
  return found;
}
/** ドル建てでなければ、レートの 2 項目は比べない */
const compared = (product: Product, isGold: boolean) =>
  Object.fromEntries(
    Object.entries(totals(product)).map(([key, values]) => [
      key,
      isGold ? values.slice(0, 4) : values,
    ]),
  );

function merged(from: Product, mine: Product, theirs: Product): Product {
  const versions = { base: from, mine, theirs };
  const asked = mergeProducts(versions);
  // 値がまだ並びに残る売買を、2 台が別々の値段に直していれば、人に聞く。どちらを選んでもよい
  const keys = asked.status === 'conflicted' ? asked.conflicts.map(({ key }) => key) : [];
  const result = mergeProducts(versions, Object.fromEntries(keys.map((key) => [key, 'mine'])));
  if (result.status !== 'merged') return expect.fail(JSON.stringify(result));
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}
const baseOf = (isGold: boolean): Product => ({ ...(isGold ? gold : dollar), lots });

it('重さの違う金を、3 台が足してまとめ、順に重ねても、重さごとの合計がずれない', async () => {
  const input = fc.record({
    shared: fc.array(part, { maxLength: 70 }),
    added: fc.tuple(...[0, 1, 2].map(() => fc.array(part, { maxLength: 7 }))),
    keeps: fc.tuple(fc.nat({ max: 50 }), fc.nat({ max: 50 }), fc.nat({ max: 50 })),
    first: fc.nat({ max: 70 }),
  });
  await fc.assert(
    fc.property(input, ({ shared, added, keeps, first }) => {
      const base = baseOf(true);
      const start = shared.map((each, index) => tradeOf(index, each, true));
      const from = foldTrades({ ...base, trades: start }, Math.max(0, start.length - first));
      const own = added.map((parts, side) =>
        parts.map((each, index) => tradeOf(1000 * (side + 1) + index, each, true)),
      );
      const [a, b, c] = own.map((trades, side) =>
        foldTrades({ ...from, trades: [...(from.trades ?? []), ...trades] }, keeps[side] ?? 0),
      ) as [Product, Product, Product];
      const all = compared({ ...base, trades: [...start, ...own.flat()] }, true);
      const ab = merged(from, a, b);
      expect(compared(merged(from, ab, c), true)).toEqual(all);
      expect(compared(merged(from, c, ab), true)).toEqual(all);
    }),
  );
});

const removal = fc.record({
  parts: fc.array(part, { minLength: 1, maxLength: 60 }),
  mine: fc.nat({ max: 60 }),
  theirs: fc.nat({ max: 60 }),
  removed: fc.array(fc.nat({ max: 59 }), { maxLength: 6 }),
  repriced: fc.array(fc.nat({ max: 59 }), { maxLength: 6 }),
  isGold: fc.boolean(),
});

it('片方が消した売買を、もう片方がまとめていれば数え、どちらもまとめていなければ数えない', async () => {
  await fc.assert(
    fc.property(removal, ({ parts, mine, theirs, removed, isGold }) => {
      const base = baseOf(isGold);
      const trades = parts.map((each, index) => tradeOf(index, each, isGold));
      const from = { ...base, trades };
      const gone = new Set(removed.flatMap((index) => trades[index]?.id ?? []));
      const folded = foldTrades(from, Math.min(mine, trades.length));
      const rest = { ...base, trades: trades.filter(({ id }) => !gone.has(id)) };
      const other = foldTrades(rest, theirs);
      const inMine = new Set((folded.trades ?? []).map(({ id }) => id));
      // 消していないものと、消したが、まとめた側があるもの
      const expected = trades.filter(({ id }) => !gone.has(id) || !inMine.has(id));
      for (const product of [merged(from, folded, other), merged(from, other, folded)]) {
        expect(compared(product, isGold)).toEqual(compared({ ...base, trades: expected }, isGold));
      }
    }),
  );
});

it('片方が値段を直した売買を、もう片方がまとめていれば、まとめた値を、そうでなければ直した値を数える', async () => {
  await fc.assert(
    fc.property(removal, ({ parts, mine, repriced, isGold }) => {
      const base = baseOf(isGold);
      const trades = parts.map((each, index) => tradeOf(index, each, isGold));
      const from = { ...base, trades };
      const changed = new Set(repriced.flatMap((index) => trades[index]?.id ?? []));
      const edited = trades.map((trade) =>
        changed.has(trade.id) ? { ...trade, price: 9999 } : trade,
      );
      const folded = foldTrades(from, Math.min(mine, trades.length));
      const listed = new Set((folded.trades ?? []).map(({ id }) => id));
      const expected = trades.map((trade, index) =>
        listed.has(trade.id) ? (edited[index] as Trade) : trade,
      );
      const other = { ...base, trades: edited };
      for (const product of [merged(from, folded, other), merged(from, other, folded)]) {
        expect(compared(product, isGold)).toEqual(compared({ ...base, trades: expected }, isGold));
      }
    }),
  );
});

/** 前の版が残す形。`mask` に当たる値は、ない合計を指す */
const strayed = (product: Product, mask: readonly number[]): Product => ({
  ...product,
  ...(product.tradeFolded && {
    tradeFolded: product.tradeFolded.map((entry, index) =>
      mask.includes(index) ? { ...entry, sum: careIdOf(999_000 + index) } : entry,
    ),
  }),
});

it('入れた合計のない tradeFolded が両方にあっても、2 度数えず、抜かさない', async () => {
  const mask = fc.array(fc.nat({ max: 29 }), { maxLength: 30 });
  const input = fc.record({
    parts: fc.array(part, { minLength: 1, maxLength: 60 }),
    mine: fc.nat({ max: 60 }),
    theirs: fc.nat({ max: 60 }),
    masks: fc.tuple(mask, mask),
  });
  await fc.assert(
    fc.property(input, ({ parts, mine, theirs, masks }) => {
      const from = { ...baseOf(false), trades: parts.map((each, i) => tradeOf(i, each, false)) };
      const [a, b] = [mine, theirs].map((keep, side) =>
        strayed(foldTrades(from, Math.min(keep, parts.length)), masks[side] ?? []),
      ) as [Product, Product];
      for (const product of [merged(from, a, b), merged(from, b, a)]) {
        expect(totals(product)).toEqual(totals(from));
        // どちらかがまとめた ID は、忘れない。忘れると、次に送る台の分を 2 度数える
        const kept = new Set([
          ...(product.tradeFoldedIds ?? []),
          ...(product.tradeFolded ?? []).map(({ id }) => id),
          ...(product.trades ?? []).map(({ id }) => id),
        ]);
        expect(from.trades.filter(({ id }) => !kept.has(id))).toEqual([]);
      }
    }),
  );
});

it('値が残らないほど多くの金の売買を、値段を直してまとめても、重さごとの件数と数は変わらない', async () => {
  const input = fc.record({
    parts: fc.array(part, { minLength: 40, maxLength: 80 }),
    keeps: fc.tuple(fc.nat({ max: 8 }), fc.nat({ max: 8 })),
    repriced: fc.tuple(...[0, 1].map(() => fc.array(fc.nat({ max: 79 }), { maxLength: 10 }))),
  });
  await fc.assert(
    fc.property(input, ({ parts, keeps, repriced }) => {
      const base = baseOf(true);
      const trades = parts.map((each, index) => tradeOf(index, each, true));
      const from = { ...base, trades };
      const [a, b] = keeps.map((keep, side) => {
        const changed = new Set((repriced[side] ?? []).map((index) => trades[index]?.id));
        const edited = trades.map((trade) =>
          changed.has(trade.id) && trade.price !== undefined
            ? { ...trade, price: 1000 + side }
            : trade,
        );
        return foldTrades({ ...base, trades: edited }, keep);
      }) as [Product, Product];
      // 件数、数、値段のない数。値段のあるものだけを直したので、額のほかは、どちらを選んでも同じ
      const counts = (product: Product) =>
        Object.fromEntries(
          Object.entries(totals(product)).map(([key, [count, quantity, , unpriced]]) => [
            key,
            [count, quantity, unpriced],
          ]),
        );
      for (const product of [merged(from, a, b), merged(from, b, a)]) {
        expect(counts(product)).toEqual(counts(from));
      }
    }),
  );
});
