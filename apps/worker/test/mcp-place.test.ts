// エージェントが、製品の設置場所を渡す・読む・探す。製品も場所も架空のもの
import { expect, it } from 'vitest';
import { count } from './support/client.ts';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

interface Result {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly product: { readonly id: string; readonly version: number; readonly place?: string };
}

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return { ...made, remover };
}

it('足すときに渡すと、詳しくにも一覧にも出て、探せる', async () => {
  const { account, agent } = await setUp();
  const { added, product } = await agent.read<Result>('add_product', {
    ...{ name: '架空の冷蔵庫', place: ' 2 階の\nキッチン ' },
  });
  expect(added).toBe(true);
  expect(product.place).toBe('2 階の キッチン');
  const { id } = product;
  const record = await openRecord(account, id);
  expect(record.place).toBe('2 階の キッチン');
  expect(record.agent?.unchecked).toContain('place');
  expect(await agent.read('get_product', { id })).toMatchObject({ place: '2 階の キッチン' });
  const found = await agent.read('find_products', { query: 'きっちん' });
  expect(found.products).toMatchObject([{ id, place: '2 階の キッチン' }]);
});

it('直せる。空にするには「削除」の許可が要る', async () => {
  const { account, library, agent, remover } = await setUp();
  const id = await addProduct(library, account);
  expect(
    await agent.read<Result>('update_product', { id, version: 1, place: '寝室' }),
  ).toMatchObject({ updated: true, product: { version: 2, place: '寝室' } });
  const emptied = { id, version: 2, place: null };
  expect((await agent.result('update_product', emptied)).isError).toBe(true);
  expect(await remover.read<Result>('update_product', emptied)).toMatchObject({ updated: true });
  expect(await openRecord(account, id)).not.toHaveProperty('place');
});

it('場所が同じだけでは、似たものとみなさない', async () => {
  const { account, library, agent } = await setUp();
  await addProduct(library, account, { place: 'キッチン' });
  const input = { name: '架空の冷蔵庫', place: 'キッチン' };
  expect((await agent.read<Result>('add_product', input)).added).toBe(true);
});

it('製品のほかの種類と、決まりに合わない値は断る', async () => {
  const { account, library, agent } = await setUp();
  for (const kind of ['car', 'home', 'contract', 'supply']) {
    const { isError, text } = await agent.result('add_product', { kind, name: 'a', place: '庭' });
    expect([kind, isError, text]).toEqual([
      kind,
      true,
      expect.stringContaining('place は product'),
    ]);
  }
  for (const place of ['', '\u200B', 'あ'.repeat(101), 1]) {
    const { isError, text } = await agent.result('add_product', { name: 'a', place });
    expect([isError, text]).toEqual([true, expect.stringContaining('place は 1 文字以上')]);
  }
  const car = await addProduct(library, account, { kind: 'car' });
  const { isError } = await agent.result('update_product', { id: car, version: 1, place: '庭' });
  expect(isError).toBe(true);
  expect(await count('products')).toBe(1);
});
