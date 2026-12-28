// 消耗品の記録がもうあるときに、画面の部品と書き出しが壊れないこと (docs/supplies.md の S-1)。中身は架空のもの
import { addPurchase, type Conflict, parseProduct, type Product } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { usedKinds } from '../src/contexts/library/application/lists.ts';
import { applyInput, toInput } from '../src/contexts/library/application/product-input.ts';
import { showsAmount, sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import { exportedBy, personalOnly, text } from './support/library.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const parsed = parseProduct(
  JSON.stringify({
    ...{
      format: 1,
      kind: 'supply',
      name: '架空の洗剤',
      warranties: [],
      documents: [],
      editedAt: 1,
    },
    standard: { quantity: 1.5, unit: 'kg', later: 1 },
    purchases: [
      { id: ID, on: '2026-12-01', price: 1280, quantity: 1.5, unit: 'kg', shop: '架空商店' },
    ],
  }),
);
if (parsed.status !== 'editable') throw new Error(parsed.status);
const SUPPLY: Product = parsed.product;

it('編集の画面で保存しても、標準の量と買った記録が残る', () => {
  expect(applyInput(SUPPLY, { ...toInput(SUPPLY), name: '新しい名前' }, 2)).toEqual({
    ...SUPPLY,
    ...{ name: '新しい名前', editedAt: 2 },
  });
});

it('書き出しに、買った記録がそのまま入る', async () => {
  const items = [{ id: 'r1', product: SUPPLY }];
  const { files, csv } = await exportedBy(
    exportProducts(personalOnly(items), 1, () => {
      throw new Error('ファイルはない');
    }),
  );
  const json = [...files].find(([path]) => path.endsWith('products.json'))?.[1];
  expect(JSON.parse(text(json))).toEqual({ products: [{ ...SUPPLY, id: 'r1' }], missing: 0 });
  expect(csv).toContain('"消耗品","架空の洗剤"');
});

it('重なりの画面で、買った記録と標準の量を読める。金額は隠せる', () => {
  const mine = SUPPLY.purchases?.[0];
  const conflict: Conflict = { key: `purchase:${ID}`, item: 'purchase', mine, theirs: undefined };
  expect(sideText(conflict, 'mine')).toBe('2026年12月1日に買った\n1,280円\n1.5 kg\n架空商店');
  expect(sideText(conflict, 'theirs')).toBe('なし');
  expect(showsAmount(conflict)).toBe(true);
  expect(sideText(conflict, 'mine', {}, {}, true)).not.toContain('1,280');
  const standard: Conflict = {
    ...{ key: 'standard', item: 'standard', mine: SUPPLY.standard, theirs: { quantity: 2 } },
  };
  expect([sideText(standard, 'mine'), sideText(standard, 'theirs')]).toEqual(['1.5 kg', '2']);
});

it('エージェントが入れた項目の名前を出し、種類の絞り込みにも入る', () => {
  const unchecked = ['standard', `purchase:${ID}`];
  const agent = { name: 'お手伝い', at: 1, action: 'edited', unchecked } as const;
  expect(uncheckedText({ ...SUPPLY, agent })).toBe('標準の量、買った記録 1 つ');
  const items = [{ entry: { product: SUPPLY } }] as unknown as Parameters<typeof usedKinds>[0];
  expect(usedKinds(items)).toEqual(['supply']);
  const input = { id: ID.replace(/1/g, '2'), on: '2026-12-02', price: 1 };
  expect(addPurchase(SUPPLY, input as Parameters<typeof addPurchase>[1], 2)).toBeTypeOf('object');
});
