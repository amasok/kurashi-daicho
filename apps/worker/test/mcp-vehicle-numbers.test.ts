// ナンバーと車台番号を、エージェントに出さず、消しもしない (docs/care.md)。中身は架空のもの
import { expect, it } from 'vitest';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';

const PLATE = '架空 300 あ 98-76';
const CHASSIS = 'ZZZ99-7654321';
const vehicleNumbers = { plate: PLATE, chassis: CHASSIS, later: 'QQ-LATER' };
const SECRET = /98-76|ZZZ99|7654321|QQ-LATER|vehicleNumbers|plate|chassis/;
const car = {
  ...{ kind: 'car', name: '架空の車', vehicleNumbers },
  ...{ vehicle: { color: '白' }, care: [{ id: '000000000001', name: '洗車' }] },
};

async function start(fields: object = {}) {
  const { server, browser, account, library } = await setUp();
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, { ...car, ...fields });
  return { server, agent, account, library, id };
}

it('読む・探す・直す・消すのどの答えにも、番号が出ない', async () => {
  const { agent, id } = await start();
  const answers = [
    await agent.result('get_product', { id }),
    await agent.result('find_products', {}),
    await agent.result('update_product', { id, version: 1, maker: '架空社' }),
    // 版が古いと、いまの中身を返す
    await agent.result('update_product', { id, version: 1, maker: '別の社' }),
    await agent.result('update_product', { id, version: 2, maker: '架空社' }),
    await agent.result('add_product', { name: '架空の車', kind: 'car' }),
    await agent.result('delete_product', { id, version: 2, name: '架空の車' }),
  ];
  for (const { text } of answers) expect(text).not.toMatch(SECRET);
  expect(answers[2]?.isError).toBe(false);
});

it('番号で探しても、当たらない', async () => {
  const { agent } = await start();
  for (const query of [PLATE, '98-76', CHASSIS, '7654321', 'QQ']) {
    expect((await agent.read('find_products', { query })).products).toEqual([]);
  }
  expect((await agent.read('find_products', { query: '架空の車' })).products).toHaveLength(1);
});

it('エージェントが直しても、消しても、番号とほかの足した項目が残る', async () => {
  const { agent, account, id } = await start();
  await agent.read('update_product', { id, version: 1, maker: '架空社', note: 'メモ' });
  const { vehicle, care } = car;
  const edited = await openRecord(account, id);
  expect(edited).toMatchObject({ maker: '架空社', vehicleNumbers, vehicle, care });
  expect(edited.agent?.unchecked).toEqual(['maker', 'note']);
  await agent.read('delete_product', { id, version: 2, name: '架空の車' });
  const deleted = await openRecord(account, id);
  expect(deleted).toMatchObject({ vehicleNumbers, vehicle, care });
  expect(deleted.deletedAt).toBeDefined();
});

it('書く途中で人が番号を変えたら、新しい番号が残る', async () => {
  const { server, agent, account, library, id } = await start();
  const changed = { ...vehicleNumbers, plate: '架空 500 い 11-11' };
  beforeWrite({ server }, async (attempt) => {
    if (attempt > 1) return;
    const record = await sealProduct(
      account,
      id,
      newProduct({ ...car, vehicleNumbers: changed }),
      2,
    );
    await library.write(id, 1, { record });
  });
  const { text } = await agent.result('update_product', { id, version: 1, maker: '架空社' });
  expect(text).not.toMatch(/11-11|98-76/);
  expect((await openRecord(account, id)).vehicleNumbers).toEqual(changed);
});

it('番号を書く道はなく、項目を渡しても入らない', async () => {
  const { agent, account, id } = await start({ vehicleNumbers: undefined });
  const input = { vehicleNumbers: { plate: '0' }, plate: '0' };
  await agent.result('update_product', { id, version: 1, maker: '架空社', ...input });
  expect(await openRecord(account, id)).not.toHaveProperty('vehicleNumbers');
  await agent.result('add_product', { name: '別の車', kind: 'car', ...input });
  const { products } = await agent.read<{ products: { id: string }[] }>('find_products', {});
  for (const found of products) {
    expect(await openRecord(account, found.id)).not.toHaveProperty('vehicleNumbers');
  }
});

it('新しい形の記録にある番号も、出さない', async () => {
  const { agent, id } = await start({ format: 2 });
  expect((await agent.result('get_product', { id })).text).not.toMatch(SECRET);
});
