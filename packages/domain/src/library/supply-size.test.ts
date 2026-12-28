// 消耗品の記録が、数の上限まで埋まり、確かめていない印が全部に付いても 31 KiB に収まること
// (docs/supplies.md の「大きさ」)。値は架空のもの
import { expect, it } from 'vitest';
import { addedByAgent } from './agent-mark.ts';
import {
  MAX_LIVE_RECORD_BYTES,
  MAX_NOTE_LENGTH,
  MAX_PURCHASES,
  MAX_STOCKS,
  parseProduct,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { addPurchase } from './purchases.ts';
import { addStock } from './stocks.ts';
import { careIdOf, date, file, id } from './test-support.ts';

const listOf = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const on = date('2026-12-28');

const filled = (note: number, shop: number): Product =>
  addedByAgent(
    {
      ...{ format: 1, kind: 'supply', name: '長'.repeat(10), nickname: '長'.repeat(8) },
      ...{ note: '長'.repeat(note), standard: { quantity: 1.5, unit: 'kg' }, editedAt: 0 },
      warranties: [],
      documents: [{ id: id(1), type: 'other', name: '写真', files: [{ ...file, type: 'jpeg' }] }],
      picture: { documentId: id(1), thumbnail: 'A'.repeat(5462) },
      purchases: listOf(MAX_PURCHASES, (index) => ({
        ...{ id: id(index), on, price: 1280, quantity: 1.5, unit: 'kg', shop: '長'.repeat(shop) },
      })),
      stocks: listOf(MAX_STOCKS, (index) => ({
        ...{ id: careIdOf(index), on, quantity: 1.5, unit: 'kg' },
        // 「そのまま」にできるのは、いちばん新しい在庫だけなので、全部に付くことは少ない
        ...(index % 2 === 0 && { extra: 1 }),
      })),
    },
    'お手伝い',
    1_790_000_000_000,
    // 共有の保管庫では、だれのエージェントかも入る
    id(1),
  );

it.each([
  [MAX_NOTE_LENGTH, 7],
  [1700, 10],
])('メモ %i 文字、店 %i 文字なら、上限まで埋まっても収まり、さらに足せる', (note, shop) => {
  const product = filled(note, shop);
  expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
  expect(sealedBytes(product)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  const input = { on, quantity: 1.5, unit: 'kg' };
  expect(typeof addStock(product, { ...input, id: careIdOf(900) }, 1)).toBe('object');
  const purchase = { ...input, id: id(900), price: 1280, shop: '長'.repeat(shop) };
  expect(typeof addPurchase(product, purchase, 1)).toBe('object');
});

it('それより長ければ、いまの記録を変えずに断る', () => {
  const product = { ...filled(MAX_NOTE_LENGTH, 10), stocks: [] };
  const large = { ...product, name: '長'.repeat(100) };
  const input = { id: careIdOf(900), on, quantity: 1.5, unit: 'kg' };
  expect(addStock(large, input, 1)).toBe('too-large');
});
