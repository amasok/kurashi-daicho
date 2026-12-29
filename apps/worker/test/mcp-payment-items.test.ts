// エージェントが、支払いの内訳を渡す・読む・探す・直す。名前は架空のもの。テストの今日は 2026-12-26
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { count } from './support/client.ts';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

interface Item {
  readonly id: string;
  readonly name: string;
  readonly amount?: number;
}
interface Written {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly product: {
    readonly id: string;
    readonly version: number;
    readonly payments: readonly { readonly id: string; readonly items?: readonly Item[] }[];
  };
}

const P1 = '00000000-0000-4000-8000-000000000011';
const [I1, I2] = ['000000000001', '000000000002'];
const CLUB = {
  ...{ kind: 'contract', name: '架空のスポーツクラブ' },
  payments: [
    {
      ...{ id: P1, name: '月額' },
      items: [
        { id: I1, name: '水泳教室', amount: 6000, x: 1 },
        { id: I2, name: '追加\u200Bプラン' },
      ],
    },
  ],
  history: [
    {
      ...{ id: '00000000-0000-4000-8000-000000000021', on: '2026-01-31' },
      ...{ paymentId: P1, amount: 9000, every: 1 },
    },
  ],
};

/** `editor` は「追加」だけ、`remover` は「追加」と「削除」 */
async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library, agent } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, CLUB);
  const change = (who: Agent, version: number, items: readonly object[], fields: object = {}) =>
    who.read<Written>('update_product', { id, version, payments: [{ id: P1, items, ...fields }] });
  const refusal = async (who: Agent, version: number, items: readonly object[]) => {
    const { isError, text } = await who.result('update_product', {
      ...{ id, version, payments: [{ id: P1, items }] },
    });
    return isError ? text : undefined;
  };
  const itemsNow = async () => (await openRecord(account, id)).payments?.[0]?.items;
  return { ...made, editor: agent, remover, id, change, refusal, itemsNow };
}
const stored = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

it('足すときに渡すと、入れた順で読めて、探せる。合計にも記録にも足さず、送り直しても増えない', async () => {
  const { account, editor } = await setUpAgent().then((made) => ({ ...made, editor: made.agent }));
  const items = [{ name: '習い事', amount: 0 }, { name: '保険' }];
  const { product } = await editor.read<Written>('add_product', {
    ...{ kind: 'contract', name: '架空の会' },
    payments: [{ name: '会費', amount: 3000, every: 1, items }],
  });
  expect(product.payments).toMatchObject([{ name: '会費', amount: 3000, items }]);
  const record = await openRecord(account, product.id);
  expect(record.payments?.[0]?.items).toEqual([
    { id: expect.stringMatching(/^[0-9a-f]{12}$/) as string, ...items[0] },
    { id: expect.stringMatching(/^[0-9a-f]{12}$/) as string, ...items[1] },
  ]);
  expect(record.history).toHaveLength(1);
  expect(record.agent?.unchecked).toContain(`payment:${record.payments?.[0]?.id ?? ''}`);
  const { products } = await editor.read('find_products', { query: '習い事' });
  expect(products).toMatchObject([
    { id: product.id, payments: [{ name: '会費', amount: 3000, every: 1 }] },
  ]);
  expect(products[0]).not.toHaveProperty(['payments', 0, 'items']);
  const again = { payments: [{ name: '会費', amount: 3000, every: 1, items }] };
  const input = { id: product.id, version: product.version, ...again };
  expect((await editor.read<Written>('update_product', input)).updated).toBe(false);
  // 内訳の違うものは、別の支払い
  const other = [{ ...items[0], amount: 1 }, items[1]];
  const added = await editor.read<Written>('update_product', {
    ...{ ...input, payments: [{ ...again.payments[0], items: other }] },
  });
  expect(added.product.payments).toHaveLength(2);
});

it('「追加」だけで、足す・名前と金額を直す・並べ替えることができ、知らない項目と見えない文字は残る', async () => {
  const { editor, change, itemsNow } = await setUp();
  const read = await change(editor, 1, [
    { name: '追加プラン', amount: 1500 },
    { id: I1, name: '水泳', amount: 6500 },
    { name: 'ロッカー' },
  ]);
  expect(read.updated).toBe(true);
  const items = await itemsNow();
  expect(items).toEqual([
    { id: I2, name: '追加\u200Bプラン', amount: 1500 },
    { id: I1, name: '水泳', amount: 6500, x: 1 },
    { id: expect.any(String) as string, name: 'ロッカー' },
  ]);
  expect(read.product.payments[0]?.items?.[0]).toEqual({
    ...{ id: I2, name: '追加プラン', amount: 1500 },
  });
  // 返したものをそのまま送り直しても、変わらない
  const same = await change(editor, 2, read.product.payments[0]?.items ?? []);
  expect(same.updated).toBe(false);
  // 内訳を渡さなければ、名前や金額を直しても残る
  const { product } = await editor.read<Written>('update_product', {
    ...{ id: read.product.id, version: 2, payments: [{ id: P1, name: '会費', amount: 9900 }] },
  });
  expect(product.payments[0]?.items).toHaveLength(3);
  expect(await itemsNow()).toEqual(items);
});

it('前からある内訳か、その金額がなくなるなら、「削除」の許可が要る', async () => {
  const { editor, remover, change, refusal, itemsNow } = await setUp();
  const before = await stored();
  const [swim, plan] = [
    { id: I1, name: '水泳教室', amount: 6000 },
    { id: I2, name: '追加プラン' },
  ];
  for (const items of [
    [],
    [swim],
    [plan],
    [{ id: I1, name: '水泳教室' }, plan],
    [{ name: '別の名前', amount: 6000 }, plan],
    [{ ...swim }, { name: '水泳教室', amount: 1 }],
  ]) {
    expect([items, await refusal(editor, 1, items)]).toEqual([
      items,
      expect.stringContaining('「削除」の許可がありません'),
    ]);
  }
  expect(await stored()).toBe(before);
  expect((await change(remover, 1, [plan])).updated).toBe(true);
  expect(await itemsNow()).toEqual([{ id: I2, name: '追加\u200Bプラン' }]);
  const cleared = await change(remover, 2, []);
  expect(cleared.product.payments[0]).not.toHaveProperty('items');
  expect(await itemsNow()).toBeUndefined();
  // もう空なら、「追加」だけでも「変わりなし」になる
  expect((await change(editor, 3, [])).updated).toBe(false);
});

it('版が違えば、断る前に、いまの中身を返す', async () => {
  const { editor, change, remover } = await setUp();
  await change(remover, 1, [{ id: I1, name: '水泳教室', amount: 7000 }]);
  const late = await change(editor, 1, []);
  expect(late.updated).toBe(false);
  expect(late.product).toMatchObject({ version: 2, payments: [{ items: [{ amount: 7000 }] }] });
});

it('決まりに合わない値と、ない id と、重なった id は、書かずに断る', async () => {
  const { editor, remover, refusal } = await setUp();
  const before = await stored();
  for (const [items, expected] of [
    [Array(11).fill({ name: 'ひみつ' }), '10 個'],
    [[{ name: '' }], 'items の name'],
    [[{ name: '\u200B' }], 'items の name'],
    [[{ name: 'ひ'.repeat(41) }], 'items の name'],
    [[{ name: 'ひみつ', amount: -1 }], 'items の amount'],
    [[{ name: 'ひみつ', amount: 1.5 }], 'items の amount'],
    [[{ name: 'ひみつ', amount: 1_000_000_000 }], 'items の amount'],
    [[{ name: 'ひみつ', every: 1 }], 'name・amount だけ'],
    [[{ id: '../x', name: 'ひみつ' }], 'name・amount だけ'],
    [[{ amount: 1 }], 'items の name'],
    [
      [
        { id: I1, name: 'a' },
        { id: I1, name: 'b' },
      ],
      '同じ id',
    ],
    [[{ id: '00000000000f', name: 'ひみつ' }], 'この製品にない id'],
  ] as const) {
    const text = await refusal(remover, 1, items);
    expect([items, text]).toEqual([items, expect.stringContaining(expected)]);
    expect(text).not.toMatch(/ひみつ|Invalid|undefined/);
  }
  const added = { name: 'a', amount: 1, every: 1, items: [{ id: I1, name: 'b' }] };
  expect((await editor.result('add_product', { name: 'x', payments: [added] })).isError).toBe(true);
  expect(await stored()).toBe(before);
  expect(await count('products')).toBe(1);
});
