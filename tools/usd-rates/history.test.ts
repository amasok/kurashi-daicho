import { readFileSync } from 'node:fs';
import { type PackedRates, unpackRates } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { readHistory } from './history.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('ECB の表を読む', () => {
  const csv = (...rows: string[]) => ['Date,USD,CYP,JPY,', ...rows].join('\n');

  it('新しい順の表を、古い順のドル円にする', () => {
    expect(readHistory(csv('1999-01-05,1.25,N/A,125,', '1999-01-04,1.25,0.5,126,'))).toEqual([
      { on: '1999-01-04', sen: 10_080 },
      { on: '1999-01-05', sen: 10_000 },
    ]);
  });

  it.each([
    ['初めの日がない', csv('1999-01-05,1.25,0.5,125,')],
    ['通貨がない', 'Date,USD\n1999-01-04,1.2'],
    ['値がない', csv('1999-01-05,N/A,0.5,125,', '1999-01-04,1.25,0.5,126,')],
    ['日付が違う', csv('1999-02-30,1.25,0.5,125,', '1999-01-04,1.25,0.5,126,')],
    ['離れすぎている', csv('1999-01-05,1.25,0.5,250,', '1999-01-04,1.25,0.5,126,')],
  ])('%s なら、作らない', (_, text) => {
    expect(() => readHistory(text)).toThrow();
  });
});

describe('画面に付けた分', () => {
  const packed = read('apps/web/src/contexts/rates/infrastructure/usd-history.json');
  const rates = unpackRates(JSON.parse(packed) as PackedRates) ?? [];

  it('1999 年から途切れず、端末に置いても重くない', () => {
    expect(rates[0]).toEqual({ on: '1999-01-04', sen: 11_344 });
    expect(rates.length).toBeGreaterThanOrEqual(7167);
    expect(packed.length).toBeLessThan(40_000);
  });

  it('サーバーの表のはじめの 1 行は、同じ日の値と同じ', () => {
    const migration = read('apps/worker/migrations/0023_usd_rates.sql');
    const [, on, sen] = /VALUES \('([-\d]+)', (\d+)\)/.exec(migration) ?? [];
    expect(rates).toContainEqual({ on, sen: Number(sen) });
  });
});
