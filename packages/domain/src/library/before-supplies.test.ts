// 1 つ前の画面が、消耗品の記録を扱えること
import { expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-supplies.fixture.ts';
import { parseProduct } from './product.ts';
import { date, id, supply } from './test-support.ts';

it('消耗品を製品として開いて直しても、種類・標準の量・買った記録が残る', () => {
  const read = parsePrevious(JSON.stringify(supply));
  if (read.status !== 'editable') throw new Error('1 つ前の画面で読めない');
  const edited = { ...read.product, name: '新しい名前', note: '足した', editedAt: 2000 };
  expect(parsePrevious(JSON.stringify(edited)).status).toBe('editable');
  expect(parseProduct(JSON.stringify(edited))).toEqual({
    status: 'editable',
    product: { ...supply, name: '新しい名前', note: '足した', editedAt: 2000 },
  });
});

it('範囲を外れた値と知らない項目があり、製品の項目を足されても、消えない', () => {
  const stuffed = {
    ...supply,
    standard: { quantity: -1, unit: '単位'.repeat(20), later: { deep: [1] } },
    purchases: Array.from({ length: 150 }, (_, index) => ({
      ...{ id: id(index), on: date('2026-10-01'), price: -5, quantity: 1e300 },
      ...{ shop: '長'.repeat(200), later: true },
    })),
    future: { kept: true },
  };
  const read = parsePrevious(JSON.stringify(stuffed));
  if (read.status !== 'editable') throw new Error(read.status);
  const added = {
    ...{ purchasedOn: date('2026-12-28'), price: 100, maker: '架空' },
    warranties: [{ id: id(7), type: 'maker', months: 12 }],
    payments: [{ id: id(8), name: '架空の定期便' }],
  };
  expect(parseProduct(JSON.stringify({ ...read.product, ...added }))).toEqual({
    status: 'editable',
    product: { ...stuffed, ...added },
  });
});
