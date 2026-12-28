// 1 つ前の画面が、定期メンテと車両情報の入った記録を扱えること (docs/care.md)
import { expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-care.fixture.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { careIdOf, date, everything } from './test-support.ts';

it.each(['car', 'home'])('%s を 1 つ前の画面で直しても、足した項目が残る', (kind) => {
  const written = { ...everything, kind, future: { kept: true } };
  const read = parsePrevious(JSON.stringify(written));
  if (read.status !== 'editable') throw new Error('1 つ前の画面で読めない');
  const edited = { ...read.product, name: '新しい名前', note: '足した', editedAt: 2000 };
  expect(parsePrevious(JSON.stringify(edited)).status).toBe('editable');
  expect(parseProduct(JSON.stringify(edited))).toEqual({
    status: 'editable',
    product: { ...written, name: '新しい名前', note: '足した', editedAt: 2000 },
  });
});

it('範囲を外れた値・知らない値・知らない項目・多すぎる並びも、消えない', () => {
  const stuffed = {
    ...everything,
    care: Array.from({ length: 40 }, (_, index) => ({
      ...{ id: careIdOf(index), name: '長'.repeat(200), every: -1, unit: 'day', distance: 1e300 },
      later: true,
    })),
    careLog: Array.from({ length: 200 }, (_, index) => ({
      ...{ id: careIdOf(index), taskId: careIdOf(0), on: date('2026-10-01'), price: -5 },
      ...{ odometer: -3.5, shop: '長'.repeat(200), later: true },
    })),
    vehicle: { firstRegistered: '2026-12', fuel: 'hydrogen', tank: -1, later: { deep: [1] } },
    vehicleNumbers: { plate: '長'.repeat(100), later: 1 },
  };
  const read = parsePrevious(JSON.stringify(stuffed));
  if (read.status !== 'editable') throw new Error(read.status);
  expect(parseProduct(JSON.stringify(read.product))).toEqual({
    status: 'editable',
    product: stuffed,
  });
});

it('1 つ前の画面の直しと、いまの画面の記録が、どちらも残る', () => {
  const read = parsePrevious(JSON.stringify(everything));
  if (read.status !== 'editable') throw new Error(read.status);
  const theirs = parseProduct(JSON.stringify({ ...read.product, name: '相手', editedAt: 3000 }));
  if (theirs.status !== 'editable') throw new Error(theirs.status);
  const record = { id: careIdOf(13), taskId: careIdOf(2), on: date('2026-12-01') };
  const mine: Product = { ...everything, careLog: [...(everything.careLog ?? []), record] };
  expect(mergeProducts({ base: everything, mine, theirs: theirs.product })).toEqual({
    status: 'merged',
    product: { ...mine, name: '相手', editedAt: 3000 },
  });
});
