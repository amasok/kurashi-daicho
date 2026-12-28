// 数の上限で外れる記録と、「削除」の許可 (docs/stage-4.md の「記録がいっぱいのとき」)。中身は架空のもの
import type { Product } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, newProduct, openRecord, setUp } from './support/mcp.ts';

const hex = (index: number) => index.toString(16).padStart(12, '0');
const uuid = (index: number) => `00000000-0000-4000-8000-${hex(index)}`;
const dayOf = (index: number) =>
  new Date(Date.UTC(2026, 5, 1) + index * 24 * 60 * 60_000).toISOString().slice(0, 10);
const listOf = <T>(length: number, itemOf: (index: number) => T) =>
  Array.from({ length }, (_, index) => itemOf(index));
const TASK = 'aaaaaaaaaaaa';

const lists = [
  {
    tool: 'record_stock',
    list: 'stocks',
    item: 'stock',
    input: { quantity: 2 },
    fields: {
      kind: 'supply',
      stocks: listOf(12, (index) => ({ id: hex(index), on: dayOf(index), quantity: 5 })),
    },
  },
  {
    tool: 'record_purchase',
    list: 'purchases',
    item: 'purchase',
    input: { price: 300 },
    fields: {
      kind: 'supply',
      purchases: listOf(100, (index) => ({ id: uuid(index), on: dayOf(index), price: 500 })),
    },
  },
  {
    tool: 'record_care',
    list: 'careLog',
    item: 'careLog',
    input: { taskId: TASK },
    fields: {
      kind: 'car',
      care: [{ id: TASK, name: '洗車' }],
      careLog: listOf(30, (index) => ({ id: hex(index), taskId: TASK, on: dayOf(index) })),
    },
  },
] as const;

const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);
const idsIn = (product: Product, list: (typeof lists)[number]['list']): string[] =>
  (product[list] ?? []).map(({ id }) => id);

describe.each(lists)('$tool で、いっぱいの並びに足す', ({ tool, list, item, input, fields }) => {
  const oldest = idsIn(newProduct(fields) as unknown as Product, list);
  const [first, second] = oldest;
  async function start(unchecked?: readonly string[], permissions = { canDelete: false }) {
    const { server, browser, account, library } = await setUp();
    const agent = new Agent(server, (await connect(browser, account, permissions)).text);
    const mark = { name: '架空のエージェント', at: 1, action: 'edited', unchecked };
    const id = await addProduct(library, account, {
      ...{ name: '架空のもの', ...fields },
      ...(unchecked && { agent: mark }),
    });
    const call = (more: object = {}) => agent.result(tool, { id, ...input, ...more });
    return { call, ids: async () => idsIn(await openRecord(account, id), list) };
  }

  it('「削除」の許可がなければ、人の記録を外さずに断る', async () => {
    const { call } = await start();
    const before = await dump();
    const { text, isError } = await call();
    expect(isError).toBe(true);
    expect(text).toContain('まだ記録していません');
    expect(text).toContain('「削除」の許可のあるトークン');
    expect(await dump()).toBe(before);
  });

  it('ほかの記録に印があっても、外れるものを人が確かめていれば断る', async () => {
    const { call } = await start([`${item}:${second ?? ''}`]);
    const before = await dump();
    expect((await call()).isError).toBe(true);
    expect(await dump()).toBe(before);
  });

  it('エージェントが入れて、まだ確かめていないものは外せる。次の、人の記録で止まる', async () => {
    const { call, ids } = await start([`${item}:${first ?? ''}`]);
    expect((await call()).isError).toBeFalsy();
    const left = await ids();
    expect([left.length, left.includes(first ?? '')]).toEqual([oldest.length, false]);
    // 送り直しとみなされないように、別の日に足す
    const before = await dump();
    const next = await call({ on: '2026-12-20' });
    expect(next.text).toContain('「削除」の許可のあるトークン');
    expect(await dump()).toBe(before);
  });

  it('「削除」の許可があれば、古いものを外して足せる', async () => {
    const { call, ids } = await start(undefined, { canDelete: true });
    expect((await call()).isError).toBeFalsy();
    const left = await ids();
    expect([left.length, left.includes(first ?? '')]).toEqual([oldest.length, false]);
  });
});

it('update_product で古い日付に直しても、「削除」の許可なしに、並びからは外れない', async () => {
  const { agent, account, library } = await setUp();
  for (const { list, fields } of lists) {
    const id = await addProduct(library, account, { name: `架空の ${list}`, ...fields });
    const ids = idsIn(await openRecord(account, id), list);
    const changes = { [list]: [{ id: ids.at(-1), on: '2001-01-01' }] };
    const { isError } = await agent.result('update_product', { id, version: 1, ...changes });
    expect(isError).toBeFalsy();
    expect(idsIn(await openRecord(account, id), list).sort()).toEqual(ids.sort());
  }
});
