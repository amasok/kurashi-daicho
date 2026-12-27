// 1 つ前の画面が、いまの画面の書いた記録を扱えること
import { expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './previous-product.fixture.ts';
import { parseProduct, type Product } from './product.ts';
import { everything } from './test-support.ts';

it('足した項目のある記録を読め、名前を直しても、どの項目も残る', () => {
  const read = parsePrevious(JSON.stringify(everything));
  if (read.status !== 'editable') throw new Error('1 つ前の画面で読めない');
  const renamed = { ...read.product, name: '新しい名前', editedAt: 2000 };
  expect(parsePrevious(JSON.stringify(renamed)).status).toBe('editable');
  expect(parseProduct(JSON.stringify(renamed))).toEqual({
    status: 'editable',
    product: { ...everything, name: '新しい名前', editedAt: 2000 },
  });
});

it('知らない種類・動き・手放し方でも、同じに読める', () => {
  const later: Product = {
    ...everything,
    kind: 'pet',
    deadlines: everything.deadlines?.map((deadline) => ({ ...deadline, action: 'pause' })) ?? [],
    disposal: { how: 'donated' },
  };
  const json = JSON.stringify(later);
  expect(parsePrevious(json)).toEqual({ status: 'editable', product: later });
  expect(parseProduct(json)).toEqual({ status: 'editable', product: later });
});
