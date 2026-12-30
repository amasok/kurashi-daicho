import { expect, it } from 'vitest';
import { accepts } from '../test-support.ts';
import { ratesResponseSchema } from './index.ts';

it('暦にない日と、ドル円ではありえない値は、応答ごと断る', () => {
  const page = (...usd: unknown[]) => ({ usd });
  expect(accepts(ratesResponseSchema, page())).toBe(true);
  expect(accepts(ratesResponseSchema, page(['2026-01-05', 15_012]))).toBe(true);
  for (const broken of [
    ['2026-02-30', 15_012],
    ['2026-01-05', 0],
    ['2026-01-05', 150.12],
    ['2026-01-05', '15012'],
    ['2026-01-05'],
  ]) {
    expect(accepts(ratesResponseSchema, page(['2026-01-05', 15_012], broken))).toBe(false);
  }
});

it('後のサーバーが項目を足しても読める', () => {
  expect(ratesResponseSchema.parse({ usd: [], eur: [] })).toEqual({ usd: [] });
});
