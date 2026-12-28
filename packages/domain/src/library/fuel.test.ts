// 給油の、足す・直す・消すと、燃費と値段の計算 (docs/care.md の「給油」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent, uncheckedItems } from './agent-mark.ts';
import { shownCare } from './care.ts';
import {
  addFill,
  fillsOf,
  type FillInput,
  fuelEconomy,
  fuelIntervals,
  fuelPriceRise,
  fuelSpending,
  fuelYearsOf,
  literPrice,
  removeFill,
  replaceFill,
} from './fuel.ts';
import { odometerMismatch, steadyReadings } from './odometer.ts';
import { type Fill, MAX_FILLS, parseProduct, type Product } from './product.ts';
import { careIdOf, date, product } from './test-support.ts';

const today = date('2026-12-28');
const car: Product = {
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
};
const carWith = (...fuel: Fill[]): Product => ({ ...car, fuel });
const fill = (number: number, on: string, rest: Partial<Fill> = {}): Fill => ({
  ...{ id: careIdOf(number), on: date(on) },
  ...rest,
});
const done = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};

describe('足す・直す・消す', () => {
  const input: FillInput = {
    ...{ id: careIdOf(1), on: date('2026-12-01'), price: 6500, quantity: 38.52 },
    ...{ odometer: 45_210, partial: false, shop: ' ほしぞら\n商店 ', note: ' 洗車も ' },
  };

  it('足すと、満タンの印も空の項目も残さない', () => {
    const added = done(addFill(car, input, 5));
    expect(added).toEqual({
      ...car,
      editedAt: 5,
      fuel: [
        {
          ...{ id: careIdOf(1), on: '2026-12-01', price: 6500, quantity: 38.52, odometer: 45_210 },
          ...{ shop: 'ほしぞら 商店', note: '洗車も' },
        },
      ],
    });
    expect(parseProduct(JSON.stringify(added)).status).toBe('editable');
  });

  it('車でないものと、範囲を外れた値は断る', () => {
    for (const kind of ['home', 'supply', 'product']) {
      expect(addFill({ ...car, kind }, input, 5)).toBe('invalid');
    }
    for (const wrong of [
      ...[{ price: -1 }, { price: 1.5 }, { quantity: 0 }, { quantity: 1000 }, { quantity: NaN }],
      ...[{ odometer: -1 }, { odometer: 1.5 }, { shop: '長'.repeat(41) }],
      { note: '長'.repeat(101) },
    ]) {
      expect(addFill(car, { ...input, ...wrong }, 5)).toBe('invalid');
    }
  });

  it('同じ ID は、もうまとめてあっても、2 度足さない', () => {
    expect(addFill(carWith(fill(1, '2026-12-01')), input, 5)).toBe('changed');
    expect(addFill({ ...car, fuelFolded: [{ id: careIdOf(1) }] }, input, 5)).toBe('changed');
  });

  it('直すと、省いた項目はなくし、知らない項目と範囲を外れた元の値は残す', () => {
    const found = { ...fill(1, '2026-12-01', { price: -5, shop: '店' }), future: 1 };
    const { id, on } = found;
    const same = done(replaceFill(carWith(found), { id, on, price: -5 }, 5));
    // 金額も量も日付も変えていなければ、値を直した印は付けない
    expect(same.fuel).toEqual([{ id, on, price: -5, future: 1 }]);
    const changed = done(replaceFill(carWith(found), { id, on, price: 5 }, 5));
    expect(changed.fuel).toEqual([{ id, on, price: 5, future: 1, edited: true }]);
    expect(replaceFill(carWith(found), { id, on, price: -6 }, 5)).toBe('invalid');
    expect(replaceFill(car, { id, on }, 5)).toBe('changed');
  });

  it('消して 1 つもなくなれば、項目ごと外す', () => {
    expect(removeFill(carWith(fill(1, '2026-12-01')), careIdOf(1), 5)).toEqual({
      ...car,
      editedAt: 5,
    });
  });

  it('30 を超えると、いちばん古いものを、消さずに合計へ入れる', () => {
    const fills = Array.from({ length: MAX_FILLS }, (_, index) =>
      fill(100 + index, `2026-11-${String(30 - index).padStart(2, '0')}`, {
        ...{ price: 100, quantity: 0.1, odometer: 1000 - index },
      }),
    );
    const added = done(addFill(carWith(...fills), input, 5));
    expect(added.fuel).toHaveLength(MAX_FILLS);
    expect(added.fuel?.some(({ id }) => id === careIdOf(129))).toBe(false);
    expect(added.fuelYears).toEqual([
      { year: 2026, count: 1, price: 100, quantity: 0.1, from: 971, to: 971 },
    ]);
    expect(added.fuelFolded).toEqual([{ id: careIdOf(129) }]);
    // いちばん古いものを足すと、すぐに合計に入る
    const old = { id: careIdOf(90), on: date('2020-01-01'), price: 5, quantity: 0.2 };
    const older = done(addFill(added, old, 6));
    expect(older.fuel).toEqual(added.fuel);
    expect(fuelYearsOf(older).map(({ year, count }) => [year, count])).toEqual([
      [2026, 1],
      [2020, 1],
    ]);
    expect(parseProduct(JSON.stringify(older)).status).toBe('editable');
  });
});

describe('エージェントが変えた印', () => {
  it('足したものと直したものに付き、人が直すか消すと外れる', () => {
    const before = carWith(fill(1, '2026-12-01'));
    const input = { id: careIdOf(2), on: date('2026-12-02'), price: 100 };
    const written = editedByAgent(before, done(addFill(before, input, 5)), 'お手伝い', 5);
    expect(uncheckedItems(written)).toEqual([`fuel:${careIdOf(2)}`]);
    expect(uncheckedItems(done(replaceFill(written, { ...input, price: 1 }, 6)))).toEqual([]);
    expect(uncheckedItems(removeFill(written, input.id, 6))).toEqual([]);
    const gone = editedByAgent(before, removeFill(before, careIdOf(1), 5), 'お手伝い', 5);
    expect(uncheckedItems(gone)).toEqual([`fuel:${careIdOf(1)}`]);
  });

  it('まとめたものは、消したことにせず、付いていた印も外す', () => {
    const fills = Array.from({ length: MAX_FILLS }, (_, index) =>
      fill(index, `2026-11-${String(index + 1).padStart(2, '0')}`),
    );
    const before = addedByAgent(carWith(...fills), 'お手伝い', 2);
    const added = done(addFill(before, { id: careIdOf(90), on: date('2026-12-02') }, 5));
    expect(uncheckedItems(added)).not.toContain(`fuel:${careIdOf(0)}`);
    const written = editedByAgent(before, added, 'お手伝い', 5);
    expect(uncheckedItems(written)).not.toContain(`fuel:${careIdOf(0)}`);
    expect(uncheckedItems(written)).toContain(`fuel:${careIdOf(90)}`);
  });
});

describe('燃費', () => {
  const full = (number: number, on: string, odometer: number | undefined, quantity = 40) =>
    fill(number, on, {
      ...{ price: quantity * 170, quantity },
      ...(odometer !== undefined && { odometer }),
    });

  it('満タンから次の満タンまで、途中の満タンでない分も足して求める', () => {
    const filled = carWith(
      full(3, '2026-11-01', 1600, 30),
      full(1, '2026-10-01', 1000),
      fill(2, '2026-10-15', { price: 1700, quantity: 10, partial: true }),
    );
    const intervals = fuelIntervals(filled, today);
    expect(intervals).toEqual([
      {
        ...{ id: careIdOf(3), from: '2026-10-01', to: '2026-11-01', distance: 600, quantity: 40 },
        ...{ perLiter: 15, price: 6800 },
      },
    ]);
    expect(fuelEconomy(intervals)).toEqual({ perLiter: 15, pricePerKm: 6800 / 600 });
  });

  it('満タンが 1 回なら出さない', () => {
    expect(fuelIntervals(carWith(full(1, '2026-10-01', 1000)), today)).toEqual([]);
    expect(fuelEconomy([])).toBeUndefined();
  });

  it('走行距離の欠けた満タンの両側の区間を出さず、その先は出す', () => {
    const filled = carWith(
      ...[full(1, '2026-09-01', 1000), full(2, '2026-10-01', undefined)],
      ...[full(3, '2026-11-01', 2000), full(4, '2026-12-01', 2600)],
    );
    expect(fuelIntervals(filled, today).map(({ id }) => id)).toEqual([careIdOf(4)]);
  });

  it('量の欠けた給油が間にある区間と、つじつまの合わない距離の区間は出さない', () => {
    const lacking = carWith(
      full(1, '2026-10-01', 1000),
      fill(2, '2026-10-15', { partial: true, price: 1000 }),
      full(3, '2026-11-01', 1600),
    );
    expect(fuelIntervals(lacking, today)).toEqual([]);
    const typo = carWith(
      ...[full(1, '2026-08-01', 1000), full(2, '2026-09-01', 1600)],
      ...[full(3, '2026-10-01', 220), full(4, '2026-11-01', 2800), full(5, '2026-12-01', 3400)],
    );
    expect(fuelIntervals(typo, today).map(({ id }) => id)).toEqual([careIdOf(2), careIdOf(5)]);
    const still = carWith(full(1, '2026-10-01', 1000), full(2, '2026-11-01', 1000));
    expect(fuelIntervals(still, today)).toEqual([]);
  });

  it('金額の欠けた区間は、1 km あたりの額にだけ入れない', () => {
    const filled = carWith(
      full(1, '2026-10-01', 1000),
      fill(2, '2026-11-01', { quantity: 20, odometer: 1500 }),
      full(3, '2026-12-01', 2000),
    );
    expect(fuelEconomy(fuelIntervals(filled, today))).toEqual({
      ...{ perLiter: 1000 / 60, pricePerKm: 6800 / 500 },
    });
  });

  it('同じ日の 2 回は、走行距離の順に並べ、先の日付は入れない', () => {
    const filled = carWith(
      ...[full(3, '2026-10-01', 1400), full(1, '2026-10-01', 1000), full(2, '2026-10-01', 1200)],
      full(4, '2027-01-01', 1800),
    );
    expect(fillsOf(filled).map(({ id }) => id)).toEqual([1, 2, 3, 4].map(careIdOf));
    expect(fuelIntervals(filled, today).map(({ distance }) => distance)).toEqual([200, 200]);
  });
});

describe('値段', () => {
  it('1 L の値段は、金額と量がそろっていて、範囲に収まるときだけ出す', () => {
    expect(literPrice(fill(1, '2026-10-01', { price: 6800, quantity: 40 }))).toBe(170);
    for (const rest of [{ price: 1 }, { quantity: 1 }, { price: 1, quantity: -1 }]) {
      expect(literPrice(fill(1, '2026-10-01', rest))).toBeUndefined();
    }
  });

  it('直近の値段が、その前より 15% 上がっていれば返す', () => {
    const at = (number: number, price: number): Fill =>
      fill(number, `2026-1${String(number)}-01`, { price: price * 40, quantity: 40 });
    const lacking = fill(9, '2026-12-20', { price: 90_000 });
    expect(fuelPriceRise(carWith(at(0, 160), at(1, 160), at(2, 184), lacking), today)).toEqual({
      ...{ latest: 184, usual: 160, rate: 0.15 },
    });
    expect(fuelPriceRise(carWith(at(0, 160), at(1, 160), at(2, 183)), today)).toBeUndefined();
    expect(fuelPriceRise(carWith(at(1, 100), at(2, 200)), today)).toBeUndefined();
  });

  it('直近 6 か月の月平均に、手放した車は入れ、消した車と先の日付は入れない', () => {
    const paid = carWith(
      ...[fill(1, '2026-01-01', { price: 60_000 }), fill(2, '2026-10-01', { price: 6000 })],
      ...[fill(3, '2026-12-01', { price: 6000 }), fill(4, '2027-02-01', { price: 90_000 })],
      fill(5, '2026-12-02', { price: -1 }),
    );
    const disposed = { ...paid, disposedOn: today };
    expect(fuelSpending([paid, disposed, { ...paid, deletedAt: 1 }], today)).toEqual({
      ...{ monthly: 4000, months: 6 },
    });
    expect(fuelSpending([car, product], today)).toBeUndefined();
  });
});

describe('走行距離', () => {
  it('給油の距離で、メンテの距離の目安が出る', () => {
    const task = { id: careIdOf(50), name: 'オイル交換', distance: 5000 };
    const record = {
      ...{ id: careIdOf(51), taskId: task.id, on: date('2026-09-01'), odometer: 1000 },
    };
    const cared: Product = { ...car, care: [task], careLog: [record] };
    expect(shownCare(cared, today)[0]?.outlook.status).toBe('unknown-pace');
    // 100 日で 4,000 km。残りの 1,000 km は 25 日
    const filled = { ...cared, fuel: [fill(1, '2026-12-10', { odometer: 5000 })] };
    expect(shownCare(filled, today)[0]?.outlook).toMatchObject({
      ...{ by: 'distance', dueOn: '2027-01-04' },
    });
  });

  it('前より小さい距離を確かめ、直している給油とは比べない', () => {
    const filled = carWith(fill(1, '2026-10-01', { odometer: 5000 }));
    const entry = { on: date('2026-11-01'), odometer: 500 };
    expect(odometerMismatch(filled, entry)).toEqual({ on: '2026-10-01', odometer: 5000 });
    expect(odometerMismatch(filled, { ...entry, id: careIdOf(1) })).toBeUndefined();
    expect(steadyReadings({ ...filled, kind: 'home' }, today)).toEqual([]);
  });
});
