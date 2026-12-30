// 数の欄の読み書きを、性質で確かめる
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import * as price from '../src/contexts/library/application/price.ts';
import { group, regroup, ungroup } from '../src/contexts/library/ui/number-text.ts';

const typed = fc.stringMatching(/^[0-9,.，．０５９ ¥￥$円%％+eE\\\u3000kmドル-]{0,14}$/);

it('カンマを付けても外しても、読んだ額は変わらない', async () => {
  await fc.assert(
    fc.property(typed, (text) => {
      expect(ungroup(group(text))).toBe(ungroup(text));
      expect(group(group(text))).toBe(group(text));
      for (const parse of [price.parsePrice, price.parseUnitPrice, price.parsePayment]) {
        const value = parse(text);
        if (value === undefined) continue;
        expect(value).toBeGreaterThanOrEqual(0);
        expect(parse(group(text))).toBe(value);
        expect(parse(ungroup(text))).toBe(value);
      }
    }),
  );
});

it('カンマは、後ろから 3 桁ごとに入る', async () => {
  await fc.assert(
    fc.property(fc.maxSafeNat(), fc.constantFrom('', '.', '.05', '円', 'km'), (value, after) => {
      expect(group(`${String(value)}${after}`)).toBe(`${value.toLocaleString('en-US')}${after}`);
    }),
  );
});

it('打った後のカーソルは、いつも文字の中にある', async () => {
  await fc.assert(
    fc.property(typed, typed, fc.nat({ max: 14 }), (text, shown, at) => {
      const result = regroup({ text, caret: Math.min(at, text.length) }, shown);
      expect(result.caret).toBeGreaterThanOrEqual(0);
      expect(result.caret).toBeLessThanOrEqual(result.text.length);
    }),
  );
});

it('見せる文字にした額と率は、読み直すと元に戻る', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 99_999_999_900 }), (cents) => {
      expect(price.parsePayment(price.paymentText(cents / 100), 'usd')).toBe(cents / 100);
    }),
  );
  await fc.assert(
    fc.property(fc.integer({ min: 2000, max: 100_000 }), (sen) => {
      expect(price.parseUsdRate(price.usdRateText(sen))).toBe(sen);
    }),
  );
  await fc.assert(
    fc.property(fc.integer({ min: 0, max: 20_000 }), (rate) => {
      expect(price.parseRate(price.rateText(rate))).toBe(rate);
    }),
  );
});
