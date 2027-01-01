// 「今月のまとめ」(docs/design.md)。ほかの画面と同じ数になることと、月の境目。中身もレートも架空のもの
import {
  addMonths,
  type CalendarDate,
  paidEstimate,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { dividendYear, listPaid } from '../src/contexts/library/application/dividend-year.ts';
import { dividendRows } from '../src/contexts/library/application/dividends.ts';
import {
  listDeadlines,
  listMoney,
  listProducts,
} from '../src/contexts/library/application/lists.ts';
import {
  monthChanges,
  monthDividends,
  monthOf,
  monthPayments,
  monthTasks,
  yenOf,
} from '../src/contexts/library/application/month.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2027-01-15');

const entry = (name: string, part: Partial<Product> = {}): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'contract', name, warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});
type Price = readonly [on: string, amount: number, every: number, currency?: 'usd'];
/** 支払いが 1 つの契約 */
const contract = (
  name: string,
  prices: readonly Price[],
  { stoppedOn, ...part }: Partial<Product> & { stoppedOn?: string } = {},
): ProductEntry =>
  entry(name, {
    format: prices.some((price) => price[3]) ? 4 : 1,
    payments: [{ id: 'p', name: '月額', ...(stoppedOn && { stoppedOn: day(stoppedOn) }) }],
    history: prices.map(([on, amount, every, currency], index) => ({
      ...{ id: `h${String(index)}`, on: day(on), paymentId: 'p', amount, every },
      ...(currency && { currency }),
    })),
    ...part,
  });

const paymentsIn = (
  month: string,
  entries: readonly ProductEntry[],
  { today = TODAY, sen }: { today?: CalendarDate; sen?: number } = {},
) => monthPayments(entries, monthOf(month, today), today, sen);
const daysOf = ({ all }: ReturnType<typeof paymentsIn>) =>
  all.rows.map(({ on, amount }) => [on, amount]);

describe('見る月', () => {
  it('前と先に 12 か月まで移れ、外と、月のない道は今月にする', () => {
    expect(monthOf(undefined, TODAY)).toEqual({
      ...{ first: '2027-01-01', last: '2027-01-31', when: 'now' },
      ...{ before: '2026-12', after: '2027-02' },
    });
    expect(monthOf('2026-01', TODAY)).toMatchObject({ when: 'past', before: undefined });
    expect(monthOf('2028-01', TODAY)).toMatchObject({ when: 'future', after: undefined });
    expect(monthOf('2026-12', TODAY).after).toBe('now');
    expect(monthOf('2027-02', TODAY).before).toBe('now');
    for (const outside of ['2025-12', '2028-02']) {
      expect(monthOf(outside, TODAY).first).toBe('2027-01-01');
    }
  });

  it('うるう年の 2 月は 29 日まで', () => {
    expect(monthOf('2028-02', day('2027-03-01')).last).toBe('2028-02-29');
    expect(monthOf('2027-02', TODAY).last).toBe('2027-02-28');
  });
});

describe('支払い', () => {
  it('31 日に払うものは、短い月では月末に出す', () => {
    const entries = [contract('動画', [['2026-12-31', 1000, 1]])];
    const days = ['2027-01', '2027-02', '2027-03'].map((month) =>
      daysOf(paymentsIn(month, entries)),
    );
    expect(days).toEqual([[['2027-01-31', 1000]], [['2027-02-28', 1000]], [['2027-03-31', 1000]]]);
    const leap = paymentsIn('2028-02', entries, { today: day('2027-03-01') });
    expect(daysOf(leap)).toEqual([['2028-02-29', 1000]]);
  });

  it('年払いは払う月にだけ入れ、日付の順に並べて、今日からの分を「あと」にする', () => {
    const entries = [
      contract('保険', [['2025-01-20', 24_000, 12]]),
      contract('動画', [['2026-01-14', 1000, 1]]),
      contract('音楽', [['2026-01-15', 500, 1]]),
    ];
    const now = paymentsIn('2027-01', entries);
    expect(now.all.rows.map((row) => row.entry.id)).toEqual(['動画', '音楽', '保険']);
    expect([now.all.total, now.past.total, now.coming.total]).toEqual([25_500, 1000, 24_500]);
    expect(paymentsIn('2027-02', entries).all.total).toBe(1500);
  });

  it('月の途中で額が変われば、その日からの額にする', () => {
    const entries = [
      contract('動画', [
        ['2026-01-20', 1000, 1],
        ['2027-01-20', 1200, 1],
      ]),
    ];
    expect(daysOf(paymentsIn('2026-12', entries))).toEqual([['2026-12-20', 1000]]);
    expect(daysOf(paymentsIn('2027-01', entries))).toEqual([['2027-01-20', 1200]]);
  });

  it('やめた契約は、やめた日の前の分だけを入れ、消したものとリマインダーは入れない', () => {
    const prices: Price[] = [['2026-01-10', 1000, 1]];
    const entries = [
      contract('解約した', prices, { disposedOn: day('2026-12-11') }),
      contract('その日に解約', prices, { disposedOn: day('2026-12-10') }),
      contract('止めた', prices, { stoppedOn: '2026-12-11' }),
      contract('消した', prices, { deletedAt: 1 }),
      contract('やること', prices, { kind: 'todo' }),
    ];
    const ids = (month: string) => paymentsIn(month, entries).all.rows.map((row) => row.entry.id);
    expect(ids('2026-12').sort()).toEqual(['止めた', '解約した']);
    expect(ids('2027-01')).toEqual([]);
  });

  it('ドルは円にして足し、レートが分からなければ、円の分だけを合計にしない', () => {
    const entries = [
      contract('文書', [['2026-01-20', 12.5, 1, 'usd']]),
      contract('動画', [['2026-01-10', 1000, 1]]),
    ];
    const known = paymentsIn('2027-01', entries, { sen: 16_279 });
    expect(known.all.total).toBe(3035);
    const unread = paymentsIn('2027-01', entries);
    expect([unread.all.total, unread.past.total, unread.coming.total]).toEqual([
      ...[undefined, 1000, undefined],
    ]);
  });

  it('額か日の分からないものは、合計に入れずに返す。これから始まるものは入れない', () => {
    const entries = [
      contract('額なし', []),
      contract('知らない形', [['2026-01-10', 1000, 1]], { format: 99 as 1 }),
      contract('やめた額なし', [], { stoppedOn: '2026-12-31' }),
      contract('来月から', [['2027-02-10', 1000, 1]]),
    ];
    const { all, unknown } = paymentsIn('2027-01', entries);
    expect(all).toEqual({ rows: [], total: 0 });
    expect(unknown.map((each) => each.entry.id)).toEqual(['額なし', '知らない形']);
  });

  it('いまの支払いの画面と同じ数になる', () => {
    const entries = [
      contract('保険', [['2026-04-30', 24_000, 12]]),
      contract('動画', [['2026-01-31', 990, 1]]),
      contract('新聞', [['2026-02-28', 3300, 3]]),
    ];
    const months = (from: string) =>
      Array.from({ length: 12 }, (_, index) => addMonths(day(from), index).slice(0, 7));
    const sumOf = (from: string) =>
      months(from).reduce((sum, month) => sum + (paymentsIn(month, entries).all.total ?? 0), 0);
    // これから 1 年の合計は「1 年あたり」、過ぎた 1 年の合計は「これまで」と合う
    expect(sumOf('2027-02-01')).toBe(listMoney(listProducts(entries, TODAY), TODAY).yearly);
    const until = day('2026-12-31');
    const paid = entries.flatMap(({ product }) =>
      (product.payments ?? []).map((payment) => paidEstimate(product, payment, until)),
    );
    expect(sumOf('2026-01-01')).toBe(paid.reduce((sum, yen) => sum + yen, 0));
  });
});

describe('値段が変わった契約', () => {
  const changesIn = (entries: readonly ProductEntry[], sen?: number) =>
    monthChanges(entries, monthOf(undefined, TODAY), sen).map(({ entry: { id }, yearly }) => [
      id,
      yearly,
    ]);

  it('上がったものも下がったものも、間隔が変わったものも、1 年あたりの差を出す', () => {
    const entries = [
      contract('値上げ', [
        ['2026-01-01', 1000, 1],
        ['2027-01-01', 1100, 1],
      ]),
      contract('値下げ', [
        ['2026-01-01', 1000, 1],
        ['2027-01-31', 900, 1],
      ]),
      contract('年払いに', [
        ['2026-01-02', 1000, 1],
        ['2027-01-02', 10_000, 12],
      ]),
      contract('前の月', [
        ['2026-01-01', 1000, 1],
        ['2026-12-31', 1100, 1],
      ]),
      contract('始めた', [['2027-01-05', 1000, 1]]),
      contract(
        'やめた後',
        [
          ['2026-01-01', 1000, 1],
          ['2027-01-10', 1100, 1],
        ],
        { disposedOn: day('2027-01-10') },
      ),
    ];
    expect(changesIn(entries)).toEqual([
      ['値上げ', { amount: 1200 }],
      ['年払いに', { amount: -2000 }],
      ['値下げ', { amount: -1200 }],
    ]);
  });

  it('ドルどうしはドルの差。通貨が替わったら円の差で、レートがなければ出さない', () => {
    const entries = [
      contract('文書', [
        ['2026-01-01', 12.5, 1, 'usd'],
        ['2027-01-01', 12.6, 1, 'usd'],
      ]),
      contract('設計', [
        ['2026-01-02', 1000, 1],
        ['2027-01-02', 10, 1, 'usd'],
      ]),
    ];
    const dollars = ['文書', { amount: 1.2, currency: 'usd' }];
    expect(changesIn(entries, 15_000)).toEqual([dollars, ['設計', { amount: 6000 }]]);
    expect(changesIn(entries)).toEqual([dollars, ['設計', undefined]]);
  });
});

describe('配当・分配金', () => {
  const RATES: readonly UsdRate[] = [
    { on: day('2026-06-30'), sen: 15_000 },
    { on: day('2027-01-14'), sen: 16_000 },
  ];
  const stock = (name: string, part: Partial<Product>, isDollar = false) =>
    entry(name, {
      ...{ kind: 'asset', format: isDollar ? 2 : 1 },
      asset: isDollar ? { type: 'stock-foreign', currency: 'usd' } : { type: 'stock-jp' },
      lots: [
        { id: 'a', quantity: 100, holder: 'はると', wrapper: 'nisa-growth' },
        { id: 'b', quantity: 50, holder: 'みお' },
      ],
      ...part,
    });
  const plan = (month: number, amount: number) => ({
    ...{ id: `d${String(month)}`, amount, month, checkedAt: 1 },
  });
  const entries = [
    stock('あおば電機', {
      dividends: [plan(1, 20), plan(6, 30), plan(12, 20)],
      dividendLog: [
        { id: 'r1', on: day('2026-06-20'), amount: 30, received: 4000 },
        { id: 'r2', on: day('2027-01-10'), amount: 20 },
      ],
    }),
    stock('みどり食品', { dividends: [plan(1, 10), plan(7, 10)] }),
    stock('ほしぞら', { dividends: [plan(3, 0.5), plan(6, 0.5)] }, true),
    stock('売り切った', {
      lots: [],
      dividendLog: [{ id: 'r3', on: day('2026-08-01'), amount: 1, received: 700 }],
    }),
  ];

  it.each([
    ['みんな', []],
    ['1 人', ['はると']],
  ])('どの月も、「月ごと」の同じ月の数と合い、行を足すとその額になる (%s)', (_, chosen) => {
    const keeps = keeperOf({ filter: {}, query: '' });
    const rows = dividendRows(listAssets(entries, chosen, TODAY, false, RATES, keeps));
    const paid = listPaid(entries, chosen, TODAY, RATES, keeps);
    let all = 0;
    for (let shift = -12; shift <= 12; shift += 1) {
      const month = monthOf(addMonths(day('2027-01-01'), shift).slice(0, 7), TODAY);
      const found = monthDividends(rows, paid, month, TODAY);
      const year = dividendYear(rows, paid, Number(month.first.slice(0, 4)), TODAY, true);
      const sums = year.months[Number(month.first.slice(5, 7)) - 1];
      expect([found.paid, found.planned, found.isAbout]).toEqual([
        ...[sums?.paid, sums?.planned, sums?.isAbout],
      ]);
      expect(found.paidRows.reduce((sum, each) => sum + yenOf(each), 0)).toBe(found.paid);
      expect(found.plannedRows.reduce((sum, { yen }) => sum + yen, 0)).toBe(found.planned);
      all += found.paid + found.planned;
    }
    expect(all).toBeGreaterThan(0);
  });

  it('レートがなくて見込みに入らないドル建ての予定があれば、その月だけ伝える', () => {
    const keeps = keeperOf({ filter: {}, query: '' });
    const lacks = (month: string, rates: readonly UsdRate[]) => {
      const rows = dividendRows(listAssets(entries, [], TODAY, false, rates, keeps));
      const paid = listPaid(entries, [], TODAY, rates, keeps);
      return monthDividends(rows, paid, monthOf(month, TODAY), TODAY).lacksDollars;
    };
    expect(['2026-03', '2027-02', '2027-03'].map((month) => lacks(month, []))).toEqual([
      ...[false, false, true],
    ]);
    expect(lacks('2027-03', RATES)).toBe(false);
  });
});

describe('期限とやること', () => {
  const ME = 'me';
  const tasksIn = (
    month: string | undefined,
    entries: readonly ProductEntry[],
    { now = Date.parse('2027-01-15T09:00:00+09:00'), done = {} } = {},
  ) =>
    monthTasks(entries, monthOf(month, TODAY), TODAY, { accountId: ME, done, now }).map(
      ({ entry: { id }, on, what, more }) => [id, on, what, ...(more ? [more] : [])],
    );
  const due = (action: string, dueOn: string, part: object = {}) => ({
    ...{ id: 'd', name: '更新', action, dueOn: day(dueOn), checkedAt: 1 },
    ...part,
  });

  it('今月は、期限の画面に出ているもののうち、今月のものと同じ', () => {
    const entries = [
      entry('過ぎた手続き', { deadlines: [due('renew', '2027-01-05')] }),
      entry('終わった', { deadlines: [due('end', '2027-01-05')] }),
      entry('これから', { deadlines: [due('end', '2027-01-31')] }),
      entry('来月', { deadlines: [due('renew', '2027-02-01')] }),
      entry('知らせない自動', { deadlines: [due('auto', '2026-01-20', { months: 1 })] }),
      entry('知らせる自動', { deadlines: [due('auto', '2026-01-20', { months: 1, notice: [7] })] }),
    ];
    const { urgent, overdue, within30Days } = listDeadlines(entries, TODAY);
    const shown = [...(urgent ? [urgent] : []), ...overdue, ...within30Days]
      .filter(({ deadline }) => deadline.dueOn.startsWith('2027-01'))
      .map((row) => [row.entry.id, row.deadline.dueOn, 'due']);
    expect(tasksIn(undefined, entries)).toEqual(shown);
    expect(shown.map(([id]) => id)).toEqual(['過ぎた手続き', '知らせる自動', 'これから']);
  });

  it('先の月は、自動で続くものの、その月の回を出す', () => {
    const entries = [
      entry('自動', { deadlines: [due('auto', '2026-01-31', { months: 1, notice: [7] })] }),
    ];
    expect(tasksIn('2027-02', entries)).toEqual([['自動', '2027-02-28', 'due']]);
    expect(tasksIn('2027-03', entries)).toEqual([['自動', '2027-03-31', 'due']]);
  });

  it('過ぎた月は、更新とやった記録と、記録にある日だけ。計算した回は出さない', () => {
    const entries = [
      entry('更新した', {
        deadlines: [due('renew', '2027-12-10')],
        history: [
          { id: 'h', on: day('2026-12-01'), deadlineId: 'd', previousDueOn: day('2026-12-10') },
        ],
      }),
      entry('更新してから手放した', {
        deadlines: [due('renew', '2027-12-10')],
        history: [
          { id: 'h', on: day('2026-11-05'), deadlineId: 'd', previousDueOn: day('2026-12-10') },
        ],
        disposedOn: day('2026-11-20'),
      }),
      entry('まだ', { deadlines: [due('renew', '2026-12-20')] }),
      entry('自動', { deadlines: [due('auto', '2026-01-25', { months: 1, notice: [7] })] }),
      entry('先に手放した', {
        deadlines: [due('end', '2026-12-20')],
        disposedOn: day('2026-12-19'),
      }),
      entry('車', {
        kind: 'car',
        care: [{ id: 'c', name: 'オイル交換', every: 1, unit: 'month' }],
        careLog: [{ id: 'l', taskId: 'c', on: day('2026-12-28') }],
      }),
    ];
    expect(tasksIn('2026-12', entries)).toEqual([
      ['更新した', '2026-12-10', 'renewed'],
      ['まだ', '2026-12-20', 'due'],
      ['車', '2026-12-28', 'cared'],
    ]);
    expect(tasksIn(undefined, entries)).toEqual([
      ['自動', '2027-01-25', 'due'],
      ['車', '2027-01-28', 'care'],
    ]);
  });

  const todo = (name: string, schedule: object): ProductEntry =>
    entry(name, {
      kind: 'todo',
      schedule: {
        ...{ repeat: 'daily', time: '23:45', from: 0, again: 0, to: 'all' },
        ...schedule,
      },
    });

  it('リマインダーは日本の日付で月に分け、何回あっても 1 行にする', () => {
    const entries = [
      todo('毎日', {}),
      todo('月末', { repeat: 'monthly', day: 31, time: '00:00' }),
      todo('ほかの人', { to: ['you'] }),
    ];
    // 15 日から 31 日まで。14 日の分は、次の回が来るまで残る
    expect(tasksIn(undefined, entries)).toEqual([
      ['毎日', '2027-01-14', 'reminder', 17],
      ['月末', '2027-01-31', 'reminder'],
    ]);
    expect(tasksIn('2027-02', entries)).toEqual([
      ['毎日', '2027-02-01', 'reminder', 27],
      ['月末', '2027-02-28', 'reminder'],
    ]);
  });

  it('済んだ回は出さず、過ぎた月は 1 回だけのものだけを出す', () => {
    const entries = [todo('毎日', {}), todo('1 回', { repeat: 'once', date: '2026-12-31' })];
    const done = { 'mine 毎日': Date.parse('2027-01-31T23:45:00+09:00') };
    expect(tasksIn(undefined, entries, { done })).toEqual([]);
    expect(tasksIn('2026-12', entries)).toEqual([['1 回', '2026-12-31', 'reminder']]);
  });
});
