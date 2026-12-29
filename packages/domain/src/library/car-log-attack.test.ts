// 車の記録のまとめに、変な値・境目の日・多すぎる件数を入れる。車と店は架空のもの
import { describe, expect, it } from 'vitest';
import { carLog } from './car-log.ts';
import { type CareRecord, type Fill, type Product } from './product.ts';
import { careIdOf, date } from './test-support.ts';

const car = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
let count = 0;
const fill = (on: string, rest: Partial<Fill> = {}): Fill => ({
  ...{ id: careIdOf((count += 1)), on: date(on) },
  ...rest,
});
const care = (on: string, rest: Partial<CareRecord> = {}): CareRecord => ({
  ...{ id: careIdOf((count += 1)), taskId: careIdOf(1), on: date(on) },
  ...rest,
});

/** 中のどの数も、有限で 0 以上 */
function expectSound(value: unknown, path = 'log'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), path).toBe(true);
    expect(value, path).toBeGreaterThanOrEqual(0);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [name, inner] of Object.entries(value)) expectSound(inner, `${path}.${name}`);
}

/** 種を決めた乱数。落ちたら、同じ値で試し直せる */
function random(seed: number) {
  let state = seed;
  return <T>(list: readonly T[]): T => {
    state = (state * 48_271) % 2_147_483_647;
    return list[state % list.length] as T;
  };
}

const DATES = [
  ...['1900-01-01', '2000-02-29', '2024-02-29', '2025-01-31', '2025-12-31', '2026-01-01'],
  ...['2026-01-31', '2026-02-01', '2026-02-28', '2026-03-01', '2026-12-31', '2027-01-01'],
  '2999-12-31',
];
const NUMBERS = [undefined, 0, 1, -1, 0.5, 0.001, 0.0001, 30, 1000, 9_999_999, 999_999_999, 1e300];
const SHOPS = [undefined, '', ' ', '★', '☆', 'みどり石油', 'ﾐﾄﾞﾘ石油', 'あ'.repeat(5000)];

describe('でたらめな記録', () => {
  it('どの日でも、どの値でも、NaN・Infinity・負の数を出さない', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const pick = random(seed);
      const value = (name: 'price' | 'quantity' | 'odometer') => {
        const picked = pick(NUMBERS);
        return picked === undefined ? {} : { [name]: picked };
      };
      const shop = () => {
        const name = pick(SHOPS);
        return name === undefined ? {} : { shop: name };
      };
      const length = () => pick([0, 1, 2, 3, 8, 40]);
      const product = car({
        fuel: Array.from({ length: length() }, () =>
          fill(pick(DATES), {
            ...value('price'),
            ...value('quantity'),
            ...value('odometer'),
            ...shop(),
          }),
        ),
        careLog: Array.from({ length: length() }, () =>
          care(pick(DATES), { ...value('price'), ...value('odometer') }),
        ),
        ...pick([{}, {}, { disposedOn: date(pick(DATES)) }]),
      });
      for (const period of ['year', 'all'] as const) {
        const log = carLog(product, date(pick(DATES)), period);
        // 年表の行は、入っている記録そのまま。まとめた数だけを見る
        const months = log.months.map(({ price, perLiter }) => ({ price, perLiter }));
        expectSound({ ...log, months }, `seed ${String(seed)}`);
      }
    }
  });
});

describe('境目', () => {
  it.each([
    ['2026-01-01', '2025-02-01', '2025-01-31'],
    ['2026-01-31', '2025-02-01', '2025-01-31'],
    ['2026-12-31', '2026-01-01', '2025-12-31'],
    ['2025-02-28', '2024-03-01', '2024-02-29'],
  ])('今日が %s なら、%s からで、%s は入れない', (today, first, before) => {
    const product = car({ careLog: [care(before, { price: 1 }), care(first, { price: 10 })] });
    const log = carLog(product, date(today), 'year');
    expect(log.spent).toEqual({ fuel: 0, care: 10 });
    expect(log.bars.list[0]?.from).toBe(first);
    expect(log.bars.list).toHaveLength(12);
  });

  it('いちばん古い日付からでも、年ごとの棒が、欠けも重なりもなく並ぶ', () => {
    const product = car({ careLog: [care('1900-01-01', { price: 3 })] });
    const { bars, monthly } = carLog(product, date('2026-12-29'), 'all');
    expect(bars.unit).toBe('year');
    expect(bars.list).toHaveLength(127);
    expect(new Set(bars.list.map(({ from }) => from)).size).toBe(127);
    expect(monthly).toBe(0);
  });

  it('上限を超えて数百件あっても、合計は全部の分', () => {
    const fuel = Array.from({ length: 400 }, (_, index) =>
      fill('2026-06-01', { price: 100, quantity: 1, odometer: 1000 + index }),
    );
    const careLog = Array.from({ length: 400 }, () => care('2026-06-01', { price: 1 }));
    const log = carLog(car({ fuel, careLog }), date('2026-12-29'), 'all');
    expect(log.spent).toEqual({ fuel: 40_000, care: 400 });
    expect(log.months[0]?.rows).toHaveLength(401);
    expect(log.isCareFull).toBe(true);
    // 同じ日だけでは、1 km あたりは出さない
    expect(log.perKm).toBeUndefined();
    expect(log.distance).toBe(399);
  });

  it('手放した車の 1 か月あたりは、手放した後の日で薄めない', () => {
    const product = car({
      disposedOn: date('2025-03-31'),
      fuel: [fill('2025-01-01', { price: 9000 })],
    });
    expect(carLog(product, date('2026-12-29'), 'all').monthly).toBe(3044);
    expect(carLog(product, date('2026-12-29'), 'year').monthly).toBeUndefined();
  });

  it('年ごとの合計だけの車は、どの数字も出さず、回数だけを伝える', () => {
    const product = car({ fuelYears: [{ year: 2025, count: 40, price: 9, quantity: 9 }] });
    for (const period of ['year', 'all'] as const) {
      const log = carLog(product, date('2026-12-29'), period);
      expect(log.spent).toBeUndefined();
      expect(log.monthly).toBeUndefined();
      expect(log.months).toEqual([]);
      expect(log.bars.list).toEqual([]);
    }
    expect(carLog(product, date('2026-12-29'), 'all').folded).toBe(40);
  });

  it('「この 1 年」では、期間より前の年の合計を、欠けた回数に数えない', () => {
    const years = [2024, 2025, 2026].map((year) => ({ year, count: 2, price: 1, quantity: 1 }));
    const product = car({ fuelYears: years });
    expect(carLog(product, date('2026-12-29'), 'year').folded).toBe(2);
    expect(carLog(product, date('2026-11-30'), 'year').folded).toBe(4);
  });

  it('記号だけの店は、記号ごとに分ける', () => {
    const at = (shop: string, price: number) => fill('2026-12-01', { shop, price, quantity: 10 });
    const { shops } = carLog(
      car({ fuel: [at('★', 1500), at('☆', 1700), at('★', 1600)] }),
      date('2026-12-29'),
      'all',
    );
    expect(shops.map(({ name, count: fills }) => [name, fills])).toEqual([
      ['★', 2],
      ['☆', 1],
    ]);
  });
});
