// 入る月が来たのに記録がない配当の見つけ方 (docs/assets.md の「更新が要るもの」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { missingDividends } from './missing-dividend.ts';
import type { Dividend, Lot, Product, StockSplit } from './product.ts';

const day = (text: string) => text as CalendarDate;
const LOT: Lot = { id: '000000000001', quantity: 100, boughtOn: day('2024-02-03') };
const LONG_AGO = Date.UTC(2025, 0, 10);
let count = 100;
const round = (month: number, holdUntil?: string, amount = 45): Dividend => ({
  ...{ id: String((count += 1)).padStart(12, '0'), amount, month, checkedAt: LONG_AGO },
  ...(holdUntil !== undefined && { holdUntil }),
});
const paid = (...days: string[]) => ({
  dividendLog: days.map((on) => ({
    ...{ id: String((count += 1)).padStart(12, '0'), on: day(on), amount: 45 },
  })),
});
const HALVES = [round(6, '03-29'), round(12, '09-28')];
const MONTHLY = Array.from({ length: 12 }, (_, index) => round(index + 1, undefined, 5));
const product = (fields: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp' }, lots: [LOT], dividends: HALVES },
  ...fields,
});
const monthsOf = (fields: Partial<Product>, today: string) =>
  missingDividends(product(fields), day(today)).map(({ month }) => month);

describe('いつ頼むか', () => {
  it('入る月のはじめから、次の次の月の終わりまで', () => {
    const at = (today: string) => monthsOf({}, today);
    expect([at('2026-05-31'), at('2026-06-01'), at('2026-08-31'), at('2026-09-01')]).toEqual([
      ...[[], ['2026-06'], ['2026-06'], []],
    ]);
    expect([at('2026-12-31'), at('2027-02-28'), at('2027-03-01')]).toEqual([
      ...[['2026-12'], ['2026-12'], []],
    ]);
  });

  it('予定の額と、いつまで持つかを返す。同じ月の 2 回分は、まとめる', () => {
    expect(missingDividends(product(), day('2026-06-10'))).toEqual([
      { month: '2026-06', amount: 45, holdUntil: '03-29' },
    ]);
    const dividends = [round(6, undefined, 0.1), round(6, '03-29', 0.2)];
    expect(missingDividends(product({ dividends }), day('2026-06-10'))).toEqual([
      { month: '2026-06', amount: 0.3, holdUntil: '03-29' },
    ]);
  });

  it('入る月の中にもらえる日があれば、その日が過ぎてから', () => {
    const dividends = [round(6, '06-15')];
    expect([monthsOf({ dividends }, '2026-06-15'), monthsOf({ dividends }, '2026-06-16')]).toEqual([
      [],
      ['2026-06'],
    ]);
  });

  it('予定のないもの、債券・金・暗号資産、手放したものには、ない', () => {
    const cases: Partial<Product>[] = [
      { dividends: [] },
      { asset: { type: 'gold' } },
      { asset: { type: 'crypto' } },
      { asset: { type: 'bond' } },
      { disposedOn: day('2026-06-01') },
      { deletedAt: 1 },
      { lots: [] },
    ];
    for (const fields of cases) {
      expect([fields, monthsOf(fields, '2026-06-10')]).toEqual([fields, []]);
    }
  });
});

describe('記録があるか', () => {
  it('前後 1 か月にずれた記録でも、満たしたとみなす。2 か月ずれれば、別のもの', () => {
    for (const [on, expected] of [
      ['2026-06-05', []],
      ['2026-05-30', []],
      ['2026-07-02', []],
      ['2026-04-30', ['2026-06']],
      ['2025-06-05', ['2026-06']],
    ] as const) {
      expect([on, monthsOf(paid(on), '2026-07-20')]).toEqual([on, expected]);
    }
  });

  it('毎月入るものの記録を、隣の月の分と取り違えない', () => {
    const log = paid('2026-04-10', '2026-06-10', '2026-07-10');
    expect(monthsOf({ dividends: MONTHLY, ...log }, '2026-07-20')).toEqual(['2026-05']);
    // 6 月の分が 7 月のはじめにずれて、7 月に 2 度入った
    const shifted = paid('2026-05-10', '2026-07-01', '2026-07-10');
    expect(monthsOf({ dividends: MONTHLY, ...shifted }, '2026-07-20')).toEqual([]);
  });

  it('月末の分が次の月のはじめに延びたら、前の月の分とみなし、その月の分は別に頼む', () => {
    const at = (today: string, ...days: string[]) =>
      monthsOf({ dividends: MONTHLY, ...paid(...days) }, today);
    const before = ['2026-04-30', '2026-05-29'];
    expect(at('2026-07-05', ...before)).toEqual(['2026-06', '2026-07']);
    expect(at('2026-07-05', ...before, '2026-07-01')).toEqual(['2026-07']);
    expect(at('2026-07-31', ...before, '2026-07-01', '2026-07-31')).toEqual([]);
    expect(at('2026-08-20', ...before, '2026-07-01', '2026-07-31', '2026-08-17')).toEqual([]);
    expect(at('2026-07-05', ...before, '2026-07-04')).toEqual(['2026-07']);
    expect(at('2026-07-05', ...before, '2026-07-05')).toEqual(['2026-06']);
    // いつも月のはじめに入るなら、抜けているのは前の月
    expect(at('2026-07-05', '2026-04-01', '2026-05-01', '2026-07-01')).toEqual(['2026-06']);
  });

  it('月のはじめに入るものが、1 度だけ前の月末に早まっても、入った月を頼まない', () => {
    const at = (today: string, ...days: string[]) =>
      monthsOf({ dividends: MONTHLY, ...paid(...days) }, today);
    const winter = ['2025-10-03', '2025-11-05', '2025-12-03', '2025-12-26', '2026-02-04'];
    expect(at('2026-02-05', ...winter)).toEqual([]);
    expect(at('2026-03-05', ...winter, '2026-03-04')).toEqual([]);
    expect(at('2026-04-05', ...winter, '2026-03-04', '2026-04-02')).toEqual([]);
    expect(at('2026-07-05', '2026-04-01', '2026-05-01', '2026-05-29', '2026-07-01')).toEqual([]);
    // 延びた 6 月分の後の、7 月と 9 月が抜けている
    const summer = ['2026-04-30', '2026-05-29', '2026-07-01', '2026-08-31'];
    expect(at('2026-09-05', ...summer)).toEqual(['2026-07', '2026-09']);
  });

  it('月末の分が 1 月おきに延びても、月のはじめの分が 2 か月続けて早まっても、取り違えない', () => {
    const at = (today: string, ...days: string[]) =>
      monthsOf({ dividends: MONTHLY, ...paid(...days) }, today);
    const closing = ['2026-04-01', '2026-04-30', '2026-05-29', '2026-07-01', '2026-07-31'];
    expect(at('2026-09-05', ...closing, '2026-09-02')).toEqual(['2026-09']);
    const opening = ['2026-02-02', '2026-03-02', '2026-04-01', '2026-04-30', '2026-05-29'];
    expect(at('2026-06-05', ...opening)).toEqual([]);
    expect(at('2026-07-05', ...opening, '2026-07-01')).toEqual([]);
    expect(at('2026-08-05', ...opening, '2026-07-01')).toEqual(['2026-08']);
  });

  it('同じ月の 2 回分を分けて記録しても、次の月の分にはしない', () => {
    const dividends = [round(6, '03-29'), round(6, '03-29', 5), round(7, '03-29')];
    expect(monthsOf({ dividends, ...paid('2026-06-05', '2026-06-06') }, '2026-07-20')).toEqual([
      '2026-07',
    ]);
  });
});

describe('持っていたか', () => {
  it('もらえる日より後に買ったものは、頼まない。その日までに買えば頼む', () => {
    const bought = (on: string) =>
      monthsOf({ lots: [{ ...LOT, boughtOn: day(on) }] }, '2026-06-10');
    expect([bought('2026-03-29'), bought('2026-03-30')]).toEqual([['2026-06'], []]);
  });

  it('年をまたぐ、もらえる日は、前の年で見る', () => {
    const dividends = [round(3, '12-28')];
    const bought = (on: string) =>
      monthsOf({ dividends, lots: [{ ...LOT, boughtOn: day(on) }] }, '2026-03-10');
    expect([bought('2025-12-28'), bought('2025-12-29')]).toEqual([['2026-03'], []]);
  });

  it('もらえる日が分からなければ、入る月の 3 か月前から持っているものだけ', () => {
    const dividends = [round(6)];
    const bought = (on: string) =>
      monthsOf({ dividends, lots: [{ ...LOT, boughtOn: day(on) }] }, '2026-06-10');
    expect([bought('2026-03-01'), bought('2026-03-02')]).toEqual([['2026-06'], []]);
  });

  it('もらえる日までに全部売り、後で買い戻したものは、頼まない', () => {
    const trade = (id: number, kind: string, on: string) => ({
      ...{ id: String(id).padStart(12, '0'), lotId: LOT.id, kind, on: day(on), quantity: 100 },
      price: 10,
    });
    const back = trade(3, 'buy', '2026-04-10');
    const sold = (on: string) => ({ trades: [trade(2, 'sell', on), back] });
    expect(monthsOf(sold('2026-03-29'), '2026-06-10')).toEqual([]);
    expect(monthsOf(sold('2026-03-30'), '2026-06-10')).toEqual(['2026-06']);
  });

  it('分配金を再投資する持ち分しかなければ、頼まない', () => {
    const fund = (reinvests: Lot['reinvests']) =>
      monthsOf(
        {
          ...{ asset: { type: 'fund', per: 10_000 }, dividends: [round(6)] },
          lots: [{ ...LOT, ...(reinvests && { reinvests }) }],
        },
        '2026-06-10',
      );
    expect(fund([{ from: '2026-01' }])).toEqual([]);
    expect(fund([{ from: '2026-01', until: '2026-05' }])).toEqual(['2026-06']);
    expect(fund(undefined)).toEqual(['2026-06']);
  });
});

describe('登録した時期', () => {
  const since = (checkedAt: number, more: Partial<Product> = {}) =>
    monthsOf({ dividends: [{ ...round(6, '03-29'), checkedAt }], ...more }, '2026-06-10');

  it('入る月より前に登録したと分かるものだけ。日本の日付で決める', () => {
    const JUNE = Date.UTC(2026, 4, 31, 15);
    expect([since(JUNE - 1), since(JUNE)]).toEqual([['2026-06'], []]);
  });

  it('配当を確かめ直しても、前の値段を確かめた時刻で分かる', () => {
    const now = Date.UTC(2026, 5, 9);
    const quotes = [
      { on: day('2026-05-01'), price: 1, checkedAt: Date.UTC(2026, 4, 1) },
      { on: day('2026-06-08'), price: 1, checkedAt: now },
    ];
    expect([since(now), since(now, { quotes }), since(now, { quotes: quotes.slice(1) })]).toEqual([
      ...[[], ['2026-06'], []],
    ]);
  });
});

it('もらえる日の後に株式分割があれば、分割の前の額にする。前の分割では、変えない', () => {
  const split = (on: string): StockSplit => ({
    ...{ id: '000000000009', on: day(on), from: 1, to: 5, done: true },
    lots: [{ id: LOT.id }],
  });
  const amountOf = (on: string) =>
    missingDividends(
      product({ dividends: [round(6, '03-29', 9)], stockSplits: [split(on)] }),
      day('2026-06-10'),
    ).map(({ amount }) => amount);
  expect([amountOf('2026-04-10'), amountOf('2026-02-10')]).toEqual([[45], [9]]);
  // もらえる日が分からなければ、どちらの額か決められない
  const unknown = product({ dividends: [round(6)], stockSplits: [split('2026-05-15')] });
  expect(missingDividends(unknown, day('2026-06-10'))).toEqual([{ month: '2026-06' }]);
});
