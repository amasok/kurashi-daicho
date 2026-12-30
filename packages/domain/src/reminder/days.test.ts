import { describe, expect, it } from 'vitest';
import { dateInJapan, type Deadline, parseCalendarDate, type Product } from '../library/index.ts';
import { MAX_REMINDER_DAYS, namesDueToday, reminderDays } from './days.ts';

function date(text: string) {
  const parsed = parseCalendarDate(text);
  if (!parsed) throw new Error(`暦にない日: ${text}`);
  return parsed;
}

/** 日本の、その日の正午 */
const noon = (day: string) => Date.parse(`${day}T12:00:00+09:00`);
const NOW = noon('2026-12-27');

const sample: Product = {
  ...{ format: 1, name: 'ほしぞら炊飯器', maker: 'ほしぞら電機', model: 'HZ-100' },
  ...{ warranties: [], documents: [], editedAt: 1000 },
};
const product = (...deadlines: Partial<Deadline>[]): Product => ({
  ...sample,
  deadlines: deadlines.map((fields, index) => ({
    ...{
      id: `deadline-${String(index)}`,
      name: '点検',
      action: 'renew',
      dueOn: date('2027-01-31'),
    },
    ...fields,
  })),
});

it('保証に名前を付けても、知らせる日は変わらず、通知の文に名前を出さない', () => {
  const plain = { id: 'w1', type: 'maker', endsOn: date('2027-01-26') } as const;
  const named = { ...plain, name: '車検の機械', maker: '架空電機', model: 'KT-1' };
  const [before, after] = [plain, named].map((warranty) => ({ ...sample, warranties: [warranty] }));
  if (!before || !after) throw new Error('製品がない');
  expect(namesDueToday(after, NOW)).toEqual(['メーカー保証']);
  expect(reminderDays([after], NOW)).toEqual(reminderDays([before], NOW));
});

describe('知らせる日', () => {
  it('期限から、知らせる日数を引いた日。年をまたぎ、月の長さも合わせる', () => {
    const products = [product({ dueOn: date('2027-03-31'), notice: [90, 31, 30, 1, 0] })];
    expect(reminderDays(products, NOW)).toEqual([
      '2026-12-31',
      '2027-02-28',
      '2027-03-01',
      '2027-03-30',
      '2027-03-31',
    ]);
    const leap = [product({ dueOn: date('2028-03-01'), notice: [1] })];
    expect(reminderDays(leap, NOW)).toEqual(['2028-02-29']);
  });

  it('決めていない期限は、種類ごとの初めの日数で知らせる', () => {
    expect(reminderDays([product({ dueOn: date('2027-06-30') })], NOW)).toEqual([
      '2027-04-01',
      '2027-05-31',
      '2027-06-23',
    ]);
  });

  it('配当のために「いつまで持つか」は、7 日前を毎年くり返す。知らせないものは入れない', () => {
    const stock = (notice?: number[]): Product => ({
      ...{ ...sample, kind: 'asset', asset: { type: 'stock-jp' } },
      lots: [{ id: '000000000001', quantity: 100 }],
      dividends: [
        {
          ...{ id: '000000000002', amount: 45, month: 6, holdUntil: '03-29', checkedAt: 1 },
          ...(notice && { notice }),
        },
      ],
    });
    expect(reminderDays([stock()], NOW)).toEqual(['2027-03-22', '2028-03-22']);
    expect(reminderDays([stock([])], NOW)).toEqual([]);
    expect(reminderDays([{ ...stock(), lots: [] }], NOW)).toEqual([]);
    expect(reminderDays([{ ...stock(), disposedOn: date('2026-12-01') }], NOW)).toEqual([]);
    expect(namesDueToday(stock(), noon('2027-03-22'))).toHaveLength(1);
    expect(namesDueToday(stock(), noon('2027-03-23'))).toEqual([]);
  });

  it('何千日分もの知らせが入った壊れた記録でも、2 年の間の日を 1 つずつだけ返す', () => {
    const notice = Array.from({ length: 5000 }, (_, days) => days);
    const broken = { action: 'auto', months: 1, dueOn: date('2020-01-31'), notice };
    const days = reminderDays([product(broken, broken, { ...broken, months: 12 })], NOW);
    expect(days).toHaveLength(MAX_REMINDER_DAYS);
    expect([days[0], days.at(-1)]).toEqual(['2026-12-27', '2028-12-26']);
    expect(new Set(days).size).toBe(days.length);
  });

  it('保証の終わりも知らせる', () => {
    const guarded: Product = {
      ...sample,
      purchasedOn: date('2026-03-14'),
      warranties: [{ id: 'warranty', type: 'maker', months: 12, notice: [7] }],
    };
    expect(reminderDays([guarded], NOW)).toEqual(['2027-03-06']);
  });

  it('過ぎた日は入れず、今日は入れる', () => {
    const due = date('2027-01-16');
    expect(reminderDays([product({ dueOn: due, notice: [21, 20, 7] })], NOW)).toEqual([
      '2026-12-27',
      '2027-01-09',
    ]);
    expect(reminderDays([product({ dueOn: date('2026-12-01') })], NOW)).toEqual([]);
  });

  it('いくつの期限が重なっても、1 日は 1 つ。近い順に並べる', () => {
    const products = [
      product(
        { dueOn: date('2027-02-10'), notice: [1] },
        { dueOn: date('2027-02-16'), notice: [7] },
      ),
      product({ dueOn: date('2027-01-10'), notice: [1] }),
    ];
    expect(reminderDays(products, NOW)).toEqual(['2027-01-09', '2027-02-09']);
  });

  it('知らせないもの・手放したもの・消したものの分は入れない', () => {
    const live = product({});
    expect(reminderDays([live], NOW)).not.toEqual([]);
    expect(
      reminderDays([product({ notice: [] }), product({ action: 'auto', months: 1 })], NOW),
    ).toEqual([]);
    expect(reminderDays([{ ...live, disposedOn: date('2026-12-01') }], NOW)).toEqual([]);
    expect(reminderDays([{ ...live, deletedAt: 1000 }], NOW)).toEqual([]);
    expect(reminderDays([], NOW)).toEqual([]);
  });
});

describe('日本の日付の変わり目', () => {
  const products = [product({ dueOn: date('2027-01-01'), notice: [1, 0] })];

  it.each([
    ['2026-12-31T14:59:59.999Z', ['2026-12-31', '2027-01-01']],
    ['2026-12-31T15:00:00.000Z', ['2027-01-01']],
    ['2027-01-01T14:59:59.999Z', ['2027-01-01']],
    ['2027-01-01T15:00:00.000Z', []],
  ])('%s', (now, days) => {
    expect(reminderDays(products, Date.parse(now))).toEqual(days);
  });
});

describe('2 年の間', () => {
  const on = (dueOn: string) => product({ dueOn: date(dueOn), notice: [0] });

  it.each([
    ['2026-12-27', '2028-12-26', '2028-12-27'],
    ['2028-02-29', '2030-02-28', '2030-03-01'],
    ['2026-02-28', '2028-02-27', '2028-02-28'],
  ])('%s から %s まで', (today, last, after) => {
    expect(reminderDays([on(last), on(after)], noon(today))).toEqual([last]);
  });

  it('期限が 2 年より先でも、知らせる日が入れば足す', () => {
    const due = { dueOn: date('2029-06-30') };
    expect(reminderDays([product({ ...due, notice: [365, 30] })], NOW)).toEqual(['2028-06-30']);
  });

  it('毎日になっても、数は上限まで', () => {
    // 1 日から 31 日までの、毎月のもの
    const daily = Array.from({ length: 31 }, (_, index): Partial<Deadline> => {
      const dueOn = date(`2026-01-${String(index + 1).padStart(2, '0')}`);
      return { dueOn, action: 'auto', months: 1, notice: [0] };
    });
    const days = reminderDays([product(...daily)], noon('2027-03-01'));
    expect(days).toHaveLength(MAX_REMINDER_DAYS);
    expect([days[0], days.at(-1)]).toEqual(['2027-03-01', '2029-02-28']);
    expect(JSON.stringify(days).length).toBeLessThan(10_000);
  });
});

describe('自動で続く期限', () => {
  const auto = (fields: Partial<Deadline>) => [product({ action: 'auto', ...fields })];

  it('2 年の間の分を、いつも元の日から数えて、すべて入れる', () => {
    const days = reminderDays(
      auto({ dueOn: date('2026-01-31'), months: 1, notice: [0] }),
      noon('2027-02-01'),
    );
    expect(days).toHaveLength(24);
    expect(days.slice(0, 4)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
    expect(days).toContain('2028-02-29');
    expect(days.at(-1)).toBe('2029-01-31');
  });

  it('次の期限の分が過ぎていても、その次の分を入れる', () => {
    expect(
      reminderDays(auto({ dueOn: date('2020-01-10'), months: 12, notice: [30] }), NOW),
    ).toEqual(['2027-12-11', '2028-12-11']);
  });

  it('知らせる日数が、続く間隔より長くてもよい', () => {
    const days = reminderDays(auto({ dueOn: date('2027-01-10'), months: 6, notice: [365] }), NOW);
    expect(days).toEqual(['2027-01-10', '2027-07-11', '2028-01-11', '2028-07-10']);
  });
});

it('メンテは、6 か月以上の間隔のものだけを、目安の 7 日前に知らせる。知らせる日は選べる', () => {
  const [oil, wash, battery] = ['000000000001', '000000000002', '000000000003'] as const;
  const care = [
    { id: oil, name: 'オイル交換', every: 6, unit: 'month' },
    { id: wash, name: '洗車', every: 1, unit: 'month' },
    { id: battery, name: '電池', every: 1, unit: 'month', notice: [1] },
  ];
  const careLog = [oil, wash, battery].map((taskId) => ({
    ...{ id: taskId, taskId, on: date('2026-12-10') },
  }));
  const car = { ...sample, kind: 'car', care, careLog };
  expect(reminderDays([car], NOW)).toEqual(['2027-01-09', '2027-06-03']);
  expect(reminderDays([{ ...car, disposedOn: date('2026-12-11') }], NOW)).toEqual([]);
  expect(reminderDays([car], noon('2028-01-01'))).toEqual([]);
});

describe('今日が知らせる日のものの名前', () => {
  const isToday = (one: Product, now: number) => reminderDays([one], now)[0] === dateInJapan(now);
  const care: Product = {
    ...{ ...sample, kind: 'car', name: 'あおぞら号' },
    care: [{ id: 'oil', name: 'オイル交換', every: 6, unit: 'month' }],
    careLog: [{ id: 'r', taskId: 'oil', on: date('2026-07-31') }],
  };

  it('知らせる日の計算と、いつも同じ答えになる', () => {
    const samples = [
      product({ dueOn: date('2027-01-31'), notice: [30, 7, 0] }),
      product({ dueOn: date('2027-01-31'), notice: [30, 0], action: 'auto', months: 1 }),
      product({ dueOn: date('2026-12-31') }, { name: '車検', dueOn: date('2027-02-28') }),
      care,
    ];
    let named = 0;
    for (const one of samples) {
      for (let day = 0; day < 120; day += 1) {
        const now = NOW + day * 24 * 60 * 60_000;
        const names = namesDueToday(one, now);
        expect(names.length > 0, `${one.name} ${dateInJapan(now)}`).toBe(isToday(one, now));
        named += names.length;
      }
    }
    expect(named).toBeGreaterThan(5);
  });

  it('その日のものだけを返す。手放したものは返さない', () => {
    const two = product(
      { name: '車検', dueOn: date('2027-01-03'), notice: [7] },
      { name: '保険', dueOn: date('2027-01-04'), notice: [7] },
    );
    expect(namesDueToday(two, NOW)).toEqual(['車検']);
    expect(namesDueToday({ ...two, disposedOn: date('2026-12-01') }, NOW)).toEqual([]);
  });
});
