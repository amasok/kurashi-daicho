// 「買った」と直す画面に、はじめから入れておく量と単位 (docs/supplies.md の「画面」)。中身は架空のもの
import {
  addPurchase,
  type CalendarDate,
  type Product,
  replacePurchase,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  boughtFields,
  purchaseFields,
  purchaseMistake,
  toPurchaseInput,
  withoutLeftUnit,
} from '../src/contexts/library/application/supply-input.ts';

const TODAY = '2026-12-27' as CalendarDate;
const uuid = '00000001-2222-4222-8222-222222222222';
const bought = (part: object = {}) => ({
  ...{ id: uuid, on: '2026-12-01' as CalendarDate, price: 1280, quantity: 1.5, unit: 'kg' },
  ...part,
});
const supply = (part: object = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const fieldsOf = (product: Product, part: object = {}) => ({
  ...boughtFields(product, TODAY),
  price: '100',
  ...part,
});

describe('量を空にする', () => {
  it('「買った」で量だけを空にすると、画面の説明どおり標準の量で記録できる', () => {
    const product = supply({ standard: { quantity: 1.5, unit: 'kg' } });
    // 単位の欄には、標準の単位が入ったまま
    const start = fieldsOf(product);
    const left = { ...start, quantity: '' };
    expect(left.unit).toBe('kg');
    const input = toPurchaseInput(uuid, withoutLeftUnit(left, start), TODAY);
    if (!input) throw new Error('断られた');
    expect(addPurchase(product, input, 2)).toMatchObject({
      purchases: [{ quantity: 1.5, unit: 'kg' }],
    });
    // 単位を書き換えていれば、量を求める
    const changed = withoutLeftUnit({ ...left, unit: 'g' }, start);
    expect(purchaseMistake(changed, TODAY)).toBe('unit');
  });

  it('直すときに量だけを空にすると、画面の説明どおり量のない記録になる', () => {
    const seen = bought();
    const start = purchaseFields(seen);
    const input = toPurchaseInput(
      uuid,
      withoutLeftUnit({ ...start, quantity: '' }, start),
      TODAY,
      seen,
    );
    if (!input) throw new Error('断られた');
    const replaced = replacePurchase(supply({ purchases: [seen] }), input, 2);
    expect(replaced).toMatchObject({ purchases: [{ price: 1280 }] });
    expect(JSON.stringify(replaced)).not.toMatch(/quantity|unit/);
  });
});

describe('入れておいた値は、そのまま記録できる', () => {
  it('標準の単位が上限より長くても、何も直さずに記録できる', () => {
    const product = supply({ standard: { quantity: 1, unit: 'あ'.repeat(11) } });
    expect(purchaseMistake(fieldsOf(product), TODAY)).toBeNull();
  });

  it('前の量が範囲を外れていても、何も直さずに記録できる', () => {
    const product = supply({ purchases: [bought({ quantity: 2_000_000, unit: 'mg' })] });
    expect(purchaseMistake(fieldsOf(product), TODAY)).toBeNull();
  });
});
