// 配当の月ごとの額を、人・条件・保管庫で分けたときと、おかしな値の記録で壊しにいく。中身もレートも架空のもの
import type {
  CalendarDate,
  Dividend,
  DividendRecord,
  Lot,
  Product,
  Trade,
} from '@torisetsu/domain/library';
import { parseProduct } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  dividendYear,
  dividendYears,
  listPaid,
  yenOf,
} from '../src/contexts/library/application/dividend-year.ts';
import { benefitsOfRows, dividendRows } from '../src/contexts/library/application/dividends.ts';
import type { AssetFilter, Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const RATES: readonly UsdRate[] = [
  { on: day('2025-12-29'), sen: 14_999 },
  { on: day('2026-03-02'), sen: 15_001 },
  { on: day('2026-12-30'), sen: 16_003 },
];
const TODAYS = ['2026-01-01', '2026-02-28', '2026-06-15', '2026-12-31', '2027-01-01'].map(day);
const id = (number: number) => String(number).padStart(12, '0');

const entryOf = (at: number, vaultId: string, product: Product): ProductEntry => ({
  ...{ id: `p${String(at)}`, vaultId, createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product,
});

const date = fc
  .record({ year: fc.integer({ min: 2025, max: 2026 }), month: fc.integer({ min: 1, max: 12 }) })
  .chain(({ year, month }) =>
    fc
      .constantFrom(1, 10, 28)
      .map((on) => day(`${String(year)}-${id(month).slice(-2)}-${id(on).slice(-2)}`)),
  );
const HOLDERS = ['はると', 'みお', undefined] as const;
const lot = fc.record({
  holder: fc.constantFrom(...HOLDERS),
  quantity: fc.integer({ min: 1, max: 999 }),
  wrapper: fc.constantFrom('nisa-growth', 'specific'),
  isSoldOut: fc.boolean(),
});
const log = fc.array(
  fc.record({
    on: date,
    amount: fc.integer({ min: 1, max: 999 }),
    received: fc.option(fc.integer({ min: 1, max: 99_999 }), { nil: undefined }),
  }),
  { maxLength: 6 },
);
const material = fc.record({
  isDollars: fc.boolean(),
  isDisposed: fc.boolean(),
  vaultId: fc.constantFrom('mine', 'family'),
  lots: fc.array(lot, { minLength: 1, maxLength: 4 }),
  months: fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 4 }),
  log,
  benefit: fc.record({
    kind: fc.constantFrom('amount', 'yearly'),
    months: fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 4 }),
    value: fc.integer({ min: 1, max: 9999 }),
  }),
});
type Material = typeof material extends fc.Arbitrary<infer Value> ? Value : never;

function entryFrom(given: Material, at: number): ProductEntry {
  const lots = given.lots.map(({ holder, quantity, wrapper }, index): Lot => ({
    ...{ id: id(at * 100 + index), quantity, wrapper },
    ...(holder !== undefined && { holder }),
  }));
  const trades = given.lots.flatMap(({ isSoldOut, quantity }, index): Trade[] =>
    isSoldOut
      ? [
          {
            ...{ id: id(at * 100 + 50 + index), lotId: id(at * 100 + index), kind: 'sell' },
            ...{ on: day('2026-05-05'), quantity },
          },
        ]
      : [],
  );
  return entryOf(at, given.vaultId, {
    ...{ format: 1, kind: 'asset', name: `架空 ${String(at)}` },
    asset: given.isDollars ? { type: 'stock-foreign', currency: 'usd' } : { type: 'stock-jp' },
    ...{ warranties: [], documents: [], editedAt: 1, lots, trades },
    dividends: given.months.map((month): Dividend => ({
      id: id(month),
      month,
      amount: 7.77,
      checkedAt: 1,
    })),
    dividendLog: given.log.map(({ on, amount, received }, index): DividendRecord => ({
      ...{ id: id(index), on, amount },
      ...(received !== undefined && { received }),
    })),
    benefits: [
      {
        id: id(1),
        name: '架空の券',
        ...given.benefit,
        steps: [{ quantity: 1, value: given.benefit.value }],
      },
    ],
    ...(given.isDisposed && { disposedOn: day('2026-06-01') }),
  });
}

interface Part {
  readonly chosen?: readonly Holder[];
  readonly filter?: AssetFilter;
  readonly vaultId?: string;
}

function shownOf(
  entries: readonly ProductEntry[],
  { chosen = [], filter = {}, vaultId }: Part,
  today: CalendarDate,
  year: number,
) {
  const listed = entries.filter((each) => vaultId === undefined || each.vaultId === vaultId);
  const keeps = keeperOf({ filter, query: '' });
  const rows = dividendRows(listAssets(listed, chosen, today, false, RATES, keeps));
  const paid = listPaid(listed, chosen, today, RATES, keeps);
  return { ...dividendYear(rows, paid, year, today, true), rows, paid };
}
type Shown = ReturnType<typeof shownOf>;

const sum = (values: readonly number[]) => values.reduce((all, each) => all + each, 0);
const NAMES = ['paid', 'planned', 'benefit', 'total'] as const;

function expectSound(shown: Shown) {
  expect(shown.months).toHaveLength(12);
  for (const name of NAMES) {
    for (const month of shown.months) {
      expect(Number.isSafeInteger(month[name]) && month[name] >= 0).toBe(true);
    }
    expect(sum(shown.months.map((each) => each[name]))).toBe(shown.total[name]);
  }
  const { assumed, assumedYen, computed } = shown;
  expect(assumedYen).toBe(sum(assumed.map(yenOf)));
  expect(assumedYen + computed).toBeLessThanOrEqual(shown.total.paid);
  // 記録のある月に、予定の分を重ねない
  for (const { on, entry } of assumed) {
    const log = entry.product.dividendLog ?? [];
    expect(log.some((each) => each.on.slice(0, 7) === on.slice(0, 7))).toBe(false);
  }
  expect(shown.total.paid + shown.total.planned + shown.total.benefit).toBe(shown.total.total);
}

const SPLITS: readonly (readonly Part[])[] = [
  [{ chosen: ['はると'] }, { chosen: ['みお'] }, { chosen: [null] }],
  [{ filter: { wrapper: ['NISA'] } }, { filter: { wrapper: ['NISA でない口座'] } }],
  [{ vaultId: 'mine' }, { vaultId: 'family' }],
];

it('人・区分・保管庫のどれで分けても、足すと全体になる', async () => {
  await fc.assert(
    fc.property(
      fc.array(material, { minLength: 1, maxLength: 3 }),
      fc.constantFrom(...TODAYS),
      fc.integer({ min: 0, max: 2 }),
      (given, today, offset) => {
        const entries = given.map(entryFrom);
        const year = Number(today.slice(0, 4)) - 1 + offset;
        const whole = shownOf(entries, {}, today, year);
        expectSound(whole);
        SPLITS.forEach((split, way) => {
          const parts = split.map((part) => shownOf(entries, part, today, year));
          parts.forEach(expectSound);
          const added = (of: (shown: Shown) => number) => sum(parts.map(of));
          expect(added((each) => each.total.planned)).toBe(whole.total.planned);
          for (let month = 0; month < 12; month += 1) {
            expect(added((each) => each.months[month]?.planned ?? 0)).toBe(
              whole.months[month]?.planned,
            );
          }
          // 分けられないと分かった記録があるときは、足しても合わない
          const isWhole = [whole, ...parts].every(
            ({ missing }) => missing.count.length === 0 && missing.share.length === 0,
          );
          if (isWhole) {
            for (let month = 0; month < 12; month += 1) {
              expect(added((each) => each.months[month]?.paid ?? 0)).toBe(
                whole.months[month]?.paid,
              );
            }
          }
          // 割引の優待は家で 1 回なので、人で分けると足し算にならない
          const isAdditive = way > 0 || given.every(({ benefit }) => benefit.kind === 'amount');
          if (isAdditive) {
            expect(added((each) => each.total.benefit + each.undated)).toBe(
              whole.total.benefit + whole.undated,
            );
          }
        });
        expect(whole.total.benefit + whole.undated).toBe(
          whole.isStacked ? benefitsOfRows(whole.rows).yen : 0,
        );
      },
    ),
    { numRuns: 500 },
  );
});

/** 記録として読めるが、おかしな値 */
const VALUES = [
  ...[0, -1, 0.00001, 1.5, 13, 2 ** 53, 1e21, 1e300, -1e300],
  ...['0001-01-01', '1900-01-01', '2024-02-29', '2999-12-31', '02-29', '99-99', ''],
  ...['gold', 'bond', 'usd', 'eur', 'stock-split', 'adjust', 'percent', '__proto__', '?'],
  ...[[], [0], [13], [1.5], [1e300]],
];

interface Change {
  readonly at: number;
  readonly value: unknown;
}

/** 中のどこか 1 か所を書き換える。読めない記録になる書き換えは、しない */
function crafted(product: Product, changes: readonly Change[]): Product {
  return changes.reduce((current, { at, value }) => {
    const copy = JSON.parse(JSON.stringify(current)) as object;
    const places: [Record<string, unknown>, string][] = [];
    const walk = (node: unknown) => {
      if (typeof node !== 'object' || node === null) return;
      for (const [name, child] of Object.entries(node)) {
        places.push([node as Record<string, unknown>, name]);
        walk(child);
      }
    };
    walk(copy);
    const [parent, name] = places[at % places.length] ?? [];
    if (!parent || name === undefined) return current;
    parent[name] = value;
    return parseProduct(JSON.stringify(copy)).status === 'editable' ? (copy as Product) : current;
  }, product);
}

it('共有の相手が書いた、おかしな値の記録でも、例外を投げず、NaN を出さない', async () => {
  const changes = fc.array(
    fc.record({ at: fc.nat({ max: 1000 }), value: fc.constantFrom<unknown>(...VALUES) }),
    { minLength: 1, maxLength: 6 },
  );
  await fc.assert(
    fc.property(
      material,
      changes,
      fc.constantFrom(...TODAYS),
      fc.constantFrom<Part>({}, { chosen: ['はると'] }, { chosen: [null] }),
      (given, made, today, part) => {
        const { product } = entryFrom(given, 0);
        const entries = [entryOf(0, 'mine', crafted(product as Product, made))];
        const thisYear = Number(today.slice(0, 4));
        const now = shownOf(entries, part, today, thisYear);
        const years = dividendYears(now.paid, today);
        expect(years.at(-1)).toBe(thisYear + 1);
        for (const year of [years[0] ?? 0, thisYear, thisYear + 1]) {
          const shown = shownOf(entries, part, today, year);
          for (const month of shown.months) {
            for (const name of NAMES) expect(Number.isFinite(month[name])).toBe(true);
          }
          expect(Number.isFinite(shown.computed + shown.undated + shown.total.total)).toBe(true);
        }
      },
    ),
    { numRuns: 2000 },
  );
});
