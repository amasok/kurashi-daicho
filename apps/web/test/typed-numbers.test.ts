// 数の欄の、後ろに付けてもよい印の読み方。値は架空のもの
import { expect, it } from 'vitest';
import { parseCount } from '../src/contexts/library/application/care-input.ts';
import {
  parseMoney,
  parsePayment,
  parsePercent,
  parsePrice,
  parseRate,
  parseUnitPrice,
  parseUsdRate,
} from '../src/contexts/library/application/price.ts';

it('後ろの印と、その前後の空白を外して読む', () => {
  for (const text of ['35.5', '35.5%', ' 35.5 % ', '３５．５　％', '35.5\n%']) {
    expect([text, parsePercent(text)]).toEqual([text, 35.5]);
  }
  for (const text of ['35.5%%', '%', '35.5円', '']) {
    expect([text, parsePercent(text)]).toEqual([text, undefined]);
  }
  expect(parseMoney('¥ 1,200.5 円', 'jpy')).toBe(1200.5);
  expect(parseMoney('$ 12.5 ドル', 'usd')).toBe(12.5);
  expect(parsePayment('12.5 ドル', 'usd')).toBe(12.5);
  expect(parseCount('1,200 km', 9999)).toBe(1200);
  expect(parseCount('2 週間', 99, 'week')).toBe(2);
  expect(parseCount('3 か月', 99, 'month')).toBe(3);
});

it('とても長い空白を貼り付けても、固まらない', () => {
  const text = `1${' '.repeat(200_000)}x`;
  const readers: Readonly<Record<string, (text: string) => unknown>> = {
    ...{ parsePercent, parsePrice, parseRate, parseUnitPrice, parseUsdRate, parsePayment },
    usd: (each) => parsePayment(each, 'usd'),
    km: (each) => parseCount(each, 9),
    week: (each) => parseCount(each, 9, 'week'),
    month: (each) => parseCount(each, 9, 'month'),
  };
  for (const [name, read] of Object.entries(readers)) {
    const startedAt = performance.now();
    expect([name, read(text)]).toEqual([name, undefined]);
    // 長さの 2 乗の時間がかかると、何秒も止まる
    expect([name, performance.now() - startedAt < 1000]).toEqual([name, true]);
  }
});
