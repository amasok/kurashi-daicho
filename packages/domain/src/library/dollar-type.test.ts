import { expect, it } from 'vitest';
import { canChangeType, type Product, withAsset } from './index.ts';

it('まとめた売買だけのドル建ても、替えられるかの答えと、替えた結果が合う', () => {
  const product = {
    ...{ format: 2, kind: 'asset', name: 'あおぞら海外', warranties: [], documents: [] },
    ...{ editedAt: 1, asset: { type: 'stock-foreign', currency: 'usd' } },
    lots: [{ id: '000000000001', quantity: 10 }],
    tradeSums: [
      {
        ...{ id: '000000000101', lotId: '000000000001', kind: 'buy', count: 1, quantity: '10000' },
        ...{ from: '2026-01-05', to: '2026-01-05', amount: '100' },
      },
    ],
  } as unknown as Product;
  expect(canChangeType(product, 'stock-jp')).toBe(false);
  expect(withAsset(product, { type: 'stock-jp' }, 1)).toBe('invalid');
  expect(canChangeType(product, 'etf')).toBe(true);
});
