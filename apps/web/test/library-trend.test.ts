// 資産の合計の推移 (docs/assets.md の「推移」)。中身もレートも架空のもので、額は手で計算した
import { splitLot } from '@torisetsu/domain/library';
import type { Asset, CalendarDate, Lot, Product, Quote, Trade } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import type { AssetFilter, Holder } from '../src/contexts/library/application/ports.ts';
import {
  trendMonths,
  type TrendMonth,
  trendOf,
} from '../src/contexts/library/application/trend.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-06-15');
const LOT = '000000000001';
const quotes = (...all: (readonly [string, number])[]): Quote[] =>
  all.map(([on, price]) => ({ on: day(on), price, checkedAt: 1 }));
const balances = (...all: (readonly [string, number])[]) =>
  all.map(([on, amount]) => ({ on: day(on), amount, checkedAt: 1 }));
const lot = (part: Partial<Lot> = {}): Lot => ({ ...{ id: LOT, quantity: 100 }, ...part });
let count = 100;
const trade = (on: string, kind: string, quantity: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: String((count += 1)).padStart(12, '0'), lotId: LOT, on: day(on), kind, quantity },
  ...part,
});
const entry = (part: Partial<Product>, asset: Partial<Asset> = {}): ProductEntry => ({
  ...{ id: String((count += 1)), vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name: 'ほしぞら食品', asset: { type: 'stock-jp', ...asset } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});

interface Options {
  readonly today?: CalendarDate;
  readonly rates?: readonly UsdRate[];
  readonly chosen?: readonly Holder[];
  readonly filter?: AssetFilter;
}
const trendIn = (
  entries: readonly ProductEntry[],
  { today = TODAY, rates = [], chosen = [], filter = {} }: Options = {},
) => trendOf(entries, chosen, today, rates, keeperOf({ filter, query: '' }));
const monthsOf = (entries: readonly ProductEntry[], options: Options = {}, page = 0) =>
  trendMonths(trendIn(entries, options), page);
const at = (months: readonly TrendMonth[], on: string): TrendMonth => {
  const found = months.find((month) => month.on === on);
  if (!found) throw new Error(`${on} がない: ${months.map((month) => month.on).join()}`);
  return found;
};

describe('月の区切り', () => {
  const since = (on: string) => [
    entry({ lots: [lot({ boughtOn: day(on) })], quotes: quotes([on, 10]) }),
  ];

  it('月の終わりの日と今日を並べ、うるう年の 2 月は 29 日になる', () => {
    const months = monthsOf(since('2023-12-31'), { today: day('2024-04-01') });
    expect(months.map(({ on }) => on)).toEqual([
      ...['2023-12-31', '2024-01-31', '2024-02-29', '2024-03-31', '2024-04-01'],
    ]);
  });

  it('今日が月の終わりの日でも、今月は 1 本だけ', () => {
    const months = monthsOf(since('2026-01-31'), { today: day('2026-02-28') });
    expect(months.map(({ on }) => on)).toEqual(['2026-01-31', '2026-02-28']);
  });

  it('12 か月ずつさかのぼり、いちばん古い記録の月で止まる', () => {
    const trend = trendIn(since('2025-01-20'));
    expect(trend.count).toBe(18);
    const days = [0, 1, 2].map((page) => trendMonths(trend, page).map(({ on }) => on));
    expect(days[0]).toHaveLength(12);
    expect([days[0]?.[0], days[0]?.at(-1)]).toEqual(['2025-07-31', '2026-06-15']);
    expect(days[1]).toHaveLength(6);
    expect([days[1]?.[0], days[1]?.at(-1)]).toEqual(['2025-01-31', '2025-06-30']);
    expect(days[2]).toEqual([]);
  });

  it('どの分け方でも、ページの境の月の差は同じ', () => {
    const entries = [
      entry({
        lots: [lot({ boughtOn: day('2025-01-20'), cost: 10 })],
        quotes: quotes(['2025-01-20', 10], ['2025-06-10', 30], ['2025-07-10', 50]),
      }),
    ];
    expect(monthsOf(entries)[0]?.change).toMatchObject({ amount: 2000, moved: 2000 });
  });

  it('記録が今月だけか、1 つもなければ 1 か月', () => {
    expect(trendIn(since('2026-06-01')).count).toBe(1);
    expect(trendIn([]).count).toBe(1);
    expect(monthsOf([])).toMatchObject([{ on: TODAY, value: 0 }]);
  });
});

describe('評価額と、前の月との差', () => {
  // 3/10 に 100 株を 1,000 円で買い、4/15 に 50 株を 1,300 円で買い足し、5/20 に 30 株を 1,500 円で売った
  const bought = entry({
    lots: [lot({ cost: 1000, boughtOn: day('2026-03-10') })],
    trades: [
      trade('2026-04-15', 'buy', 50, { price: 1300 }),
      trade('2026-05-20', 'sell', 30, { price: 1500 }),
    ],
    quotes: quotes(
      ['2026-03-31', 1100],
      ['2026-04-30', 1200],
      ['2026-05-10', 1600],
      ['2026-06-12', 1400],
    ),
  });

  it('その日の数とその日までの値段を掛け、差を、買い足しと値動きに分ける', () => {
    const months = monthsOf([bought]);
    expect(months.map(({ on, value }) => [on, value])).toEqual([
      ['2026-03-31', 110_000],
      ['2026-04-30', 180_000],
      ['2026-05-31', 192_000],
      ['2026-06-15', 168_000],
    ]);
    expect(at(months, '2026-03-31').change).toBeUndefined();
    expect(at(months, '2026-04-30').change).toEqual({
      ...{ amount: 70_000, traded: 65_000, moved: 5_000, other: 0 },
    });
    expect(at(months, '2026-05-31').change).toEqual({
      ...{ amount: 12_000, traded: -45_000, moved: 57_000, other: 0 },
    });
    expect(at(months, '2026-06-15').change).toEqual({
      ...{ amount: -24_000, traded: 0, moved: -24_000, other: 0 },
    });
    // 平均の買値は (100,000 + 65,000) ÷ 150 = 1,100 円
    expect(months.map(({ invested }) => invested)).toEqual([100_000, 165_000, 132_000, 132_000]);
  });

  it('月の終わりの日の売買は、その月に入る', () => {
    const months = monthsOf([
      entry({
        lots: [lot({ cost: 10, boughtOn: day('2026-03-31') })],
        trades: [
          trade('2026-04-30', 'buy', 100, { price: 10 }),
          trade('2026-05-01', 'buy', 1, { price: 10 }),
        ],
        quotes: quotes(['2026-03-01', 10]),
      }),
    ]);
    expect(months.map(({ value }) => value)).toEqual([1000, 2000, 2010, 2010]);
    expect(months.map(({ change }) => change?.traded)).toEqual([undefined, 1000, 10, 0]);
  });

  it('株式分割の前は、前の数と前の値段で掛け、分割では額が動かない', () => {
    const months = monthsOf([
      entry(
        {
          lots: [lot({ quantity: 10, cost: 500, boughtOn: day('2026-03-02') })],
          stockSplits: [
            {
              ...{ id: '000000000050', on: day('2026-05-08'), from: 1, to: 5, done: true },
              lots: [{ id: LOT }],
            },
          ],
          quotes: quotes(['2026-04-20', 600], ['2026-06-10', 130]),
        },
        { type: 'stock-foreign' },
      ),
    ]);
    // 4 月は 10 株 × 600 円、5 月は 50 株 × 120 円 (600 ÷ 5)、今日は 50 株 × 130 円
    expect(months.map(({ value }) => value)).toEqual([6000, 6000, 6500]);
    expect(months.map(({ invested }) => invested)).toEqual([5000, 5000, 5000]);
    expect(at(months, TODAY).change).toMatchObject({ traded: 0, moved: 500, other: 0 });
  });

  it('ドルは、それぞれの日のレートで円にし、為替の分は値動きに入る', () => {
    const rates = [
      { on: day('2026-04-10'), sen: 15_000 },
      { on: day('2026-04-30'), sen: 15_500 },
      { on: day('2026-05-29'), sen: 16_000 },
      { on: day('2026-06-15'), sen: 14_000 },
    ];
    const stock = entry(
      {
        lots: [lot({ quantity: 10, cost: 20, usdSen: 15_000, boughtOn: day('2026-04-10') })],
        quotes: quotes(['2026-04-10', 20]),
      },
      { type: 'stock-foreign', currency: 'usd' },
    );
    const account = entry(
      { balances: balances(['2026-04-20', 100], ['2026-05-20', 150.5]) },
      { type: 'cash', currency: 'usd' },
    );
    const months = monthsOf([stock, account], { rates });
    // 4 月 200 ドル + 100 ドル、5 月 200 ドル + 150.5 ドル
    expect(months.map(({ value }) => value)).toEqual([46_500, 56_080, 49_070]);
    // 残高の増えた 50.5 ドル × 160 円 = 8,080 円。残りの 300 ドル × 5 円は為替
    expect(at(months, '2026-05-31').change).toEqual({
      ...{ amount: 9580, traded: 8080, moved: 1500, other: 0 },
    });
  });

  it('金の精錬分割では、前も後も、重さを 2 度数えない', () => {
    const gold = (part: Partial<Product>) =>
      entry({ quotes: quotes(['2026-04-01', 10_000]), ...part }, { type: 'gold' });
    const split = { on: day('2026-05-10'), weight: 500, quantity: 1 };
    // 500 g を 2 本持ち、1 本を 100 g 5 本に分けた。売買の記録がなければ、残りの本数が直してある
    const simple = gold({
      lots: [
        lot({ quantity: 1, weight: 500, cost: 8000, boughtOn: day('2026-04-02') }),
        {
          ...lot({ id: '000000000002', quantity: 5, weight: 100, cost: 8000 }),
          ...{ boughtOn: day('2026-04-02'), split },
        },
      ],
    });
    const months = monthsOf([simple]);
    expect(months.map(({ value }) => value)).toEqual([10_000_000, 10_000_000, 10_000_000]);
    expect(months.map(({ invested }) => invested)).toEqual([8_000_000, 8_000_000, 8_000_000]);
    expect(at(months, '2026-05-31').change).toMatchObject({ traded: 0, moved: 0, other: 0 });
  });
});

describe('正直に出す', () => {
  it('値段や残高が前の月のままなら数え、まだないものは、合計に入れずに数える', () => {
    const months = monthsOf([
      entry({ lots: [lot({ cost: 1 })], quotes: quotes(['2026-03-10', 10]) }),
      entry({
        lots: [lot({ cost: 1, boughtOn: day('2026-01-01') })],
        quotes: quotes(['2026-05-02', 20]),
      }),
      entry({ balances: balances(['2026-05-05', 700]) }, { type: 'cash' }),
    ]);
    expect(at(months, '2026-03-31')).toMatchObject({
      ...{ value: 1000, missing: { price: 1, balance: 1, quantity: 0, rate: 0 } },
      unsure: { oldPrices: 0, oldBalances: 0, undated: 1, uncosted: 0 },
    });
    expect(at(months, '2026-04-30')).toMatchObject({ value: 1000, unsure: { oldPrices: 1 } });
    // 前からあったものの額が分かっただけなので、買い足しにも値動きにもしない
    expect(at(months, '2026-05-31').change).toEqual({
      ...{ amount: 2700, traded: 0, moved: 0, other: 2700 },
    });
    expect(at(months, TODAY)).toMatchObject({
      value: 3700,
      unsure: { oldPrices: 2, oldBalances: 1 },
    });
  });

  it('実際の数に合わせた前の数は、いまの数で埋めない', () => {
    const adjusted = entry({
      lots: [lot({ cost: 10, boughtOn: day('2026-03-01') })],
      trades: [trade('2026-05-10', 'adjust', 120)],
      quotes: quotes(['2026-03-01', 10]),
    });
    const months = monthsOf([adjusted]);
    expect(months.map(({ value }) => value)).toEqual([undefined, undefined, 1200, 1200]);
    expect(at(months, '2026-04-30').missing.quantity).toBe(1);
    expect(at(months, '2026-05-31').change).toBeUndefined();
  });

  it('値段のない買い増しは、値動きと分けない', () => {
    const months = monthsOf([
      entry({
        lots: [lot({ cost: 10, boughtOn: day('2026-04-01') })],
        trades: [trade('2026-05-10', 'buy', 50)],
        quotes: quotes(['2026-04-01', 10]),
      }),
    ]);
    expect(at(months, '2026-05-31')).toMatchObject({
      change: { amount: 500, traded: 0, moved: 0, other: 500 },
      unsure: { uncosted: 1 },
      // 取得額が分からなければ、差の分かるものがない
      invested: undefined,
    });
  });

  it('その日のレートがなければ、近くの日のもので埋めない', () => {
    const stock = entry(
      { lots: [lot({ boughtOn: day('2026-04-01') })], quotes: quotes(['2026-04-01', 1]) },
      { type: 'stock-foreign', currency: 'usd' },
    );
    const months = monthsOf([stock], { rates: [{ on: day('2026-04-10'), sen: 15_000 }] });
    expect(at(months, '2026-04-30')).toMatchObject({ value: undefined, missing: { rate: 1 } });
    // 今日だけは、いまの合計と同じく、最後に取れたレートを使う
    expect(at(months, TODAY).value).toBe(15_000);
  });

  it('個人向け国債は、買った日が分からなければ、今日だけを数える', () => {
    const bond = (boughtOn?: string) =>
      entry(
        { lots: [lot({ quantity: 10_000, ...(boughtOn && { boughtOn: day(boughtOn) }) })] },
        {
          type: 'bond',
          bond: { rate: 100, months: [6, 12], maturesOn: day('2036-06-15'), retail: true },
        },
      );
    const months = monthsOf([bond('2026-05-01'), bond()]);
    expect(months.map(({ value }) => value)).toEqual([10_000, 20_000]);
    expect(at(months, '2026-05-31').missing.quantity).toBe(1);
  });
});

describe('手放したものと消したもの', () => {
  const part: Partial<Product> = {
    lots: [lot({ cost: 10, boughtOn: day('2026-03-01') })],
    quotes: quotes(['2026-03-01', 12]),
  };

  it('手放した日の前まで数え、売った額が分かれば、値動きと分ける', () => {
    const sold = entry({
      ...{ ...part, disposedOn: day('2026-04-30') },
      disposal: { how: 'sold', amount: 1500 },
    });
    const kept = entry({ balances: balances(['2026-03-01', 1]) }, { type: 'cash' });
    const months = monthsOf([sold, kept]);
    expect(months.map(({ value }) => value)).toEqual([1201, 1, 1, 1]);
    expect(at(months, '2026-04-30').change).toEqual({
      ...{ amount: -1200, traded: -1500, moved: 300, other: 0 },
    });
  });

  // 4/10 に 15 円で全部売り、それから手放したことにした
  const soldOut = (on: string, disposal?: Product['disposal']) => [
    entry({
      ...{ ...part, trades: [trade('2026-04-10', 'sell', 100, { price: 15 })] },
      ...{ disposedOn: day(on), ...(disposal && { disposal }) },
    }),
    entry({ balances: balances(['2026-03-01', 1]) }, { type: 'cash' }),
  ];
  it.each([
    ['2026-04-20', { how: 'sold', amount: 1500 }],
    ['2026-05-20', { how: 'sold', amount: 1500 }],
    ['2026-04-20', undefined],
  ])('売り切った後に手放しても (%s、%o)、売った額を 2 度数えない', (on, disposal) => {
    const months = monthsOf(soldOut(on, disposal));
    expect(at(months, '2026-04-30').change).toEqual({
      ...{ amount: -1200, traded: -1500, moved: 300, other: 0 },
    });
    expect(at(months, '2026-05-31').change).toEqual({ amount: 0, traded: 0, moved: 0, other: 0 });
  });

  it('残高で持つものは、残っていた残高だけが減り、手放した後の残高は数えない', () => {
    const account = entry(
      {
        balances: balances(['2026-03-01', 1000], ['2026-04-10', 400], ['2026-05-02', 0]),
        ...{ disposedOn: day('2026-04-20'), disposal: { how: 'sold', amount: 1000 } },
      },
      { type: 'mmf' },
    );
    const kept = entry({ balances: balances(['2026-03-01', 1]) }, { type: 'cash' });
    const months = monthsOf([account, kept]);
    expect(at(months, '2026-04-30').change).toEqual({
      ...{ amount: -1000, traded: -1000, moved: 0, other: 0 },
    });
    expect(at(months, '2026-05-31').change).toMatchObject({ traded: 0, moved: 0 });
  });

  it('先の日付で手放したものも、今日の差に、売った額が入る', () => {
    const sold = entry({
      ...{ ...part, disposedOn: day('2026-06-20') },
      disposal: { how: 'sold', amount: 1500 },
    });
    expect(at(monthsOf([sold]), TODAY).change).toMatchObject({ traded: -1500, moved: 300 });
  });

  it('額が分からないか、譲ったものは、どちらとも言えない分にする', () => {
    const given = entry({ ...part, disposedOn: day('2026-04-10'), disposal: { how: 'given' } });
    const kept = entry({ balances: balances(['2026-03-01', 1]) }, { type: 'cash' });
    expect(at(monthsOf([given, kept]), '2026-04-30').change).toEqual({
      ...{ amount: -1200, traded: 0, moved: 0, other: -1200 },
    });
  });

  it('消したものは、前の月にも入れない', () => {
    const deleted = entry({ ...part, deletedAt: 1 });
    expect(trendIn([deleted]).count).toBe(1);
  });

  it('売り切ったものも、前の月には入れる', () => {
    const months = monthsOf([
      entry({ ...part, trades: [trade('2026-05-01', 'sell', 100, { price: 20 })] }),
      entry({ balances: balances(['2026-03-01', 1]) }, { type: 'cash' }),
    ]);
    expect(months.map(({ value }) => value)).toEqual([1201, 1201, 1, 1]);
    expect(at(months, '2026-05-31').change).toMatchObject({ traded: -2000, moved: 800 });
  });
});

it('何も持っていなかった間は 0 円で、その前へもさかのぼれる', () => {
  const entries = [
    entry({
      lots: [lot({ cost: 10, boughtOn: day('2022-01-05') })],
      trades: [trade('2022-03-10', 'sell', 100, { price: 15 })],
      quotes: quotes(['2022-01-05', 12]),
    }),
    entry({
      lots: [lot({ quantity: 10, cost: 11, boughtOn: day('2026-06-10') })],
      quotes: quotes(['2026-06-10', 11]),
    }),
  ];
  const trend = trendIn(entries);
  expect(trend).toMatchObject({ count: 54, since: '2022-01-05' });
  const empty = trendMonths(trend, 1);
  expect(empty.map(({ value }) => value)).toEqual(Array.from({ length: 12 }, () => 0));
  const first = trendMonths(trend, 4);
  expect(first.map(({ value }) => value).slice(0, 3)).toEqual([1200, 1200, 0]);
  expect(at(first, '2022-03-31').change).toMatchObject({ traded: -1500, moved: 300 });
  expect(at(monthsOf(entries), TODAY).change).toMatchObject({ amount: 110, traded: 110 });
});

describe('しぼる', () => {
  const part = {
    lots: [
      lot({ holder: 'はると', wrapper: 'nisa-growth', boughtOn: day('2026-04-01') }),
      lot({ id: '000000000002', holder: 'みお', wrapper: 'specific', quantity: 10 }),
    ],
    quotes: quotes(['2026-04-01', 10]),
  };
  const two = entry(part);

  it('選んだ人か、条件に当てはまる持ち分だけを数える', () => {
    expect(monthsOf([two], { chosen: ['みお'] }).map(({ value }) => value)).toEqual([
      100, 100, 100,
    ]);
    expect(monthsOf([two]).map(({ value }) => value)).toEqual([1100, 1100, 1100]);
  });

  it('精錬分割した片方だけにしぼると、移した分を値動きにしない', () => {
    const bought = entry(
      {
        lots: [
          lot({
            quantity: 1,
            weight: 500,
            cost: 8000,
            boughtOn: day('2026-03-01'),
            account: '自宅',
          }),
        ],
        // 売買のある持ち分だけが、分割に出した分を記録に残す
        trades: [trade('2026-03-02', 'buy', 1, { price: 8000, weight: 500 })],
        quotes: quotes(['2026-03-01', 10_000]),
      },
      { type: 'gold' },
    );
    const split = splitLot(
      bought.product as Product,
      { id: LOT, on: day('2026-05-10'), count: 1, weight: 100, into: 5 },
      1,
    );
    if (typeof split === 'string') throw new Error(split);
    const lots = split.lots?.map((each) => (each.split ? { ...each, account: '貸金庫' } : each));
    const gold = { ...bought, product: { ...split, ...(lots && { lots }) } };
    const inMay = (account?: string) =>
      at(monthsOf([gold], { filter: account ? { account: [account] } : {} }), '2026-05-31').change;
    expect(inMay()).toEqual({ amount: 0, traded: 0, moved: 0, other: 0 });
    expect(inMay('自宅')).toMatchObject({ amount: -5_000_000, moved: 0, other: -5_000_000 });
    expect(inMay('貸金庫')).toMatchObject({ amount: 5_000_000, moved: 0, other: 5_000_000 });
  });

  it('一部にしぼると、手放した額は銘柄に 1 つなので、分けない', () => {
    const sold = entry({
      ...{ ...part, disposedOn: day('2026-05-10') },
      disposal: { how: 'sold', amount: 1100 },
    });
    const kept = entry({ balances: balances(['2026-04-01', 1]) }, { type: 'cash', holder: 'みお' });
    expect(at(monthsOf([sold, kept]), '2026-05-31').change).toMatchObject({ traded: -1100 });
    expect(at(monthsOf([sold, kept], { chosen: ['みお'] }), '2026-05-31').change).toEqual({
      ...{ amount: -100, traded: 0, moved: 0, other: -100 },
    });
  });
});

it('種類ごとの額は、足すと合計になり、いつも同じ順に並ぶ', () => {
  const months = monthsOf([
    entry({ balances: balances(['2026-04-01', 5]) }, { type: 'cash' }),
    entry({ lots: [lot()], quotes: quotes(['2026-04-01', 2]) }, { type: '知らない種類' }),
    entry({ lots: [lot()], quotes: quotes(['2026-04-01', 1]) }, { type: 'etf' }),
    entry({ lots: [lot()], quotes: quotes(['2026-04-01', 3]) }),
  ]);
  expect(at(months, '2026-04-30').types).toMatchObject([
    { type: 'stock-jp', value: 300 },
    { type: 'etf', value: 100 },
    { type: 'cash', value: 5 },
    { type: 'other', value: 200 },
  ]);
});
