// 種類が「人」の記録が、エージェントのどの道具にも出ないこと (docs/stage-6.md の 6-1)。名前は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import { addProduct, Agent, connect, sealProduct, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const PERSON = {
  kind: 'person',
  name: '架空の花子',
  deadlines: [
    { id: crypto.randomUUID(), name: '免許', action: 'renew', dueOn: '2027-01-10', months: 60 },
  ],
};

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return { ...made, agent, add: (fields: object) => addProduct(library, account, fields) };
}
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;

it('探しても、名前で絞っても、読めないものの数にも出ない', async () => {
  const { account, library, agent, add } = await setUp();
  await add(PERSON);
  await add({ ...PERSON, format: 2 });
  // 新しすぎるか、形が合わなくて読めない「人」も、数に入れない
  await add({ ...PERSON, format: 2, warranties: 'later' });
  await add({ ...PERSON, name: '' });
  await add({ name: '架空の車', kind: 'car' });
  const { products, ...rest } = await agent.read('find_products');
  expect(products.map(({ name }) => name)).toEqual(['架空の車']);
  expect(rest).toEqual({});
  for (const input of [{ query: '花子' }, { query: '免許' }, { waitingForManual: true }]) {
    const found = await agent.read('find_products', input);
    expect(JSON.stringify(found)).not.toContain('花子');
    expect(found.unreadable).toBeUndefined();
  }
  // ほかの読めないものは、いままでどおり数える
  const broken = crypto.randomUUID();
  await library.write(broken, 0, { record: await sealProduct(account, broken, '{') });
  expect((await agent.read('find_products')).unreadable).toBe(1);
});

it('読む・直す・消すは、ないものと同じに断り、何も書かない', async () => {
  const { agent, add } = await setUp();
  for (const fields of [PERSON, { ...PERSON, format: 2 }, { ...PERSON, name: '' }]) {
    const person = await add(fields);
    const before = await records();
    const missing = crypto.randomUUID();
    for (const [tool, input] of [
      ['get_product', {}],
      ['update_product', { version: 1, note: '番号' }],
      ['update_product', { version: 9, note: '番号' }],
      ['delete_product', { version: 1, name: '架空の花子' }],
      ['delete_product', { version: 1, name: '別の名前' }],
    ] as const) {
      const result = await agent.result(tool, { id: person, ...input });
      expect(result.isError).toBe(true);
      expect(result).toEqual(await agent.result(tool, { id: missing, ...input }));
    }
    expect(await records()).toEqual(before);
  }
});

it('同じ名前で足しても、似たものとして出ない。種類は渡せない', async () => {
  const { agent, add } = await setUp();
  await add(PERSON);
  await add({ ...PERSON, format: 2, warranties: 'later' });
  const { text, isError } = await agent.result('add_product', { name: PERSON.name });
  expect(isError).toBe(false);
  expect(text).not.toContain('similar');
  expect(text).not.toContain('unreadable');
  const before = await records();
  const refused = await agent.result('add_product', { name: '別の人', kind: 'person' });
  expect(refused.isError).toBe(true);
  expect(await records()).toEqual(before);
});
