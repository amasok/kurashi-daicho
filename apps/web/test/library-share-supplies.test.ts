// 「買うものを送る」の文の組み立て (docs/supplies.md)。中身は架空のもの
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listSoon } from '../src/contexts/library/application/lists.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { namesToBuy, shareText } from '../src/contexts/library/ui/share-supplies.tsx';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const uuid = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const entry = (product: Product, id = product.name): ProductEntry => ({
  ...{ id, vaultId: '架空の保管庫', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
/** 30 日ごとに買う、`lastOn` に買ったもの */
const supply = (name: string, lastOn: string, part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'supply', name, warranties: [], documents: [], editedAt: 1 },
  purchases: [
    {
      id: uuid(1),
      on: day('2026-10-30'),
      price: 98765,
      quantity: 2,
      unit: 'kg',
      shop: 'みどり薬局',
    },
    { id: uuid(2), on: day(lastOn), price: 98765, quantity: 2, unit: 'kg', note: '特売の日' },
  ],
  ...part,
});
const car: Product = {
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  care: [{ id: '000000000001', name: '洗車', every: 1, unit: 'month' }],
  careLog: [{ id: '000000000011', taskId: '000000000001', on: day('2026-11-20') }],
};
const textOf = (...products: Product[]) =>
  shareText(
    namesToBuy(
      listSoon(
        products.map((product, index) => entry(product, String(index))),
        TODAY,
      ),
    ),
  );

describe('買うものを送る文', () => {
  it('近い順に、呼び名だけを 1 行に 1 つ。メンテも、金額も、店も、リンクも入れない', () => {
    const rows = [
      supply('ほしぞら洗剤', '2026-11-30'),
      car,
      supply('みなもの柔軟剤 詰め替え 1.5kg', '2026-11-28', {
        nickname: '柔軟剤',
        note: '架空の覚え書き',
        links: [{ id: uuid(3), type: 'other', name: '店', url: 'https://example.com/' }],
      }),
    ];
    expect(
      listSoon(
        rows.map((product) => entry(product)),
        TODAY,
      ).some(({ task }) => task),
    ).toBe(true);
    expect(textOf(...rows)).toBe('柔軟剤\nほしぞら洗剤');
  });

  it.each(['架空の\n洗剤', '架空の\r\n 洗剤', ' 架空の\u2028洗剤\n', '架空の\u202e\t洗剤\u0085'])(
    '改行などがあっても、1 つの品は 1 行 (%j)',
    (nickname) => {
      expect(textOf(supply('洗剤', '2026-11-28', { nickname }))).toBe('架空の 洗剤');
    },
  );

  it('同じ呼び名は、1 行にした後で比べて、1 つにまとめる', () => {
    expect(
      textOf(
        supply('洗剤', '2026-11-28'),
        supply('別の洗剤', '2026-11-29', { nickname: '洗剤\n' }),
        supply('せっけん', '2026-11-30'),
      ),
    ).toBe('洗剤\nせっけん');
  });

  it('メンテだけなら、送るものはない', () => {
    expect(textOf(car)).toBe('');
  });
});
