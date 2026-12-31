// 返した「直す所」で実際に直るかと、共有の相手が書いたおかしな記録で止まらないかを、壊しにいく。値は架空のもの
import {
  addTrade,
  type CalendarDate,
  type Lot,
  type Product,
  replaceLot,
  replaceTrade,
  setQuote,
  type TradeKind,
  splitLot,
} from '@torisetsu/domain/library';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { type LotOfAsset, listAssets } from '../src/contexts/library/application/assets.ts';
import { dividendRows, listYields } from '../src/contexts/library/application/dividends.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import {
  costGapOf,
  type Gap,
  gapOf,
  missingLots,
  rateGapOf,
  valueGapOf,
} from '../src/contexts/library/application/missing.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES = [
  { on: day('2026-06-01'), sen: 14_000 },
  { on: day('2026-12-28'), sen: 15_000 },
];
const LOT = '000000000001';
const hex = (at: number) => at.toString(16).padStart(12, '0');
const entryOf = (product: Product, id = 'a'): ProductEntry => ({
  ...{ id, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});

const operation = fc.record({
  kind: fc.constantFrom('buy', 'buy', 'sell', 'sell', 'adjust'),
  quantity: fc.integer({ min: 1, max: 30 }),
  price: fc.constantFrom(undefined, 100, 200),
  usdSen: fc.constantFrom(undefined, undefined, 13_000),
  on: fc.constantFrom('2020-01-06', '2026-06-01', '2026-07-01', '2026-08-01', '2026-12-29'),
});
const history = fc.record({
  isDollars: fc.boolean(),
  isPriced: fc.boolean(),
  quantity: fc.integer({ min: 1, max: 30 }),
  cost: fc.constantFrom(undefined, 100),
  boughtOn: fc.constantFrom(undefined, '2020-01-01', '2026-06-01'),
  operations: fc.array(operation, { maxLength: 8 }),
  split: fc.option(
    fc.record({
      ratio: fc.constantFrom([1, 2], [2, 1], [100, 1]),
      on: fc.constantFrom('2026-03-02', '2026-07-15', '2026-10-01'),
    }),
    { nil: undefined },
  ),
});
type History = typeof history extends fc.Arbitrary<infer T> ? T : never;

function productOf(given: History): Product {
  const { isDollars, isPriced, quantity, cost, boughtOn, operations, split } = given;
  const lot: Lot = {
    ...{ id: LOT, quantity },
    ...(cost !== undefined && { cost }),
    ...(boughtOn !== undefined && { boughtOn: day(boughtOn) }),
  };
  let product: Product = {
    ...{ format: 1, kind: 'asset', name: 'ほしぞら商事', warranties: [], documents: [] },
    editedAt: 1,
    asset: isDollars
      ? { type: 'stock-foreign', typeChosen: true, currency: 'usd' }
      : { type: 'stock-jp' },
    lots: [lot],
    quotes: isPriced ? [{ on: TODAY, price: 1000, checkedAt: 1 }] : [],
  };
  operations.forEach(({ kind, quantity, price, usdSen, on }, at) => {
    const added = addTrade(
      product,
      {
        ...{ id: hex(at + 100), lotId: LOT, kind, quantity, on: day(on) },
        ...(price !== undefined && (kind === 'adjust' ? { cost: price } : { price })),
        ...(isDollars && price !== undefined && usdSen !== undefined && { usdSen }),
      },
      1,
    );
    if (typeof added !== 'string') product = added;
  });
  if (split) {
    const [from = 1, to = 1] = split.ratio;
    product = {
      ...product,
      stockSplits: [{ id: hex(900), on: day(split.on), from, to, done: true, lots: [{ id: LOT }] }],
    };
  }
  return product;
}

const look = (product: Product) => {
  const { rows, total } = listAssets([entryOf(product)], [], TODAY, false, RATES);
  return { rows, total, missing: missingLots(rows, total) };
};

/** 画面で、返された所に値を入れて保存する。断られたら文字列 */
function fixed(product: Product, { entry, lot }: LotOfAsset, gap: Gap, step: number) {
  const isDollars = entry.product.asset?.currency === 'usd';
  const rate = isDollars ? { usdSen: 14_000 } : {};
  const { at } = gap;
  const { start } = lot;
  if (at === 'quote') return setQuote(product, { on: TODAY, price: 500, checkedAt: 2 }, 2);
  if (at === 'lot') {
    const count = gap.lacks === 'count' ? { quantity: 10 } : {};
    return replaceLot(product, { ...start, cost: start.cost ?? 100, ...rate, ...count }, 2);
  }
  if (at === 'adjust') {
    const quantity = lot.quantity !== undefined && lot.quantity > 0 ? lot.quantity : 7;
    return addTrade(
      product,
      {
        ...{ id: hex(500 + step), lotId: lot.id, kind: 'adjust', quantity, on: TODAY },
        // 分割で受け取った持ち分の画面では、平均の買値を入れない
        ...(start.split ? {} : { cost: 100, ...rate }),
      },
      2,
    );
  }
  if (!at || at === 'edit') return 'no-place';
  const trade = product.trades?.find(({ id }) => id === at.tradeId);
  if (!trade) return 'no-trade';
  const amount =
    trade.kind === 'adjust' ? { cost: trade.cost ?? 100 } : { price: trade.price ?? 100 };
  // 知らない種類の売買は、直せる所として返らない
  const kind = trade.kind as TradeKind;
  return replaceTrade(product, { ...trade, kind, ...amount, ...rate }, 2);
}

/** 並びから消えるまで、言われた所を直し続ける */
function repair(
  given: Product,
  find: (product: Product) => LotOfAsset | undefined,
  gapFor: (item: LotOfAsset) => Gap,
) {
  let product = given;
  const trail: unknown[] = [];
  for (let step = 0; step < 20; step += 1) {
    const item = find(product);
    if (!item) return;
    const gap = gapFor(item);
    const next = fixed(product, item, gap, step);
    trail.push({ gap, result: typeof next === 'string' ? next : 'saved' });
    if (typeof next === 'string') break;
    product = next;
  }
  expect(find(product) && { trail, product: given }).toBeUndefined();
}

it('性質: 買値・数・値段の直す所を順に直すと、並びから消える', async () => {
  await fc.assert(
    fc.property(history, (given) => {
      const product = productOf(given);
      const { rows, total, missing } = look(product);
      expect(missing.uncosted).toHaveLength(total.uncosted);
      expect(missing.unvalued).toHaveLength(total.unvalued);
      repair(
        product,
        (each) => look(each).missing.unvalued[0],
        (item) => valueGapOf(item, TODAY),
      );
      repair(
        product,
        (each) => look(each).missing.uncosted[0],
        (item) => costGapOf(item, TODAY),
      );
      repair(
        product,
        (each) => gainTaxIn(look(each).rows)?.excluded[0],
        (item) => gapOf(item, TODAY),
      );
      gainTaxIn(rows);
    }),
  );
});

it('性質: レートの直す所を順に直すと、目安と並びから消える', async () => {
  await fc.assert(
    fc.property(history, (given) => {
      const product = productOf({ ...given, isDollars: true });
      repair(
        product,
        (each) => {
          const { missing } = look(each);
          return missing.unrated[0] ?? missing.estimated[0];
        },
        (item) => rateGapOf(item, RATES, TODAY),
      );
    }),
  );
});

const gold = fc.record({
  cost: fc.constantFrom(undefined, 100),
  quantity: fc.integer({ min: 1, max: 9 }),
  operations: fc.array(
    fc.record({
      kind: fc.constantFrom('buy', 'sell', 'adjust'),
      quantity: fc.integer({ min: 1, max: 9 }),
      price: fc.constantFrom(undefined, 100),
      on: fc.constantFrom('2026-02-02', '2026-05-01', '2026-08-03'),
    }),
    { maxLength: 4 },
  ),
  splits: fc.array(
    fc.record({
      at: fc.nat({ max: 3 }),
      count: fc.integer({ min: 1, max: 9 }),
      into: fc.integer({ min: 1, max: 20 }),
      on: fc.constantFrom('2026-03-02', '2026-06-01', '2026-09-01'),
    }),
    { maxLength: 2 },
  ),
});

it('性質: 金の売買と精錬分割の後でも、直す所を順に直すと、並びから消える', async () => {
  await fc.assert(
    fc.property(gold, ({ cost, quantity, operations, splits }) => {
      let product: Product = {
        ...{ format: 1, kind: 'asset', name: '架空の金', warranties: [], documents: [] },
        ...{ editedAt: 1, asset: { type: 'gold' } },
        lots: [{ id: LOT, quantity, weight: 100, ...(cost !== undefined && { cost }) }],
        quotes: [{ on: TODAY, price: 1000, checkedAt: 1 }],
      };
      const save = (next: Product | string) => {
        if (typeof next !== 'string') product = next;
      };
      operations.forEach(({ kind, quantity, price, on }, at) => {
        const input = { id: hex(at + 100), lotId: LOT, kind, quantity, on: day(on) };
        const amount = kind === 'adjust' ? { cost: price } : { price };
        save(addTrade(product, { ...input, ...(price !== undefined && amount) }, 1));
      });
      for (const { at, count, into, on } of splits) {
        const id = product.lots?.[at % (product.lots.length || 1)]?.id ?? LOT;
        save(splitLot(product, { id, count, into, on: day(on), weight: 1 }, 1));
      }
      const { total, missing } = look(product);
      expect(missing.uncosted).toHaveLength(total.uncosted);
      expect(missing.unvalued).toHaveLength(total.unvalued);
      repair(
        product,
        (each) => look(each).missing.unvalued[0],
        (item) => valueGapOf(item, TODAY),
      );
      repair(
        product,
        (each) => look(each).missing.uncosted[0],
        (item) => costGapOf(item, TODAY),
      );
    }),
  );
});

/** 共有の相手が書ける、範囲を外れた数と値段、同じ ID の持ち分、合わない合計 */
const odd = fc.constantFrom(undefined, 0, 1, 10, 0.00001, 1e12, -5);
const broken = fc
  .record({
    type: fc.constantFrom('stock-jp', 'stock-foreign', 'gold', 'crypto', 'cash'),
    isDollars: fc.boolean(),
    price: odd,
    lots: fc.array(
      fc.record({ id: fc.constantFrom(LOT, hex(2)), quantity: odd, cost: odd, weight: odd }),
      { maxLength: 3 },
    ),
    trades: fc.array(
      fc.record({
        ...{ kind: fc.constantFrom('buy', 'sell', 'adjust', '?'), quantity: odd, price: odd },
        on: fc.constantFrom('2026-02-02', '2026-08-03'),
      }),
      { maxLength: 4 },
    ),
    sum: fc.option(fc.record({ kind: fc.constantFrom('buy', 'sell'), unpriced: fc.nat(2) }), {
      nil: undefined,
    }),
  })
  .map(
    ({ type, isDollars, price, lots, trades, sum }) =>
      ({
        ...{ format: 1, kind: 'asset', name: '架空', warranties: [], documents: [], editedAt: 1 },
        asset: { type, ...(isDollars && { currency: 'usd' }) },
        quotes: [{ on: TODAY, price, checkedAt: 1 }],
        lots,
        trades: trades.map((each, at) => ({ ...each, id: hex(at + 100), lotId: LOT })),
        ...(sum && {
          tradeSums: [
            {
              ...{ id: hex(800), lotId: LOT, count: 2, quantity: '20000', amount: '200000000' },
              ...{ ...sum, from: '2026-01-05', to: '2026-03-05' },
            },
          ],
        }),
      }) as unknown as Product,
  );

it('性質: おかしな値の記録でも、例外を投げず、数が合う', async () => {
  await fc.assert(
    fc.property(
      fc.array(broken, { minLength: 1, maxLength: 3 }),
      fc.boolean(),
      (products, hasRates) => {
        const entries = products.map((product, at) =>
          entryOf({ ...product, kind: 'asset' }, String(at)),
        );
        const rates = hasRates ? RATES : [];
        const list = listAssets(entries, [], TODAY, false, rates);
        const missing = missingLots(list.rows, list.total);
        expect(missing.uncosted).toHaveLength(list.total.uncosted);
        expect(missing.unrated).toHaveLength(list.total.unrated);
        for (const item of missing.uncosted) costGapOf(item, TODAY);
        for (const item of missing.unvalued) valueGapOf(item, TODAY);
        for (const item of [...missing.unrated, ...missing.estimated]) {
          rateGapOf(item, rates, TODAY);
        }
        const tax = gainTaxIn(list.rows);
        for (const item of tax?.excluded ?? []) gapOf(item, TODAY);
        for (const counts of [false, true]) {
          for (const only of ['all', 'high'] as const) {
            const found = listYields(dividendRows(list), only, counts);
            expect(found.uncosted).toHaveLength(found.total.uncosted);
            expect(found.unvalued).toHaveLength(found.total.unvalued);
          }
        }
      },
    ),
  );
});
