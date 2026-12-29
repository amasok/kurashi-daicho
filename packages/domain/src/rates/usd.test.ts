// ドル円のレート (docs/assets.md の「種類の分け直しとドル建て」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from '../library/index.ts';
import { packRates, unpackRates } from './packed.ts';
import { follows, latestRate, mergeRates, rateOn, type UsdRate, usdSenOf } from './usd.ts';

const day = (text: string) => text as CalendarDate;
const rate = (on: string, sen: number): UsdRate => ({ on: day(on), sen });

it('1 ユーロの円を、1 ユーロのドルで割り、銭に四捨五入する', () => {
  expect(usdSenOf({ usd: 1.25, jpy: 200 })).toBe(16_000);
  expect(usdSenOf({ usd: 1.0662, jpy: 173.57 })).toBe(16_279);
  for (const [usd, jpy] of [
    [0, 100],
    [1, 0],
    [NaN, 100],
    [1, 19.9],
    [1, 1001],
  ] as const) {
    expect(usdSenOf({ usd, jpy })).toBeUndefined();
  }
});

describe('次に来てよい値', () => {
  const before = rate('2026-12-25', 10_000);
  it.each([
    ['次の日の 10 %', '2026-12-26', 11_000, true],
    ['次の日の 10 % を超える', '2026-12-26', 11_001, false],
    ['下がるほうも同じ', '2026-12-26', 8_999, false],
    ['11 日後の 20 %', '2027-01-05', 12_000, true],
    ['11 日後の 20 % を超える', '2027-01-05', 12_001, false],
    ['同じ日', '2026-12-25', 10_000, false],
    ['前の日', '2026-12-24', 10_000, false],
    ['ずっと後でも、範囲の外', '2030-12-24', 100_001, false],
  ])('%s', (_, on, sen, expected) => {
    expect(follows(before, rate(on, sen))).toBe(expected);
  });
});

describe('その日のレート', () => {
  const rates = mergeRates(
    [rate('2026-12-25', 1), rate('2026-12-24', 2)],
    [rate('2026-12-29', 3), rate('2026-12-25', 4)],
  );

  it('日付の順にし、同じ日は後のほうを使う', () => {
    expect(rates.map(({ sen }) => sen)).toEqual([2, 4, 3]);
  });

  it('休みの日は前の営業日のもので、日付で分かる。前がないか、間が空きすぎていれば、ない', () => {
    expect(rateOn(rates, day('2026-12-25'))?.sen).toBe(4);
    expect(rateOn(rates, day('2026-12-28'))).toEqual(rate('2026-12-25', 4));
    expect(rateOn(rates, day('2026-12-23'))).toBeUndefined();
    expect(rateOn(rates, day('2027-01-08'))?.sen).toBe(3);
    expect(rateOn(rates, day('2027-01-09'))).toBeUndefined();
    expect(rateOn([], day('2027-01-09'))).toBeUndefined();
  });

  it('いまのレートは、どれだけ古くても、最後のもの', () => {
    expect(latestRate(rates, day('2028-01-01'))).toEqual(rate('2026-12-29', 3));
    expect(latestRate(rates, day('2026-12-28'))?.sen).toBe(4);
    expect(latestRate([], day('2028-01-01'))).toBeUndefined();
  });
});

describe('小さくする形', () => {
  it('元に戻る', () => {
    const rates = [
      rate('1999-12-30', 10_212),
      rate('1999-12-31', 10_212),
      rate('2000-01-05', 9_876),
    ];
    expect(packRates(rates)).toEqual({ from: '1999-12-30', steps: '10212 0 5:-336' });
    expect(unpackRates(packRates(rates))).toEqual(rates);
  });

  it.each([
    ['日付が違う', '1999-13-01', '10000'],
    ['空', '1999-01-04', ''],
    ['数でない', '1999-01-04', '10000 x'],
    ['空白が続く', '1999-01-04', '10000  1'],
    ['範囲の外になる', '1999-01-04', '10000 -9000'],
  ])('%s なら読まない', (_, from, steps) => {
    expect(unpackRates({ from, steps })).toBeUndefined();
  });
});
