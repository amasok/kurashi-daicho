// 1 つ前の画面が、消耗品の記録を扱えること
import { expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-supplies.fixture.ts';
import { parseProduct } from './product.ts';
import { supply } from './test-support.ts';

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
