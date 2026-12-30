// 為替レートを詰めて戻す往復を、性質で確かめる
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays, parseCalendarDate } from '../library/index.ts';
import { packRates, unpackRates } from './packed.ts';

const START = parseCalendarDate('1999-01-04');

it('レートは、詰めて戻すと同じになる', async () => {
  const steps = fc.array(
    fc.record({
      gap: fc.integer({ min: 1, max: 999 }),
      sen: fc.integer({ min: 2000, max: 100_000 }),
    }),
    { minLength: 1, maxLength: 30 },
  );
  await fc.assert(
    fc.property(fc.nat({ max: 20_000 }), steps, (days, found) => {
      if (!START) return expect.fail('日付を読めない');
      let on = addDays(START, days);
      const rates = found.map(({ gap, sen }) => ({ on: (on = addDays(on, gap)), sen }));
      expect(unpackRates(packRates(rates))).toEqual(rates);
    }),
  );
});
