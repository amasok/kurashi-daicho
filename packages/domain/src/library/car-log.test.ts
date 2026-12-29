// 車の記録のまとめ (docs/care.md の「車の記録」)。車と店は架空のもの
import { describe, expect, it } from 'vitest';
import { carLog, hasCarLog } from './car-log.ts';
import { type CareRecord, type Fill, MAX_CARE_RECORDS, type Product } from './product.ts';
import { careIdOf, date } from './test-support.ts';

const today = date('2026-12-28');
const car = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
let count = 0;
const fill = (on: string, rest: Partial<Fill> = {}): Fill => {
  count += 1;
  return { id: careIdOf(count), on: date(on), ...rest };
};
const care = (on: string, rest: Partial<CareRecord> = {}): CareRecord => {
  count += 1;
  return { ...{ id: careIdOf(count), taskId: careIdOf(1), on: date(on) }, ...rest };
};
const full = (on: string, odometer: number, price?: number, quantity = 30): Fill =>
  fill(on, { odometer, quantity, ...(price !== undefined && { price }) });

describe('期間', () => {
  it('「この 1 年」は、今月までの 12 か月。その前と、先の日付は入れない', () => {
    const product = car({
      fuel: [
        full('2025-12-31', 900, 1),
        full('2026-01-01', 1000, 10),
        full('2026-12-29', 9000, 100),
      ],
      careLog: [care('2025-12-31', { price: 1000 }), care('2026-12-28', { price: 10_000 })],
    });
    const year = carLog(product, today, 'year');
    expect(year.spent).toEqual({ fuel: 10, care: 10_000 });
    expect(year.months.map(({ month }) => month)).toEqual(['2026-12-01', '2026-01-01']);
    expect(year.future).toBe(1);
    expect(carLog(product, today, 'all').spent).toEqual({ fuel: 11, care: 11_000 });
  });

  it('記録がなければ、何も出さない', () => {
    const log = carLog(car(), today, 'all');
    expect(log).toMatchObject({ months: [], shops: [], unpriced: 0, folded: 0 });
    for (const name of ['spent', 'distance', 'perKm', 'monthly', 'economy'] as const) {
      expect(log[name]).toBeUndefined();
    }
    expect(hasCarLog(car())).toBe(false);
    expect(hasCarLog(car({ fuel: [fill('2026-12-01')] }))).toBe(true);
    expect(hasCarLog({ ...car({ careLog: [care('2026-12-01')] }), kind: 'home' })).toBe(false);
  });
});

describe('1 km あたり', () => {
  it('はじめの給油は入れず、その後の給油とメンテを、間の距離で割る', () => {
    const product = car({
      fuel: [
        full('2026-10-01', 1000, 9999),
        full('2026-11-01', 1500, 5000),
        full('2026-12-01', 2000, 5000),
      ],
      careLog: [
        care('2026-10-01', { price: 777 }),
        care('2026-11-10', { price: 2000 }),
        care('2026-12-10', { price: 888 }),
      ],
    });
    expect(carLog(product, today, 'all').perKm).toBeCloseTo(12);
  });

  it('買ったときの距離と、給油を付け始める前のメンテの距離からは数えない', () => {
    const product = car({
      ...{ purchasedOn: date('2020-01-01'), vehicle: { odometer: 0 } },
      careLog: [care('2024-01-01', { odometer: 40_000 })],
      fuel: [full('2026-11-01', 60_000, 5000), full('2026-12-01', 60_500, 5000)],
    });
    const log = carLog(product, today, 'all');
    expect(log.perKm).toBeCloseTo(10);
    expect(log.distance).toBe(60_500);
    expect(carLog(product, today, 'year').distance).toBe(500);
  });

  it('金額の欠けた給油の間は、額と距離の両方から外す', () => {
    const product = car({
      fuel: [full('2026-10-01', 1000, 1), full('2026-11-01', 1500), full('2026-12-01', 2000, 5000)],
    });
    const log = carLog(product, today, 'all');
    expect(log.perKm).toBeCloseTo(10);
    expect(log.unpriced).toBe(1);
  });

  it('30 日あいていないか、距離のつじつまが合わなければ、出さない', () => {
    const short = car({ fuel: [full('2026-12-01', 1000, 1), full('2026-12-30', 1500, 1)] });
    expect(carLog(short, date('2026-12-30'), 'all').perKm).toBeUndefined();
    const wrong = car({
      fuel: [
        full('2026-10-01', 45_000, 1),
        full('2026-11-10', 4550, 1),
        full('2026-12-01', 45_900, 9000),
      ],
    });
    // 打ちまちがいの距離はとばし、その給油の額は入れる
    expect(carLog(wrong, today, 'all').perKm).toBeCloseTo(9001 / 900);
  });
});

describe('1 か月あたり', () => {
  it('記録のある月数で割り、1 か月に満たなければ 1 か月とする', () => {
    expect(carLog(car({ fuel: [full('2026-12-20', 1, 5000)] }), today, 'year').monthly).toBe(5000);
    const half = car({ fuel: [full('2026-07-01', 1, 6000), full('2026-12-01', 2, 6000)] });
    expect(carLog(half, today, 'year').monthly).toBeCloseTo(2018, -1);
  });

  it('給油は、残っているいちばん古いものから数え、古いメンテの分だけ薄めない', () => {
    const product = car({
      fuel: [full('2026-11-28', 1, 5000)],
      careLog: [care('2024-12-28', { price: 24_000 })],
    });
    // 給油は約 1 か月で 5,000 円、メンテは約 24 か月で 24,000 円
    const monthly = carLog(product, today, 'all').monthly ?? 0;
    expect(monthly).toBeGreaterThan(5700);
    expect(monthly).toBeLessThan(6100);
  });

  it('金額のない古いメンテは、数え始めにしない。手放した車は、手放した日まで', () => {
    const free = car({ careLog: [care('2020-01-01'), care('2026-12-20', { price: 3000 })] });
    expect(carLog(free, today, 'all').monthly).toBe(3000);
    const parted = car({ fuel: [full('2020-01-01', 1, 5000)], disposedOn: date('2020-01-20') });
    expect(carLog(parted, today, 'all').monthly).toBe(5000);
  });
});

describe('棒', () => {
  it('払っていない月も 0 で入れ、長ければ年ごとにまとめる', () => {
    const recent = car({
      fuel: [full('2026-10-05', 1, 100)],
      careLog: [care('2026-12-01', { price: 5 })],
    });
    expect(carLog(recent, today, 'all').bars).toEqual({
      unit: 'month',
      list: [
        { from: '2026-10-01', fuel: 100, care: 0 },
        { from: '2026-11-01', fuel: 0, care: 0 },
        { from: '2026-12-01', fuel: 0, care: 5 },
      ],
    });
    const units = ['2025-01-31', '2024-12-31'].map((on) => {
      const { unit, list } = carLog(car({ fuel: [full(on, 1, 100)] }), today, 'all').bars;
      return [unit, list.length];
    });
    expect(units).toEqual([
      ['month', 24],
      ['year', 3],
    ]);
  });
});

describe('店', () => {
  it('同じ名前の店をまとめ、量で重みを付けた平均の、安い順にする', () => {
    const at = (
      on: string,
      shop: string | undefined,
      price: number | undefined,
      quantity: number,
    ) => fill(on, { quantity, ...(shop && { shop }), ...(price && { price }) });
    const product = car({
      fuel: [
        at('2026-10-01', 'みどり石油', 1700, 10),
        at('2026-10-02', 'ほしぞら商店', 1600, 10),
        at('2026-10-03', 'ﾐﾄﾞﾘ石油', 4500, 30),
        at('2026-10-04', undefined, 100, 1),
        at('2026-10-05', '金額のない店', undefined, 10),
      ],
    });
    expect(carLog(product, today, 'all').shops).toEqual([
      { name: 'ﾐﾄﾞﾘ石油', count: 2, perLiter: 155 },
      { name: 'ほしぞら商店', count: 1, perLiter: 160 },
    ]);
  });
});

describe('年表', () => {
  it('新しい順に月で分け、同じ日のメンテを 1 行にし、その月に終わった区間の燃費を出す', () => {
    const product = car({
      fuel: [
        full('2026-11-20', 1000, 5000),
        full('2026-12-10', 1450, 5100),
        full('2026-12-20', 2050, 5200),
      ],
      careLog: [care('2026-12-20', { price: 300 }), care('2026-12-20'), care('2026-12-01')],
    });
    const [december, november] = carLog(product, today, 'all').months;
    expect(december).toMatchObject({ month: '2026-12-01', price: 10_600, perLiter: 17.5 });
    expect(
      december?.rows.map((row) => [
        row.type,
        row.type === 'care' ? row.records.length : row.interval?.perLiter,
      ]),
    ).toEqual([
      ['care', 2],
      ['fuel', 20],
      ['fuel', 15],
      ['care', 1],
    ]);
    expect(december?.rows.map((row) => row.type === 'care' && row.price)).toEqual([
      300,
      false,
      false,
      undefined,
    ]);
    expect(november).toMatchObject({ price: 5000, perLiter: undefined });
  });
});

describe('入っていない分', () => {
  const years = [
    { year: 2024, count: 5, price: 1, quantity: 1 },
    { year: 2026, count: 2, price: 1, quantity: 1 },
  ];

  it('「すべて」では、まとめた回数をすべて数える', () => {
    const product = car({ fuel: [full('2025-06-01', 1)], fuelYears: years });
    expect(carLog(product, today, 'all').folded).toBe(7);
    // 期間より前の給油が残っていれば、「この 1 年」は欠けていない
    expect(carLog(product, today, 'year').folded).toBe(0);
    expect(
      carLog(car({ fuel: [full('2026-06-01', 1)], fuelYears: years }), today, 'year').folded,
    ).toBe(2);
  });

  it('やった記録が上限まであれば、外れたものがあるかもしれない', () => {
    const log = (length: number) =>
      carLog(car({ careLog: Array.from({ length }, () => care('2026-12-01')) }), today, 'all');
    expect(log(MAX_CARE_RECORDS - 1).isCareFull).toBe(false);
    expect(log(MAX_CARE_RECORDS).isCareFull).toBe(true);
  });
});
