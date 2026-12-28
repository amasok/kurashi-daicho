// 消耗品の道具ができるまで、エージェントに種類を見せず、もうある記録では壊れないこと (docs/supplies.md の S-1)
import { expect, it } from 'vitest';
import { addProduct, Agent, connect, current, openRecord, setUp } from './support/mcp.ts';

const SUPPLY = {
  ...{ kind: 'supply', name: '架空の洗剤', standard: { quantity: 1.5, unit: 'kg' } },
  purchases: [
    { id: crypto.randomUUID(), on: '2026-12-01', price: 1280, quantity: 1.5, unit: 'kg' },
  ],
};

it('道具の説明と引数に、消耗品が出ない。渡しても断る', async () => {
  const { server, browser, account } = await setUp();
  const agent = new Agent(server, (await connect(browser, account)).text);
  const list = await (await agent.send(...current('tools/list'))).text();
  expect(list).toContain('contract');
  expect(list).not.toContain('supply');
  const refused = await agent.result('add_product', { name: '架空の洗剤', kind: 'supply' });
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused)).not.toContain('supply');
  const unsupported = await agent.result('add_product', {
    name: '契約',
    kind: 'contract',
    maker: 'x',
  });
  expect(JSON.stringify(unsupported)).toContain('note は product・car・home・contract、');
});

it('もうある消耗品は、探す・読む・直すことができ、買った記録が残る', async () => {
  const { server, browser, account, library } = await setUp();
  const agent = new Agent(server, (await connect(browser, account)).text);
  const id = await addProduct(library, account, SUPPLY);
  expect((await agent.read('find_products')).products).toMatchObject([{ id, kind: 'supply' }]);
  await agent.read('get_product', { id });
  const edited = await agent.result('update_product', { id, version: 1, note: '詰め替え用' });
  expect(edited.isError).toBe(false);
  expect(await openRecord(account, id)).toMatchObject({ ...SUPPLY, note: '詰め替え用' });
});
