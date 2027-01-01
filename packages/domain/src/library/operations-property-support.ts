// 性質で確かめるテストが使う、画面とエージェントの操作。値は架空のもの
import * as fc from 'fast-check';
import * as library from './index.ts';
import type { Product } from './product.ts';
import * as samples from './test-support.ts';

const TODAY = samples.date('2026-12-30');
const NOW = Date.parse('2026-12-30T03:00:00Z');
const FIRST_DAY = samples.date('2024-07-15');
const RATIOS = [
  [1, 2],
  [1, 5],
  [2, 3],
  [10, 1],
  [3, 1],
] as const;

/** 当てるときの記録に合わせて読み替える、1 回の操作の材料 */
const material = fc.record({
  at: fc.nat({ max: 5 }),
  day: fc.nat({ max: 900 }),
  count: fc.integer({ min: 1, max: 300 }),
  price: fc.integer({ min: 1, max: 3000 }),
  serial: fc.integer({ min: 1000, max: 1_000_000 }),
});
type Material = typeof material extends fc.Arbitrary<infer Value> ? Value : never;
type Operation = (product: Product, material: Material, now: number) => unknown;

const pick = <T>(items: readonly T[] | undefined, at: number): T | undefined =>
  items?.[at % items.length];
const dayOf = ({ day }: Material) => library.addDays(FIRST_DAY, day);
/** 近い日付の同じ分割は、相手の日付にそろえる決まりなので、離して置く */
const splitOf = ({ day, count }: Material) => {
  const [from, to] = RATIOS[count % RATIOS.length] ?? RATIOS[0];
  return { on: library.addDays(FIRST_DAY, (day % 9) * 100), from, to };
};
const written = (shown: Product, now: number) => ({ today: TODAY, now, shown });
const ownTrades = ({ trades = [] }: Product) =>
  trades.filter((trade) => !library.isSplitCopy(trade));
const barsOr = ({ asset }: Product, count: number) =>
  asset?.type === 'gold' ? 1 + (count % 4) : count;

const trade =
  (kind: library.TradeKind): Operation =>
  (product, each, now) => {
    const lot = pick(product.lots, each.at);
    return (
      lot &&
      library.addTrade(
        product,
        {
          ...{ id: samples.careIdOf(each.serial), lotId: lot.id, on: dayOf(each), kind },
          quantity: barsOr(product, each.count),
          ...(kind === 'adjust' ? { cost: each.price } : { price: each.price }),
        },
        now,
      )
    );
  };

const OPERATIONS: Readonly<Record<string, Operation>> = {
  'add a split': (product, each, now) =>
    library.addStockSplit(product, splitOf(each), written(product, now)),
  'remove a split': (product, { at }, now) => {
    const split = pick(product.stockSplits, at);
    return split && library.removeStockSplit(product, split.id, written(product, now));
  },
  'change a split': (product, each, now) => {
    const split = pick(product.stockSplits, each.at);
    return (
      split && library.replaceStockSplit(product, split.id, splitOf(each), written(product, now))
    );
  },
  buy: trade('buy'),
  sell: trade('sell'),
  adjust: trade('adjust'),
  'remove a trade': (product, { at }, now) => {
    const found = pick(ownTrades(product), at);
    return found && library.removeTrade(product, found.id, now);
  },
  'add a lot': (product, { serial, count, price }, now) =>
    library.addLot(
      product,
      {
        ...{ id: samples.careIdOf(serial), holder: 'みお', quantity: barsOr(product, count) },
        ...{ cost: price, ...(product.asset?.type === 'gold' && { weight: 500 }) },
      },
      now,
    ),
  'remove a lot': (product, { at }, now) => {
    const lot = pick(product.lots, at);
    return lot && library.removeLot(product, lot.id, now);
  },
  'change a lot': (product, { at, count }, now) => {
    const lot = pick(product.lots, at);
    if (!lot) return undefined;
    const input = samples.without(lot, 'split', 'plans', 'reinvests');
    return library.replaceLot(product, { ...input, account: `口座 ${String(count)}` }, now);
  },
  'set a price': (product, each, now) =>
    library.setQuote(product, { on: dayOf(each), price: each.price, checkedAt: now }, now),
  'remove a price': (product, { at }, now) => {
    const quote = pick(product.quotes, at);
    return quote && library.removeQuote(product, quote.on, now);
  },
  'set a balance': (product, each, now) =>
    library.setBalance(product, { on: dayOf(each), amount: each.count }, now),
  'remove a balance': (product, { at }, now) => {
    const balance = pick(product.balances, at);
    return balance && library.removeBalance(product, balance.on, now);
  },
  'record a dividend': (product, each, now) =>
    library.addDividendRecord(
      product,
      { id: samples.careIdOf(each.serial), on: dayOf(each), amount: each.count },
      now,
    ),
  'split a bar': (product, { at, day }, now) => {
    const lot = pick(product.lots, at);
    const on = library.addDays(FIRST_DAY, day);
    return (
      lot?.weight &&
      library.splitLot(
        product,
        { id: lot.id, count: 1, weight: lot.weight / 10, into: 10, on },
        now,
      )
    );
  },
  'undo a bar split': (product, _, now) => {
    const lot = product.lots?.find(({ split }) => split);
    return lot && library.undoSplit(product, lot.id, now);
  },
  'plan purchases': (product, { at, price }, now) => {
    const lot = pick(product.lots, at);
    const plan = { amount: price, day: 10, from: '2026-12' };
    return lot && library.setPlan(product, lot.id, { plan, settlesNextDay: false }, now);
  },
  // 「ほか」のほかは断られる
  'make it a coin': (product, { count }, now) =>
    product.asset?.type === 'other' &&
    library.withAsset(product, { type: 'crypto', code: 'HZC', cheapCoin: count % 4 === 0 }, now),
  rename: (product, { count }, now) => ({
    ...product,
    ...{ name: `名前 ${String(count)}`, editedAt: now },
  }),
  remove: (product, _, now) => ({ ...product, deletedAt: now, editedAt: now }),
};

/** 「ほか」で入れた、暗号資産 */
const other: Product = {
  ...samples.gold,
  ...{ name: 'ほしぞらコイン', asset: { type: 'other' } },
  lots: [{ id: samples.careIdOf(1), quantity: 3, cost: 100 }],
};

export const operation = fc.tuple(fc.constantFrom(...Object.keys(OPERATIONS)), material);

/** 送る前と同じ形 (`fittedRecord`) にする */
export const operated = (
  product: Product,
  operations: readonly (readonly [string, Material])[],
  startedAt: number,
): Product =>
  library.fittedRecord(
    operations.reduce<Product>((current, [name, each], index) => {
      const next = OPERATIONS[name]?.(current, each, startedAt + index);
      // 断られたら、文字で理由が返る
      return typeof next === 'object' ? (next as Product) : current;
    }, product),
  );

/** 操作を始める記録 */
export const operable = fc.constantFrom(
  ...[samples.stock, samples.dollar, samples.fund, samples.gold, samples.bond, samples.cash],
  other,
);

/** 同じ記録から、2 台で別々に操作したもの */
export const operatedVersions = fc
  .tuple(
    operable,
    fc.array(operation, { maxLength: 6 }),
    fc.array(operation, { maxLength: 3 }),
    fc.array(operation, { maxLength: 3 }),
  )
  .map(([sample, before, left, right]) => {
    const base = operated(sample, before, NOW);
    return {
      base,
      mine: operated(base, left, NOW + 100),
      theirs: operated(base, right, NOW + 200),
    };
  });
