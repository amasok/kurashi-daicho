// 推移の、壊しにいく側のテスト。中身もレートも架空のもので、額は手で計算した
import {
  type Asset,
  type CalendarDate,
  type Lot,
  type Product,
  type Quote,
  splitLot,
  type Trade,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import {
  trendMonths,
  type TrendMonth,
  trendOf,
} from '../src/contexts/library/application/trend.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const LOT = '000000000001';
const quotes = (...all: (readonly [string, number])[]): Quote[] =>
  all.map(([on, price]) => ({ on: day(on), price, checkedAt: 1 }));
const lot = (part: Partial<Lot> = {}): Lot => ({ ...{ id: LOT, quantity: 100 }, ...part });
let count = 500;
const nextId = () => String((count += 1)).padStart(12, '0');
const trade = (on: string, kind: string, quantity: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: nextId(), lotId: LOT, on: day(on), kind, quantity },
  ...part,
});
const entryOf = (product: Product): ProductEntry => ({
  ...{ id: nextId(), vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product,
});
const productOf = (part: Partial<Product>, asset: Partial<Asset> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら商事', asset: { type: 'stock-jp', ...asset } },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (part: Partial<Product>, asset: Partial<Asset> = {}) =>
  entryOf(productOf(part, asset));

const monthsOf = (
  entries: readonly ProductEntry[],
  today: string,
  rates: readonly UsdRate[] = [],
) => trendMonths(trendOf(entries, [], day(today), rates, keeperOf({ filter: {}, query: '' })), 0);
const values = (months: readonly TrendMonth[]) => months.map(({ value }) => value);
const changes = (months: readonly TrendMonth[]) =>
  months.map(({ change }) => change && [change.traded, change.moved, change.other]);

describe('金の精錬分割', () => {
  // 500 g を 8,000 円/g で 3 本。2 月に 1 本 (9,000 円/g) 買い足し、4 月に 2 本を 100 g 9 本に分け、5 月に 4 本を売る
  const bought = productOf(
    {
      lots: [lot({ quantity: 3, weight: 500, cost: 8000, boughtOn: day('2026-01-10') })],
      trades: [trade('2026-02-10', 'buy', 1, { price: 9000, weight: 500 })],
      quotes: quotes(
        ...([
          ['2026-01-10', 8000],
          ['2026-02-28', 9000],
          ['2026-03-31', 10_000],
          ['2026-04-30', 11_000],
          ['2026-05-31', 12_000],
          ['2026-06-12', 13_000],
        ] as const),
      ),
    },
    { type: 'gold' },
  );
  const split = splitLot(
    bought,
    { id: LOT, on: day('2026-04-15'), count: 2, weight: 100, into: 9 },
    1,
  );
  if (typeof split === 'string') throw new Error(split);
  const received = split.lots?.find(({ split }) => split);
  const sold: Product = {
    ...split,
    trades: [
      ...(split.trades ?? []),
      trade('2026-05-20', 'sell', 4, { price: 12_000, weight: 100, lotId: received?.id ?? '' }),
    ],
  };

  it('分けた月をまたいで、分けた後に一部を売っても、手計算と合う', () => {
    const months = monthsOf([entryOf(sold)], '2026-06-15');
    expect(values(months)).toEqual([
      ...[12_000_000, 18_000_000, 20_000_000, 20_900_000, 18_000_000, 19_500_000],
    ]);
    expect(changes(months)).toEqual([
      undefined,
      [4_500_000, 1_500_000, 0],
      [0, 2_000_000, 0],
      // 分けて 100 g 減った分も、値動きに入る
      [0, 900_000, 0],
      [-4_800_000, 1_900_000, 0],
      [0, 1_500_000, 0],
    ]);
    // 平均の買値は 8,250 円/g。5 月は、受け取った 9 本のうち残り 5 本分
    expect(months.map(({ invested }) => invested)).toEqual([
      ...[12_000_000, 16_500_000, 16_500_000, 16_500_000, 12_833_333, 12_833_333],
    ]);
  });

  it('後で分けていても、買った月の買い足しに、受け取ったバーの分を重ねない', () => {
    const empty = entry(
      { balances: [{ on: day('2025-12-01'), amount: 0, checkedAt: 1 }] },
      { type: 'cash' },
    );
    const months = monthsOf([entryOf(sold), empty], '2026-06-15');
    expect(changes(months)[1]).toEqual([12_000_000, 0, 0]);
  });
});

describe('株式分割・併合と月末', () => {
  it('東京の株は、効力の日が翌月でも、権利落ち日からは分割の後の数と値段で数える', () => {
    // 10/1 に 1:3。権利落ち日は 9/29
    const months = monthsOf(
      [
        entry({
          lots: [lot({ cost: 3000, boughtOn: day('2026-08-10') })],
          trades: [
            trade('2026-09-28', 'buy', 30, { price: 3300 }),
            trade('2026-09-29', 'sell', 60, { price: 1100 }),
          ],
          stockSplits: [
            {
              ...{ id: '000000000050', on: day('2026-10-01'), from: 1, to: 3, done: true },
              lots: [{ id: LOT }],
            },
          ],
          quotes: quotes(['2026-08-31', 3000], ['2026-09-28', 3300], ['2026-10-15', 1200]),
        }),
      ],
      '2026-11-15',
    );
    expect(values(months)).toEqual([300_000, 363_000, 396_000, 396_000]);
    expect(changes(months)).toEqual([undefined, [33_000, 30_000, 0], [0, 33_000, 0], [0, 0, 0]]);
  });

  it('併合で切り捨てた端数は、値動きに入る', () => {
    const months = monthsOf(
      [
        entry(
          {
            lots: [lot({ quantity: 105, cost: 100, boughtOn: day('2026-04-01') })],
            stockSplits: [
              {
                ...{ id: '000000000050', on: day('2026-05-08'), from: 10, to: 1, done: true },
                lots: [{ id: LOT }],
              },
            ],
            quotes: quotes(['2026-04-30', 100], ['2026-05-29', 1100]),
          },
          { type: 'stock-foreign' },
        ),
      ],
      '2026-06-15',
    );
    expect(values(months)).toEqual([10_500, 11_000, 11_000]);
    expect(changes(months)[1]).toEqual([0, 500, 0]);
    expect(months.map(({ invested }) => invested)).toEqual([10_500, 10_000, 10_000]);
  });

  it('予定のままの分割は数に当てず、後の値段を、分割の前の単位に直す', () => {
    const months = monthsOf(
      [
        entry(
          {
            lots: [lot({ cost: 900, boughtOn: day('2026-04-01') })],
            stockSplits: [
              { id: '000000000050', on: day('2026-05-08'), from: 1, to: 2, done: false },
            ],
            quotes: quotes(['2026-04-30', 1000], ['2026-05-29', 520]),
          },
          { type: 'stock-foreign' },
        ),
      ],
      '2026-06-15',
    );
    expect(values(months)).toEqual([100_000, 104_000, 104_000]);
    expect(changes(months)[1]).toEqual([0, 4000, 0]);
  });
});

describe('まとめた売買・投資信託・ドル・MMF', () => {
  const sum = (from: string, to: string) => ({
    ...{ id: '000000000060', lotId: LOT, kind: 'buy', from: day(from), to: day(to), count: 2 },
    // 50 株を、合わせて 500 円 (額は、数 × 値段を 1 億倍したもの)
    ...{ quantity: '500000', amount: '50000000000' },
  });
  const summed = (from: string, to: string) =>
    entry({
      lots: [lot({ cost: 10, boughtOn: day('2026-01-05') })],
      tradeSums: [sum(from, to)],
      quotes: quotes(['2026-01-05', 10]),
    });

  it('月の中に収まる合計は、その月の買い足しになる', () => {
    const months = monthsOf([summed('2026-02-03', '2026-02-20')], '2026-03-15');
    expect(values(months)).toEqual([1000, 1500, 1500]);
    expect(changes(months)[1]).toEqual([500, 0, 0]);
  });

  it('月をまたぐ合計の途中の月末は、いまの数で埋めない', () => {
    const months = monthsOf([summed('2026-02-10', '2026-04-10')], '2026-04-15');
    expect(values(months)).toEqual([1000, undefined, undefined, 1500]);
    expect(months.map(({ missing }) => missing.quantity)).toEqual([0, 1, 1, 0]);
    expect(changes(months)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('投資信託は 1 万口あたりで、売った額も 1 万口あたりで数える', () => {
    const months = monthsOf(
      [
        entry(
          {
            lots: [lot({ quantity: 1_000_000, cost: 10_000, boughtOn: day('2026-04-01') })],
            trades: [trade('2026-05-10', 'sell', 400_000, { price: 12_000 })],
            quotes: quotes(['2026-04-30', 11_000], ['2026-05-31', 13_000]),
          },
          { type: 'fund' },
        ),
      ],
      '2026-06-15',
    );
    expect(values(months)).toEqual([1_100_000, 780_000, 780_000]);
    expect(changes(months)[1]).toEqual([-480_000, 160_000, 0]);
  });

  it('ドル建てで売った額は、売った日のレートで円にする', () => {
    const months = monthsOf(
      [
        entry(
          {
            lots: [lot({ quantity: 10, cost: 20, usdSen: 15_000, boughtOn: day('2026-04-01') })],
            trades: [trade('2026-05-15', 'sell', 4, { price: 30, usdSen: 15_500 })],
            quotes: quotes(['2026-04-30', 25], ['2026-05-29', 28]),
          },
          { type: 'stock-foreign', currency: 'usd' },
        ),
      ],
      '2026-06-01',
      [
        { on: day('2026-04-30'), sen: 15_000 },
        { on: day('2026-05-29'), sen: 16_000 },
      ],
    );
    expect(values(months)).toEqual([37_500, 26_880, 26_880]);
    expect(changes(months)[1]).toEqual([-18_600, 7980, 0]);
  });

  it('ドル MMF の再投資は残高の増減に入り、取得額には入った日のレートで足す', () => {
    const months = monthsOf(
      [
        entry(
          {
            balances: [
              { on: day('2026-04-30'), amount: 100, checkedAt: 1 },
              { on: day('2026-05-29'), amount: 150, checkedAt: 1 },
            ],
            dividendLog: [{ id: '000000000070', on: day('2026-05-29'), amount: 60, received: 50 }],
          },
          {
            type: 'mmf',
            currency: 'usd',
            paid: { on: day('2026-04-30'), balance: 100, yen: 15_000 },
          },
        ),
      ],
      '2026-06-01',
      [
        { on: day('2026-04-30'), sen: 15_000 },
        { on: day('2026-05-29'), sen: 16_000 },
      ],
    );
    expect(values(months)).toEqual([15_000, 24_000, 24_000]);
    expect(changes(months)[1]).toEqual([8000, 1000, 0]);
    expect(months.map(({ invested }) => invested)).toEqual([15_000, 23_000, 23_000]);
  });
});

describe('大きい額と長い年月', () => {
  it('数兆円でも 1 円までずれず、うるう年をまたいでさかのぼれる', () => {
    const entries = [
      entry({
        lots: [lot({ quantity: 5_000_000, boughtOn: day('2000-01-31') })],
        quotes: quotes(['2000-01-31', 999_999.5]),
      }),
    ];
    const trend = trendOf(entries, [], day('2026-06-15'), [], keeperOf({ filter: {}, query: '' }));
    expect(trend.count).toBe(318);
    const oldest = trendMonths(trend, 26);
    expect(oldest).toHaveLength(6);
    expect(oldest.slice(0, 2).map(({ on, value }) => [on, value])).toEqual([
      ['2000-01-31', 4_999_997_500_000],
      ['2000-02-29', 4_999_997_500_000],
    ]);
  });
});
