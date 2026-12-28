// もうある消耗品の記録 (知らない項目や、上限いっぱいのもの) で、エージェントの道具が壊れないこと。中身は架空のもの
import { expect, it } from 'vitest';
import { addProduct, Agent, connect, current, openRecord, setUp } from './support/mcp.ts';

const purchases = Array.from({ length: 100 }, () => ({
  id: crypto.randomUUID(),
  on: '2026-10-01',
  price: 1280,
  quantity: 1.5,
  unit: 'kg',
}));
const SUPPLY = {
  ...{ kind: 'supply', name: '架空の洗剤', standard: { quantity: 1.5, unit: 'kg', later: 1 } },
  purchases,
  future: { kept: true },
};

it('どの道具の説明にも、引数の形にも、supply と消耗品が出ない', async () => {
  const { server, browser, account } = await setUp();
  for (const permissions of [{ canAdd: false }, { canDelete: true }]) {
    const made = await connect(browser, account, permissions);
    const agent = new Agent(server, made.text);
    const list = await (await agent.send(...current('tools/list'))).text();
    expect(list).not.toMatch(/supply|消耗品|purchases|record_purchase|standard"/);
  }
});

it('find・get・add・update・delete が動き、買った記録と知らない項目が残る', async () => {
  const { server, browser, account, library } = await setUp();
  const made = await connect(browser, account, { canDelete: true });
  const agent = new Agent(server, made.text);
  const id = await addProduct(library, account, SUPPLY);
  expect((await agent.read('find_products')).products).toHaveLength(1);
  expect((await agent.read('find_products', { query: '消耗品' })).products).toHaveLength(1);
  expect((await agent.result('find_products', { kind: 'supply' })).isError).toBe(true);
  expect((await agent.result('get_product', { id })).isError).toBe(false);
  // 同じ名前を足そうとすると、書かずに似たものを返す
  const similar = await agent.result('add_product', { name: '架空の洗剤' });
  expect(similar.text).toContain(id);

  for (const change of [
    { maker: '架空' },
    { payments: [{ name: '定期便', amount: 1, every: 1 }] },
  ]) {
    const refused = await agent.result('update_product', { id, version: 1, ...change });
    expect(refused.isError).toBe(true);
  }
  const edited = await agent.result('update_product', { id, version: 1, nickname: '洗濯用' });
  expect(edited.isError).toBe(false);
  expect(await openRecord(account, id)).toMatchObject({ ...SUPPLY, nickname: '洗濯用' });
  const deleted = await agent.result('delete_product', { id, version: 2, name: '架空の洗剤' });
  expect(deleted.isError).toBe(false);
  expect(await openRecord(account, id)).toMatchObject(SUPPLY);
});
