// 記録のない配当と「いつまで持つか」を、壊しにいく。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { missingDividends } from './missing-dividend.ts';
import type { Dividend, Lot, Product, StockSplit, TradeSum } from './product.ts';
import { staleItemsOf } from './stale-asset.ts';

const day = (text: string) => text as CalendarDate;
const id = (n: number) => String(n).padStart(12, '0');
const LOT: Lot = { id: id(1), quantity: 100, boughtOn: day('2024-02-03') };
const LONG_AGO = Date.UTC(2025, 0, 10);
const round = (month: number, holdUntil?: string, amount = 45, n = month + 100): Dividend => ({
  ...{ id: id(n), amount, month, checkedAt: LONG_AGO },
  ...(holdUntil !== undefined && { holdUntil }),
});
const logOf = (days: readonly string[]) =>
  days.map((on, index) => ({ id: id(index + 500), on: day(on), amount: 45 }));
const product = (fields: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp' }, lots: [LOT], dividends: [round(6, '03-29')] },
  ...fields,
});
const monthsOf = (fields: Partial<Product>, today: string) =>
  missingDividends(product(fields), day(today)).map(({ month }) => month);

describe('2 月 29 日と年またぎ', () => {
  const dividends = [round(4, '02-29')];
  const bought = (on: string, today: string) =>
    monthsOf({ dividends, lots: [{ ...LOT, boughtOn: day(on) }] }, today);

  it('うるう年でなければ 28 日、うるう年は 29 日まで持っていれば頼む', () => {
    expect(bought('2027-02-28', '2027-04-10')).toEqual(['2027-04']);
    expect(bought('2027-03-01', '2027-04-10')).toEqual([]);
    expect(bought('2028-02-29', '2028-04-10')).toEqual(['2028-04']);
    expect(bought('2028-03-01', '2028-04-10')).toEqual([]);
  });

  it('1 月のはじめは、前の年の 11・12 月の分も頼み、記録の前後 1 か月は年をまたぐ', () => {
    const monthly = Array.from({ length: 12 }, (_, at) => round(at + 1));
    const without = monthsOf({ dividends: monthly }, '2027-01-05');
    expect(without).toEqual(['2026-11', '2026-12', '2027-01']);
    const log = logOf(['2026-11-10', '2027-01-02']);
    // 1 月はじめの記録は、1 月の分。12 月は残る
    expect(monthsOf({ dividends: monthly, dividendLog: log }, '2027-01-05')).toEqual(['2026-12']);
    expect(
      monthsOf({ dividends: [round(12)], dividendLog: logOf(['2027-01-03']) }, '2027-01-05'),
    ).toEqual([]);
  });

  it('「いつまで持つか」の次の日から、確かめ直すまで古い。2 月 29 日も同じ', () => {
    const at = (checked: number, today: string, holdUntil: string) =>
      staleItemsOf(
        product({ dividends: [{ ...round(6, holdUntil), checkedAt: checked }] }),
        checked + 24 * 60 * 60_000,
        day(today),
      ).includes('dividends');
    // 2027-02-28 23:59 (日本) と、2027-03-01 00:00 (日本)
    const before = Date.UTC(2027, 1, 28, 14, 59);
    const after = Date.UTC(2027, 1, 28, 15, 0);
    expect(at(before, '2027-02-28', '02-29')).toBe(false);
    expect(at(before, '2027-03-01', '02-29')).toBe(true);
    expect(at(after, '2027-03-02', '02-29')).toBe(false);
    const eve = Date.UTC(2026, 11, 31, 3);
    expect([at(eve, '2026-12-31', '12-31'), at(eve, '2027-01-01', '12-31')]).toEqual([false, true]);
  });
});

describe('記録の当て方を、総当たりする', () => {
  // 毎月入るもの。今日は 2026-07。当てる範囲の 2026-03〜08 に、0〜2 件ずつ記録を置く
  const monthly = Array.from({ length: 12 }, (_, at) => round(at + 1));
  const MONTHS = ['03', '04', '05', '06', '07', '08'];
  const SETS = [
    monthly,
    [round(3), round(6), round(9), round(12)],
    [round(4), round(5), round(7)],
    [round(6), round(8)],
    [round(6), round(6, undefined, 1, 201), round(7)],
  ];
  const asked = (dividends: readonly Dividend[], counts: readonly number[]) =>
    monthsOf(
      {
        dividends,
        dividendLog: logOf(
          counts.flatMap((count, at) =>
            Array.from({ length: count }, (_, n) => `2026-${MONTHS[at] ?? ''}-0${String(n + 1)}`),
          ),
        ),
      },
      '2026-07-20',
    );

  it('記録を足して、頼む月が増えることはなく、足した月は外れる', () => {
    const wrong: unknown[] = [];
    for (const dividends of SETS)
      for (let code = 0; code < 3 ** MONTHS.length; code += 1) {
        const counts = MONTHS.map((_, at) => Math.floor(code / 3 ** at) % 3);
        const before = asked(dividends, counts);
        for (let at = 0; at < MONTHS.length; at += 1) {
          const after = asked(
            dividends,
            counts.map((count, index) => count + Number(index === at)),
          );
          const added = after.filter((month) => !before.includes(month));
          if (added.length > 0 || after.includes(`2026-${MONTHS[at] ?? ''}`)) {
            wrong.push({ counts, at, before, after });
          }
        }
      }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});

it('間の月の 1 件の記録で、両隣の月を両方は満たさない', () => {
  const dividends = [round(5), round(7)];
  expect(monthsOf({ dividends, dividendLog: logOf(['2026-06-10']) }, '2026-07-20')).toHaveLength(1);
});

describe('細工した記録', () => {
  const split = (on: string, from: number, to: number, n: number): StockSplit => ({
    ...{ id: id(n), on: day(on), from, to, done: true },
    lots: [{ id: LOT.id }],
  });

  it('壊れた「いつまで持つか」は、分からないものとして扱う', () => {
    for (const holdUntil of ['99-99', '02-30', '', 'あ'.repeat(10_000), '__proto__']) {
      const dividends = [round(6, holdUntil)];
      const bought = (on: string) =>
        monthsOf({ dividends, lots: [{ ...LOT, boughtOn: day(on) }] }, '2026-06-10');
      expect([bought('2026-03-01'), bought('2026-03-02')]).toEqual([['2026-06'], []]);
      expect(() =>
        staleItemsOf(product({ dividends }), Date.now(), day('2026-06-10')),
      ).not.toThrow();
    }
  });

  it('大量の予定・大量の記録・端の比率・端の時刻でも、例外にしない', () => {
    const dividends = Array.from({ length: 3_000 }, (_, at) =>
      round((at % 14) - 1, '03-29', at % 2 === 0 ? 1e300 : -1, at + 1_000),
    );
    const stockSplits = Array.from({ length: 50 }, (_, at) =>
      split('2026-05-01', at % 2 === 0 ? 1 : 10_000, at % 2 === 0 ? 10_000 : 1, at + 1),
    );
    const extreme = product({
      dividends: [...dividends, round(6, '03-29', 0.0001)],
      stockSplits,
      dividendLog: logOf(Array.from({ length: 2_000 }, () => '2999-12-31')),
      agent: { name: 'a', at: 0, action: 'added', unchecked: [] },
    });
    const found = missingDividends(extreme, day('2026-06-10'));
    expect(found.every(({ amount }) => amount === undefined || amount > 0)).toBe(true);
    expect(missingDividends(extreme, day('2999-12-31'))).toBeInstanceOf(Array);
  });

  it('表せない額は、額を付けずに月だけ返す', () => {
    const found = missingDividends(
      product({
        dividends: [round(6, '03-29', 1e8)],
        stockSplits: [split('2026-04-10', 1, 10_000, 9)],
      }),
      day('2026-06-10'),
    );
    expect(found).toEqual([{ month: '2026-06', holdUntil: '03-29' }]);
  });
});

describe('まとめた合計のある持ち分', () => {
  const sum = (kind: string, from: string, to: string): TradeSum => ({
    ...{ id: id(7), lotId: LOT.id, kind, from: day(from), to: day(to), count: 2 },
    ...{ quantity: String(100 * 10_000), amount: '1' },
  });

  it('もらえる日より前に売り切った合計なら頼まず、後に売った合計なら頼む', () => {
    // いまも持っている分がないと頼まないので、後で買い戻した持ち分を足す
    const lots = [LOT, { id: id(2), quantity: 1, boughtOn: day('2026-05-01') }];
    const sold = (to: string) =>
      monthsOf({ lots, tradeSums: [sum('sell', '2025-01-10', to)] }, '2026-06-10');
    expect(sold('2026-03-28')).toEqual([]);
    expect(sold('2026-04-05')).toEqual(['2026-06']);
  });
});
