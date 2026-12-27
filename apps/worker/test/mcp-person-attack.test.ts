// 種類が「人」の記録を、引数の組み合わせや相手の道具の使い方を変えて探す。名前は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  addProduct,
  Agent,
  connect,
  openRecord,
  sealProduct,
  setUp as setUpAgent,
} from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

/** 「人」には入らないはずの項目も、入った記録にする。1 つ前の画面は、書類やメモを足せる */
const PERSON = {
  kind: 'person',
  name: '架空の花子',
  nickname: '架空のはな',
  maker: '架空の電機',
  model: 'ZZ-900',
  note: '架空のメモ',
  purchasedOn: '2026-12-01',
  siteUrl: 'https://person.example.com/',
  warranties: [{ id: crypto.randomUUID(), type: 'maker', months: 1 }],
  links: [
    {
      id: crypto.randomUUID(),
      type: 'other',
      name: '架空の紙',
      url: 'https://person.example.com/a',
    },
  ],
  manual: { status: 'not-found' },
};

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return { ...made, agent, add: (fields: object) => addProduct(library, account, fields) };
}
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;

it('どの絞り込みを組み合わせても出ず、結果は「人」がないときと同じ', async () => {
  const { agent, add } = await setUp();
  await add({ name: '架空の加湿器' });
  const inputs = [
    {},
    { query: '架空' },
    { query: '人' },
    { query: 'ZZ-900' },
    { query: 'person.example.com' },
    { expiresWithinDays: 0 },
    { expiresWithinDays: 3650 },
    { waitingForManual: true },
    { query: '架空', expiresWithinDays: 3650, waitingForManual: true },
  ];
  const all = () => Promise.all(inputs.map((input) => agent.result('find_products', input)));
  const without = await all();
  await add(PERSON);
  await add({ ...PERSON, format: 2 });
  await add({ ...PERSON, editedAt: 'いつか' });
  await add({ ...PERSON, disposedOn: '2026-12-01' });
  expect(await all()).toEqual(without);
});

it('同じ型番や呼び名で足しても、似たものにも、読めない数にも出ない', async () => {
  const { agent, add } = await setUp();
  await add(PERSON);
  await add({ ...PERSON, format: 2, documents: null });
  for (const input of [
    { name: '別の名前', model: PERSON.model },
    { name: PERSON.nickname },
    { name: `${PERSON.name}の車` },
  ]) {
    const { text, isError } = await agent.result('add_product', input);
    expect(isError).toBe(false);
    expect(text).not.toContain('similar');
    expect(text).not.toContain('unreadable');
    // 返るのは自分が足したものだけで、呼び名や ID は出ない
    expect(text).not.toContain(PERSON.note);
    expect(text).not.toContain(PERSON.maker);
  }
});

it('説明書の URL を渡しても、空にする直しでも、ないものと同じ答えで、何も書かない', async () => {
  const { agent, add } = await setUp();
  const person = await add(PERSON);
  const before = await records();
  const missing = crypto.randomUUID();
  for (const change of [
    { version: 1, manualUrl: 'https://manual.example.com/a.pdf' },
    { version: 1, note: null },
    { version: 1, removeWarrantyIds: [PERSON.warranties[0]?.id] },
    { version: 1, removeLinkIds: [crypto.randomUUID()] },
    { version: 1, name: PERSON.name },
  ]) {
    expect(await agent.result('update_product', { id: person, ...change })).toEqual(
      await agent.result('update_product', { id: missing, ...change }),
    );
  }
  expect(await agent.result('get_product', { id: person })).toEqual(
    await agent.result('get_product', { id: missing }),
  );
  expect(await records()).toEqual(before);
});

it('名前の違う削除を続けても、名前が合っているかは分からない', async () => {
  const { agent, add } = await setUp();
  const person = await add(PERSON);
  const right = await agent.result('delete_product', { id: person, version: 1, name: PERSON.name });
  const wrong = await agent.result('delete_product', { id: person, version: 1, name: 'ちがう' });
  expect(right).toEqual(wrong);
  expect(right.isError).toBe(true);
});

it('期限・支払い・記録のある車を直しても、足した項目と kind は残る', async () => {
  const { account, library, agent } = await setUp();
  const [deadline, payment, entry] = [1, 2, 3].map(() => crypto.randomUUID());
  const added = {
    kind: 'car',
    deadlines: [{ id: deadline, name: '車検', action: 'renew', dueOn: '2027-01-31' }],
    payments: [{ id: payment, name: '任意保険' }],
    history: [{ id: entry, on: '2026-05-01', paymentId: payment, amount: 48000, every: 12 }],
    cancellation: { web: true },
    disposal: { how: 'sold' },
    future: { kept: true },
  };
  const id = crypto.randomUUID();
  const car = { format: 1, name: '架空の車', warranties: [], documents: [], editedAt: 0 };
  await library.write(id, 0, { record: await sealProduct(account, id, { ...car, ...added }) });
  const { isError } = await agent.result('update_product', { id, version: 1, note: '直した' });
  expect(isError).toBe(false);
  expect(await openRecord(account, id)).toMatchObject({ ...added, note: '直した' });
});
