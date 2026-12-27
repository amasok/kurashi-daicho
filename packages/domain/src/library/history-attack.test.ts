// 同じ日に金額を戻した記録を、2 台の合成と消し方の境目で壊しにいく
import { describe, expect, it } from 'vitest';
import { removeHistory } from './entries.ts';
import { historyOf } from './history.ts';
import { mergeProducts } from './merge.ts';
import { currentPrice } from './money.ts';
import type { HistoryEntry, Product } from './product.ts';
import { date, id, product } from './test-support.ts';

const FEE = id(61);
const TODAY = date('2026-12-27');
const at = (number: number, amount: number, more?: Partial<HistoryEntry>): HistoryEntry => ({
  ...{ id: id(number), on: TODAY, paymentId: FEE, every: 1, amount },
  ...more,
});
const withHistory = (...history: HistoryEntry[]): Product => ({
  ...product,
  payments: [{ id: FEE, name: '月額' }],
  history,
});
const priceOf = (from: Product) => currentPrice(from, FEE, TODAY)?.amount;
const merged = (base: Product, mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

describe('片方が戻し、片方が上げただけ', () => {
  const base = withHistory(at(5, 990));

  it.each([
    [1, 2, 3],
    [3, 2, 1],
    [2, 3, 1],
  ])('戻したほうがまだ送っていない側なら、戻した金額がいまの金額 (ID %i %i %i)', (a, b, c) => {
    const mine = withHistory(at(5, 990), at(a, 1190), at(b, 990));
    const theirs = withHistory(at(5, 990), at(c, 1190));
    const result = merged(base, mine, theirs);
    expect(priceOf(result)).toBe(990);
    // 2 台の値上げは 1 つに見え、戻した分は残る
    expect(historyOf(result).map(({ amount }) => amount)).toEqual([990, 1190, 990]);
  });
});

it('まとめ直しても、同じ結果になる', () => {
  const base = withHistory(at(5, 990));
  const theirs = withHistory(at(5, 990), at(3, 1190));
  const mine = withHistory(at(5, 990), at(1, 1190), at(2, 990));
  const once = merged(base, mine, theirs);
  expect(historyOf(merged(theirs, once, once))).toEqual(historyOf(once));
});

it('日や周期が違えば、間に別の金額がなくても 1 つにしない', () => {
  const later = withHistory(at(1, 990, { on: date('2026-12-26') }), at(2, 990));
  const cycle = withHistory(at(1, 990), at(2, 990, { every: 12 }), at(3, 990));
  expect(historyOf(later)).toHaveLength(2);
  expect(historyOf(cycle)).toHaveLength(3);
  expect(priceOf(cycle)).toBe(990);
});

it('別の支払いの金額が間に入っても、2 台の同じ金額は 1 つに見える', () => {
  const other = at(2, 1, { paymentId: id(62) });
  expect(historyOf(withHistory(at(1, 990), other, at(3, 990))).map((e) => e.id)).toEqual([
    id(1),
    id(2),
  ]);
});

it('見えている記録を消すと、隠れていた同じものも消え、前の金額に戻る', () => {
  const twice = withHistory(at(5, 990), at(2, 1190), at(1, 1190));
  const removed = removeHistory(twice, id(1), 1);
  expect(removed.history?.map((entry) => entry.id)).toEqual([id(5)]);
  expect(priceOf(removed)).toBe(990);
});
