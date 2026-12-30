// 手取りの分からない入った額と、記録のない予定を、もらえる日の株数から計算する (docs/assets.md の「月ごとの棒」)。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { paidByLot, plannedByLot } from './dividend-paid.ts';
import { quantityOn } from './holding.ts';
import type { Dividend, Lot, Product, StockSplit, Trade } from './product.ts';
import { careIdOf, date } from './test-support.ts';

const id = careIdOf;
const lot = (number: number, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: id(number), quantity },
  ...part,
});
const trade = (kind: string, on: string, quantity: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: id(quantity + 100), lotId: id(1), on: date(on), kind, quantity },
  ...part,
});
const split = (on: string, to: number, lots: readonly number[]): StockSplit => ({
  ...{ id: id(90), on: date(on), from: 1, to, done: true },
  lots: lots.map((each) => ({ id: id(each) })),
});
const plan = (month: number, holdUntil?: string): Dividend => ({
  ...{ id: id(70 + month), amount: 50, month, checkedAt: 1 },
  ...(holdUntil !== undefined && { holdUntil }),
});
const product = (part: Partial<Product>): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp' } },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const held = (part: Partial<Product>, on: string) => {
  const made = product(part);
  return (made.lots ?? []).map((each) => quantityOn(made, each, date(on)));
};

describe('その日に持っていた数', () => {
  it('買った日の前は 0。売買は、その日の終わりまでの分を当てる', () => {
    const part = {
      lots: [lot(1, 100, { boughtOn: date('2025-02-01') })],
      trades: [trade('buy', '2025-06-10', 50), trade('sell', '2025-09-10', 120)],
    };
    const days = ['2025-01-31', '2025-02-01', '2025-06-09', '2025-06-10', '2025-09-10'];
    expect(days.map((day) => held(part, day))).toEqual([[0], [100], [100], [150], [30]]);
  });

  it('日本株の分割は、権利落ち日から後の数になる', () => {
    const part = {
      lots: [lot(1, 100, { boughtOn: date('2024-01-10') })],
      stockSplits: [split('2025-10-01', 3, [1])],
    };
    // 効力の出る日の 2 営業日前から
    expect(['2025-09-26', '2025-09-29'].map((day) => held(part, day))).toEqual([[100], [300]]);
  });

  it('分割の後の数で入れた持ち分の、分割より前の数は、分からない', () => {
    const part = { lots: [lot(1, 300)], stockSplits: [split('2025-10-01', 3, [])] };
    expect(held(part, '2025-09-01')).toEqual([undefined]);
    expect(held(part, '2025-10-01')).toEqual([300]);
  });

  it('後で実際の数に合わせて変わっていれば、その前の数は、分からない', () => {
    const lots = [lot(1, 100)];
    const adjusted = (quantity: number) => ({
      ...{ lots, trades: [trade('adjust', '2025-08-01', quantity)] },
    });
    expect(held(adjusted(110), '2025-07-01')).toEqual([undefined]);
    expect(held(adjusted(110), '2025-08-01')).toEqual([110]);
    expect(held(adjusted(100), '2025-07-01')).toEqual([100]);
  });

  it('数が合わない記録と、まとめた売買の途中の日は、分からない', () => {
    const lots = [lot(1, 100)];
    expect(held({ lots, trades: [trade('sell', '2025-08-01', 101)] }, '2025-07-01')).toEqual([
      undefined,
    ]);
    const sum = { id: id(80), lotId: id(1), kind: 'buy', count: 2, amount: '0' };
    const tradeSums = [
      { ...sum, from: date('2025-03-01'), to: date('2025-05-01'), quantity: '500000' },
    ];
    const days = ['2025-02-28', '2025-04-01', '2025-05-01'];
    expect(days.map((day) => held({ lots, tradeSums }, day))).toEqual([[100], [undefined], [150]]);
  });
});

describe('手取りのない記録の、税引き後の目安', () => {
  const record = { on: date('2025-06-20'), amount: 50 };

  it('いつまで持つかの日の株数で、持ち分ごとに、予定と同じ税で計算する', () => {
    const made = product({
      lots: [
        lot(1, 100, { wrapper: 'nisa-growth' }),
        lot(2, 100, { wrapper: 'specific' }),
        lot(3, 100, { boughtOn: date('2025-04-01') }),
      ],
      dividends: [plan(6, '03-28')],
      // 権利が決まった後に売っても、もらえる
      trades: [trade('sell', '2025-04-10', 100)],
    });
    expect(paidByLot(made, record)).toEqual([5000, 3984, 0]);
  });

  it('入る月が 1 か月ずれても、その予定の日を使い、年をまたいでも前の日を取る', () => {
    const lots = [lot(1, 100, { boughtOn: date('2024-12-01'), wrapper: 'nisa-growth' })];
    const until = (month: number, day: string) =>
      paidByLot(product({ lots, dividends: [plan(month, day)] }), {
        ...{ on: date('2025-01-06'), amount: 50 },
      });
    expect(until(12, '09-28')).toEqual([0]);
    expect(until(1, '12-20')).toEqual([5000]);
    // 離れた月の予定は、別の回のもの
    expect(until(6, '03-28')).toEqual([5000]);
  });

  it('いつまで持つかが分からなければ、入った日で数える。少し前に分割があれば、計算しない', () => {
    const lots = [lot(1, 100, { wrapper: 'nisa-growth' })];
    expect(paidByLot(product({ lots }), record)).toEqual([5000]);
    const of = (on: string, dividends: Dividend[] = []) =>
      paidByLot(product({ lots, dividends, stockSplits: [split(on, 2, [1])] }), record);
    expect(of('2025-04-01')).toEqual([undefined]);
    expect(of('2024-10-01')).toEqual([10_000]);
    // 日が分かれば、分割の前の数で計算できる
    expect(of('2025-04-01', [plan(6, '03-27')])).toEqual([5000]);
  });

  it('いつまで持つかの日が、入った日を数日過ぎても、1 年前の株数では数えない', () => {
    const made = product({
      lots: [lot(1, 10, { wrapper: 'nisa-growth' })],
      trades: [trade('buy', '2024-08-01', 90)],
      dividends: [plan(3, '03-24')],
    });
    const on = (text: string) => paidByLot(made, { on: date(text), amount: 50 });
    expect([on('2025-03-27'), on('2025-03-23')]).toEqual([[5000], [5000]]);
  });

  it('同じ月の予定に日付がなければ、隣の月の別の回の日は使わない', () => {
    const lots = [lot(1, 100, { boughtOn: date('2025-05-20'), wrapper: 'nisa-growth' })];
    const dividends = [plan(5, '04-28'), plan(6)];
    expect(paidByLot(product({ lots, dividends }), record)).toEqual([5000]);
  });

  it('ドル建ては、渡したレートで円にし、レートがなければ分からないとする', () => {
    const asset = { type: 'stock-foreign', currency: 'usd', region: '米国' } as const;
    const made = product({ asset, lots: [lot(1, 100, { wrapper: 'nisa-growth' })] });
    const paid = { on: date('2025-06-20'), amount: 0.5 };
    // 50 ドル × 150 円から、10 % を引く
    expect(paidByLot(made, paid, 15_000)).toEqual([6750]);
    expect(paidByLot(made, paid)).toEqual([undefined]);
  });
});

describe('記録のない予定の、税引き後の目安', () => {
  const lots = [lot(1, 100, { wrapper: 'nisa-growth' })];
  const june = plan(6, '03-28');
  const on = date('2025-06-30');

  it('もらえる日の株数で、持ち分ごとに、記録と同じ税で計算する', () => {
    const made = product({
      lots: [...lots, lot(2, 100, { wrapper: 'specific' }), lot(3, 9, { boughtOn: on })],
      trades: [trade('sell', '2025-04-10', 100)],
    });
    expect(plannedByLot(made, june, on)).toEqual([5000, 3984, 0]);
    // 日が分からなければ、月の終わりの日で数える
    expect(plannedByLot(made, plan(6), on)).toEqual([0, 3984, 358]);
  });

  it('もらえる日の後に分割があれば、予定の額を、分割の前に戻してから掛ける', () => {
    // 100 株 × 50 円が、300 株 × 16.6667 円になった
    const after = { ...june, amount: 16.6667 };
    const change = { id: june.id, before: 50, after: 16.6667 };
    const three = split('2025-05-01', 3, [1]);
    const of = (stockSplit: StockSplit, each = after) =>
      plannedByLot(product({ lots, stockSplits: [stockSplit] }), each, on);
    expect(of({ ...three, dividends: [change] })).toEqual([5000]);
    // 直した後に、エージェントが新しい額を入れた
    expect(of({ ...three, dividends: [change] }, { ...june, amount: 20 })).toEqual([6000]);
    expect(of(three, { ...june, amount: 20 })).toEqual([6000]);
    // 分割がもらえる日より前なら、どちらも後の数
    expect(of(split('2025-03-03', 3, [1]), { ...june, amount: 20 })).toEqual([6000]);
    // まだ当てていない分割は、額も直していない
    expect(of({ ...three, done: false }, june)).toEqual([5000]);
  });

  it('手放した日より後が、もらえる日なら 0 円にする', () => {
    const of = (disposedOn: string) =>
      plannedByLot(product({ lots, disposedOn: date(disposedOn) }), june, on);
    expect([of('2025-03-27'), of('2025-03-29')]).toEqual([[0], [5000]]);
  });

  it('株数を戻せなければ、分からないとする', () => {
    const made = product({ lots, trades: [trade('adjust', '2025-05-01', 300)] });
    expect(plannedByLot(made, june, on)).toEqual([undefined]);
  });
});
