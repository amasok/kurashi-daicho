// 車の記録の画面の、グラフの目盛りと、店の候補と、道 (docs/care.md の「車の記録」)。中身は架空のもの
import type { CalendarDate, Fill, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { barScale, lineScale } from '../src/contexts/library/application/chart.ts';
import { shopsOf } from '../src/contexts/library/application/fuel-input.ts';
import { carLogPath, isForm, routeOf } from '../src/contexts/library/ui/navigation.ts';

describe('目盛り', () => {
  it('棒は 0 から、切りのよい数で、いちばん高い値を収める', () => {
    expect(barScale([4530, 14_800])).toEqual({
      ...{ low: 0, high: 15_000 },
      ticks: [0, 5000, 10_000, 15_000],
    });
    expect(barScale([0, 0]).ticks).toEqual([0, 1]);
    expect(barScale([999_999_999 * 30]).ticks.length).toBeLessThan(8);
  });

  it('折れ線は、値の近くだけを見せる。すべて同じ値でも、幅を持つ', () => {
    expect(lineScale([14.2, 15.1, 16.3]).ticks).toEqual([14, 15, 16, 17]);
    const flat = lineScale([170, 170]);
    expect(flat.low).toBeLessThanOrEqual(170);
    expect(flat.high).toBeGreaterThan(170);
  });

  it('割り算の端数だけが違う値でも、範囲がつぶれず、大きな動きにも見せない', () => {
    const steady = 450 / 28.7;
    for (const [values, guide] of [
      [[5100 / 30, 2737 / 16.1], undefined],
      [[5100 / 30, 1411 / 8.3], undefined],
      [[steady, steady, steady], 1350 / (28.7 + 28.7 + 28.7)],
      [[4330 / 25.47, 5120 / 30.12, 4867 / 28.63], undefined],
    ] as const) {
      const { low, high, ticks } = lineScale(values, guide);
      expect(high - low).toBeGreaterThanOrEqual(values[0] * 0.02);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
    }
    expect(lineScale([0, 0]).low).toBe(0);
  });

  it('飛び抜けた 1 点は、範囲から外す。平均は必ず入れる', () => {
    const scale = lineScale([14, 15, 16, 48, 15.5, 14.5], 17.8);
    expect([...scale.outside]).toEqual([3]);
    expect(scale.high).toBeGreaterThanOrEqual(17.8);
    expect(scale.high).toBeLessThan(25);
    expect([...lineScale([15, 1.5, 16]).outside]).toEqual([1]);
  });

  it('2 点だけなら、離れていても外さない。いつもの揺れも外さない', () => {
    expect(lineScale([10, 40]).outside.size).toBe(0);
    expect(lineScale([12, 18, 13, 17, 11, 19]).outside.size).toBe(0);
    expect(lineScale([15, 15, 15, 15, 16]).outside.size).toBe(0);
  });
});

it('店の候補は、新しい順で、書き方だけが違うものは 1 つにする', () => {
  const at = (number: number, shop?: string): Fill => ({
    id: String(number).padStart(12, '0'),
    on: `2026-12-0${String(number)}` as CalendarDate,
    ...(shop !== undefined && { shop }),
  });
  const product: Product = {
    ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
    fuel: [at(1, 'ミドリ石油'), at(2, 'ほしぞら\n商店'), at(3), at(4, 'みどり石油')],
  };
  expect(shopsOf(product)).toEqual(['みどり石油', 'ほしぞら 商店']);
  expect(shopsOf({ ...product, fuel: [] })).toEqual([]);
});

it('車の記録は、入力の画面ではない', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  expect(routeOf(carLogPath(id))).toEqual({ screen: 'car-log', id });
  expect(isForm(carLogPath(id))).toBe(false);
});
