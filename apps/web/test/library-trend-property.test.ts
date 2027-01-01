// 推移の、いつも成り立つこと (docs/assets.md の「推移」)。中身もレートも架空のもの
import type { CalendarDate, Lot, Product, StockSplit, Trade } from '@torisetsu/domain/library';
import { addDays } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import {
  trendMonths,
  type TrendMonth,
  trendOf,
} from '../src/contexts/library/application/trend.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const START = '2024-01-01' as CalendarDate;
/** うるう日をまたぐ、1 年と少し */
const DAYS = 400;
const dayAt = (at: number): CalendarDate => addDays(START, at);
const TODAY = dayAt(DAYS);
const RATES: readonly UsdRate[] = Array.from({ length: DAYS / 5 + 1 }, (_, index) => ({
  ...{ on: dayAt(index * 5), sen: 14_000 + ((index * 37) % 900) },
}));
const id = (number: number) => String(number).padStart(12, '0');
const HOLDERS = ['はると', 'みお', undefined] as const;
const TYPES = ['stock-foreign', 'fund', 'gold', 'crypto', 'cash', 'mmf'] as const;

const at = fc.nat({ max: DAYS });
const price = fc.integer({ min: 1, max: 9999 });
const dated = fc.uniqueArray(fc.record({ at, price }), {
  maxLength: 8,
  selector: (each) => each.at,
});
const lotOf = fc.record({
  holder: fc.constantFrom(...HOLDERS),
  quantity: fc.integer({ min: 1, max: 99 }),
  cost: fc.option(price, { nil: undefined }),
  boughtAt: fc.option(at, { nil: undefined }),
  trades: fc.array(
    fc.record({
      ...{ at, quantity: fc.integer({ min: 1, max: 60 }) },
      kind: fc.constantFrom('buy', 'buy', 'sell', 'adjust'),
      price: fc.option(price, { nil: undefined, freq: 8 }),
    }),
    { maxLength: 6 },
  ),
});
const material = fc.record({
  type: fc.constantFrom(...TYPES),
  isDollars: fc.boolean(),
  lots: fc.array(lotOf, { minLength: 1, maxLength: 3 }),
  dated,
  split: fc.option(fc.record({ at, to: fc.constantFrom(2, 3, 5) }), { nil: undefined }),
  parted: fc.option(
    fc.record({ at, how: fc.constantFrom('sold', 'given'), amount: fc.option(price) }),
    { nil: undefined, freq: 5 },
  ),
});
type Material = typeof material extends fc.Arbitrary<infer Value> ? Value : never;
const materials = fc.array(material, { minLength: 1, maxLength: 4 });

/** @param isPlain 数を後から直したものと、手放したものを入れない */
function entryFrom(given: Material, index: number, isPlain: boolean): ProductEntry {
  const isAccount = given.type === 'cash' || given.type === 'mmf';
  const isDollars = given.isDollars && (isAccount || given.type === 'stock-foreign');
  const lots = given.lots.map(({ holder, quantity, cost, boughtAt }, number): Lot => ({
    ...{ id: id(number), quantity },
    ...(holder !== undefined && { holder }),
    ...(cost !== undefined && { cost }),
    ...(boughtAt !== undefined && { boughtOn: dayAt(boughtAt) }),
    // 買った日がなければ、いまのレートで補うので、後から見ると取得額が変わる
    ...(boughtAt === undefined && cost !== undefined && isDollars && { usdSen: 14_100 }),
    ...(given.type === 'gold' && { weight: 100 }),
  }));
  const trades = given.lots.flatMap(({ trades: all, boughtAt = 0 }, number) =>
    all
      .filter((trade) => trade.at >= boughtAt && !(isPlain && trade.kind === 'adjust'))
      .map((trade, order): Trade => ({
        ...{ id: id(100 + number * 20 + order), lotId: id(number), on: dayAt(trade.at) },
        ...{ kind: trade.kind, quantity: trade.quantity },
        ...(trade.price !== undefined && trade.kind !== 'adjust' && { price: trade.price }),
        ...(given.type === 'gold' && { weight: 100 }),
      })),
  );
  const { split, parted } = given;
  const stockSplits: StockSplit[] = split
    ? [
        {
          ...{ id: id(900), on: dayAt(split.at), from: 1, to: split.to, done: true },
          lots: given.lots.flatMap(({ boughtAt }, number) =>
            boughtAt === undefined || boughtAt < split.at ? [{ id: id(number) }] : [],
          ),
        },
      ]
    : [];
  const product: Product = {
    ...{ format: 1, kind: 'asset', name: `架空 ${String(index)}` },
    asset: {
      type: given.type,
      ...(isDollars && { currency: 'usd' }),
      ...(isAccount && given.lots[0]?.holder !== undefined && { holder: given.lots[0].holder }),
    },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...(isAccount
      ? {
          balances: given.dated.map((each) => ({
            ...{ on: dayAt(each.at), amount: each.price, checkedAt: 1 },
          })),
        }
      : {
          ...{ lots, trades },
          quotes: given.dated.map((each) => ({
            ...{ on: dayAt(each.at), price: each.price, checkedAt: 1 },
          })),
          ...(given.type === 'stock-foreign' && { stockSplits }),
        }),
    ...(parted &&
      !isPlain && {
        disposedOn: dayAt(parted.at),
        disposal: { how: parted.how, ...(parted.amount !== null && { amount: parted.amount }) },
      }),
  };
  return {
    ...{ id: `p${String(index)}`, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
    ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product,
  };
}

const allMonths = (entries: readonly ProductEntry[], chosen: readonly Holder[] = []) => {
  const trend = trendOf(entries, chosen, TODAY, RATES, () => true);
  return [1, 0].flatMap((page) => trendMonths(trend, page));
};
const last = (months: readonly TrendMonth[]) => {
  const month = months.at(-1);
  if (!month) throw new Error('今月がない');
  return month;
};

it('今日の棒は、「お金」のいまの合計と、いつも同じ', async () => {
  await fc.assert(
    fc.property(materials, fc.subarray([...HOLDERS]), (all, holders) => {
      const entries = all.map((each, index) => entryFrom(each, index, false));
      const chosen = holders.map((holder) => holder ?? null);
      const { total } = listAssets(entries, chosen, TODAY, false, RATES);
      const month = last(allMonths(entries, chosen));
      expect(month.on).toBe(TODAY);
      // 何も持っていなければ、合計はなく、棒は 0 円
      expect(month.value).toBe(total.value ?? (total.unvalued > 0 ? undefined : 0));
      expect(month.invested).toBe(total.gain && (total.value ?? 0) - total.gain.amount);
      const { price: priceless, balance, quantity, rate } = month.missing;
      expect(priceless + balance + quantity + rate).toBe(total.unvalued);
    }),
  );
});

/** その日に見ていた記録。後から入れたものを外す */
function asOf(entry: ProductEntry, on: CalendarDate): ProductEntry {
  const { product } = entry;
  const lots = (product.lots ?? []).filter(({ boughtOn }) => !boughtOn || boughtOn <= on);
  return {
    ...entry,
    product: {
      ...product,
      ...(product.lots && {
        lots,
        trades: (product.trades ?? []).filter(
          (trade) => trade.on <= on && lots.some(({ id: lotId }) => lotId === trade.lotId),
        ),
      }),
      ...(product.stockSplits && {
        stockSplits: product.stockSplits.filter((split) => split.on <= on),
      }),
    },
  };
}

it('後で売り買いしても分割しても、前の月の額は、その日に見ていた合計と同じ', async () => {
  await fc.assert(
    fc.property(materials, (all) => {
      const entries = all.map((each, index) => entryFrom(each, index, true));
      for (const { on, value, invested, missing } of allMonths(entries)) {
        // 持っている数より多く売った記録は、後から、その前の数も疑う
        if (missing.quantity > 0) continue;
        const then = listAssets(
          entries.map((entry) => asOf(entry, on)),
          ...([[], on, false, RATES] as const),
        ).total;
        expect([on, value]).toEqual([on, then.value ?? (then.unvalued > 0 ? undefined : 0)]);
        expect([on, invested]).toEqual([
          ...[on, then.gain && (then.value ?? 0) - then.gain.amount],
        ]);
      }
    }),
  );
});

it('買い足しと値動きと、どちらとも言えない分を足すと、前の月との差になる', async () => {
  await fc.assert(
    fc.property(materials, (all) => {
      const months = allMonths(all.map((each, index) => entryFrom(each, index, false)));
      months.forEach(({ value, change, types }, index) => {
        const before = months[index - 1]?.value;
        expect(change === undefined).toBe(value === undefined || before === undefined);
        if (value !== undefined) {
          expect(types.reduce((sum, each) => sum + each.value, 0)).toBe(value);
        }
        if (!change || value === undefined || before === undefined) return;
        expect(change.amount).toBe(value - before);
        expect(change.traded + change.moved + change.other).toBe(change.amount);
      });
    }),
  );
});

it('人で分けて足すと、全員の額と、買い足しと値動きになる', async () => {
  const sum = (values: readonly (number | undefined)[]) =>
    values.reduce<number>((all, each) => all + (each ?? 0), 0);
  await fc.assert(
    fc.property(materials, (all) => {
      // 手放した額は銘柄に 1 つなので、人では分けられない
      const entries = all.map((each, index) => entryFrom(each, index, true));
      const parts = HOLDERS.map((holder) => allMonths(entries, [holder ?? null]));
      for (const { on, value, change } of allMonths(entries)) {
        const same = parts.flatMap((months) => months.filter((month) => month.on === on));
        expect(sum(same.map((month) => month.value))).toBe(value ?? 0);
        // だれかの前の月の額がまだなければ、その人だけでは差を出さない
        if (!change || same.length < 3 || same.some((month) => !month.change)) continue;
        expect(sum(same.map((month) => month.change?.traded))).toBe(change.traded);
        expect(sum(same.map((month) => month.change?.moved))).toBe(change.moved);
      }
    }),
  );
});
