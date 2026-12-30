// 手取りのない入った額を、壊れやすい日付で計算する (docs/assets.md の「月ごとの棒」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { paidByLot } from './dividend-paid.ts';
import type { Dividend, Lot, Product, StockSplit, Trade } from './product.ts';
import { careIdOf, date } from './test-support.ts';

const lot = (part: Partial<Lot> = {}): Lot => ({
  ...{ id: careIdOf(1), quantity: 100, wrapper: 'nisa-growth' },
  ...part,
});
const plan = (month: number, holdUntil?: string, at = month): Dividend => ({
  ...{ id: careIdOf(70 + at), amount: 50, month, checkedAt: 1 },
  ...(holdUntil !== undefined && { holdUntil }),
});
const trade = (kind: string, on: string, quantity: number, number: number): Trade => ({
  ...{ id: careIdOf(number), lotId: careIdOf(1), on: date(on), kind, quantity },
});
const split = (on: string, from: number, to: number): StockSplit => ({
  ...{ id: careIdOf(90), on: date(on), from, to, done: true },
  lots: [{ id: careIdOf(1) }],
});
const made = (part: Partial<Product>): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp' } },
  ...{ warranties: [], documents: [], editedAt: 1, lots: [lot()] },
  ...part,
});
const of = (part: Partial<Product>, on: string) =>
  paidByLot(made(part), { on: date(on), amount: 50 });
/** 100 株が 5,000 円。株数が変われば、額で分かる */
const bought = (on: string, quantity: number) => trade('buy', on, quantity, 101);

describe('もらえる日', () => {
  it('2 月 29 日は、うるう年でなければ 28 日にする', () => {
    const part = { dividends: [plan(5, '02-29')] };
    expect(of({ ...part, trades: [bought('2027-02-28', 100)] }, '2027-05-20')).toEqual([10_000]);
    expect(of({ ...part, trades: [bought('2027-03-01', 100)] }, '2027-05-20')).toEqual([5000]);
    expect(of({ ...part, trades: [bought('2028-02-29', 100)] }, '2028-05-20')).toEqual([10_000]);
  });

  it('1 月に入る 12 月の予定と、12 月に入る 1 月の予定は、前後 1 か月として数える', () => {
    const january = { dividends: [plan(12, '09-28')], trades: [bought('2025-10-01', 100)] };
    expect(of(january, '2026-01-05')).toEqual([5000]);
    const december = { dividends: [plan(1, '10-28')], trades: [bought('2025-10-29', 100)] };
    expect(of(december, '2025-12-28')).toEqual([5000]);
  });

  it('入った日と同じ日まで持てばもらえるなら、その日の株数にする', () => {
    const part = { dividends: [plan(3, '03-10')], trades: [bought('2026-03-10', 100)] };
    expect(of(part, '2026-03-10')).toEqual([10_000]);
  });

  it('同じ月に 2 つの予定があれば、入った日にいちばん近い日を使う', () => {
    const dividends = [plan(6, '03-10', 6), plan(6, '03-28', 7)];
    expect(of({ dividends, trades: [bought('2026-03-20', 100)] }, '2026-06-20')).toEqual([10_000]);
  });

  it('前後 2 か月より離れた予定は、使わない', () => {
    const part = { dividends: [plan(8, '01-10')], trades: [bought('2026-02-01', 100)] };
    expect(of(part, '2026-06-20')).toEqual([10_000]);
  });
});

describe('株式分割の前後', () => {
  const part = { stockSplits: [split('2026-04-01', 1, 2)] };

  it('権利の日が分割の前なら、分割の前の株数にする', () => {
    expect(of({ ...part, dividends: [plan(6, '03-27')] }, '2026-06-20')).toEqual([5000]);
    // 効力の出る日の 2 営業日前から、分割の後
    expect(of({ ...part, dividends: [plan(6, '03-30')] }, '2026-06-20')).toEqual([10_000]);
  });

  it('権利の日が分からなければ、分割の日と同じ日でも、4 か月前でも、計算しない', () => {
    expect(of(part, '2026-03-30')).toEqual([undefined]);
    expect(of(part, '2026-07-30')).toEqual([undefined]);
    expect(of(part, '2026-07-31')).toEqual([10_000]);
    expect(of(part, '2026-03-27')).toEqual([5000]);
  });

  it('併合で 1 株に満たなくなった持ち分は、0 円にする', () => {
    const merged = { stockSplits: [split('2026-01-05', 1000, 1)] };
    expect(of(merged, '2026-12-01')).toEqual([0]);
  });
});

describe('おかしな値', () => {
  it.each([0, -1, 1e300, Number.NaN, Number.POSITIVE_INFINITY, 0.000_01])(
    '1 株あたりが %s なら、計算せずに undefined にする',
    (amount) => {
      expect(paidByLot(made({}), { on: date('2026-06-20'), amount })).toEqual([undefined]);
    },
  );

  it('暦にない「いつまで持つか」は、ないものとして、入った日で数える', () => {
    for (const holdUntil of ['02-30', '13-01', '00-00', '', '3-1', '__proto__']) {
      expect(of({ dividends: [plan(6, holdUntil)] }, '2026-06-20')).toEqual([5000]);
    }
  });
});
