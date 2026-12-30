// 速くするために近道を作った計算が、もとの決まりどおりの答えになること
import { describe, expect, it } from 'vitest';
import { enteredQuote, isHolding, isUnitPrice, scaled } from './asset.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { heldLots, holdsAny, isHeld } from './holding.ts';
import type { Lot, Quote, Trade } from './product.ts';

const day = (text: string) => text as CalendarDate;

describe('addDays', () => {
  it('うるう年と、月と年の境をまたいでも、Date で数えた日と同じ', () => {
    const wrong: string[] = [];
    for (const start of ['1999-12-20', '2024-02-01', '2026-02-01', '2026-12-01']) {
      for (let from = 0; from < 70; from += 1) {
        const date = new Date(Date.parse(start) + from * 86_400_000).toISOString().slice(0, 10);
        for (let days = -40; days <= 40; days += 1) {
          const expected = new Date(Date.parse(date) + days * 86_400_000);
          const got = addDays(day(date), days);
          if (got !== expected.toISOString().slice(0, 10)) wrong.push(`${date} ${String(days)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('数と値段', () => {
  it.each([
    [0, 0n],
    [137, 1_370_000n],
    [2650.5, 26_505_000n],
    [0.0001, 1n],
    [1.1, 11_000n],
    [999_999_999, 9_999_999_990_000n],
  ])('%d を、小数 4 桁までの整数にする', (value, expected) => {
    expect(scaled(value)).toBe(expected);
  });

  it('整数でも、範囲を外れたものと負の数は使わない', () => {
    expect([1, 0.5, 0].map(isUnitPrice)).toEqual([true, true, true]);
    expect([-1, 0.00001, Number.NaN, Infinity, 1e300].map(isUnitPrice)).toEqual(
      Array(5).fill(false),
    );
    expect([1, 0, -1].map(isHolding)).toEqual([true, false, false]);
  });
});

describe('enteredQuote', () => {
  const quote = (on: string, price: number): Quote => ({ on: day(on), price, checkedAt: 1 });
  it('並びの順によらず、今日までの、使えるいちばん新しい値段を返す', () => {
    const newest = quote('2026-12-20', 3);
    const quotes = [
      quote('2026-12-19', 2),
      newest,
      quote('2026-12-28', 4),
      quote('2026-12-21', -1),
      quote('2026-12-01', 1),
    ];
    expect(enteredQuote({ quotes }, day('2026-12-27'))).toBe(newest);
    expect(enteredQuote({ quotes: quotes.toReversed() }, day('2026-12-27'))).toBe(newest);
    expect(enteredQuote({ quotes }, day('2026-11-30'))).toBeUndefined();
  });
});

describe('holdsAny', () => {
  const lot = (id: string, quantity: number): Lot => ({ id, quantity });
  const trade = (id: string, lotId: string, kind: string, quantity: number): Trade => ({
    ...{ id, lotId, kind, quantity, on: day('2026-12-01') },
  });
  it.each([
    ['持ち分がない', [], [], false],
    ['売買がない', [lot('a', 1)], [], true],
    ['全部売った', [lot('a', 1)], [trade('t', 'a', 'sell', 1)], false],
    ['持っている数より多く売った', [lot('a', 1)], [trade('t', 'a', 'sell', 2)], false],
    ['はじめの持ち分だけを売った', [lot('a', 1), lot('b', 2)], [trade('t', 'a', 'sell', 1)], true],
    ['0 から買い足した', [lot('a', 0)], [trade('t', 'a', 'adjust', 3)], true],
  ] as const)('%s', (_, lots, trades, expected) => {
    const product = { asset: { type: 'stock-jp' }, lots, trades };
    expect(holdsAny(product)).toBe(expected);
    expect(heldLots(product).some(isHeld)).toBe(expected);
  });
});
