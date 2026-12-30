// 断る呼び出しが、どの道具でも、記録を読まず、何も書かず、回数にも数えないこと。断る順番は、引数の間違い、
// 資産の範囲、「見るだけ」、回数の上限の順。道具は一覧から回すので、足すとここに呼び方を足すまで失敗する。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { ToolName } from '../src/contexts/agent/http/tool-table.ts';
import { changeToken, idsOf } from './support/agent.ts';
import { addShared, allowVault, setUpShared } from './support/agent-shared.ts';
import { ORIGIN } from './support/client.ts';
import { type Agent, rpc } from './support/mcp.ts';
import { ON } from './support/signals.ts';
import { toolsWhere } from './support/tools.ts';

const NAME = '架空の加湿器';
const SOME = '00000000-0000-4000-8000-000000000001';

type Call = (id: string) => object;
/** 道具ごとの、引数の正しい呼び方 */
const CALLS: Readonly<Record<ToolName, Call>> = {
  list_vaults: () => ({}),
  find_products: () => ({}),
  get_product: (id) => ({ id }),
  add_product: () => ({ name: '架空の扇風機' }),
  record_purchase: (id) => ({ id, price: 100 }),
  record_stock: (id) => ({ id, quantity: 1 }),
  record_care: (id) => ({ id, task: '架空の点検' }),
  record_fuel: (id) => ({ id, price: 5000, quantity: 30 }),
  record_trade: (id) => ({ id, kind: 'sell', quantity: 1, price: 100 }),
  record_stock_split: (id) => ({ id, on: '2026-12-01', from: 1, to: 2 }),
  set_fund_plan: (id) => ({ id, monthly: { amount: 1000, day: 1 } }),
  update_product: (id) => ({ id, version: 1, name: '別の名前' }),
  delete_product: (id) => ({ id, version: 1, name: NAME }),
  list_stale_assets: () => ({}),
  update_assets: (id) => ({ updates: [{ id, price: 2700, priceOn: '2026-12-25' }] }),
  update_prices: (id) => ({ prices: [{ id, price: 2700, priceOn: '2026-12-25' }] }),
  find_reminders: () => ({}),
  add_reminder: () => ({ name: '架空の水やり', repeat: 'daily', time: '07:15' }),
  update_reminder: (id) => ({ id, version: 1, name: '別の名前' }),
  complete_reminder: (id) => ({ id, round: '2026-12-26T07:15' }),
};
/** 「見るだけ」の人も使える道具 */
const READING = toolsWhere(({ needs }) => needs === undefined);
const ASSET_ONLY = toolsWhere(({ assets }) => assets === 'only' || assets === 'prices');

type Overrides = NonNullable<Parameters<typeof setUpShared>[1]>;

async function ready(
  tokens: Parameters<typeof setUpShared>[0] = {},
  overrides: Overrides = {},
  scope: 'all' | 'none' = 'all',
) {
  const found = await setUpShared(
    { canDelete: true, ...tokens, ...{ assetScope: scope } },
    { ...ON, ...overrides },
  );
  const { server, owner, agent } = found;
  const id = await addShared(owner, { name: NAME });
  const queries: string[] = [];
  const { DB } = server.env;
  server.env.DB = {
    prepare: (query: string) => {
      queries.push(query);
      return DB.prepare(query);
    },
    batch: (statements: D1PreparedStatement[]) => DB.batch(statements),
  } as unknown as D1Database;
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  return { ...found, id, queries, tools: result.tools.map(({ name }) => name as ToolName) };
}

/** 記録の中身を読んだ文 */
const reading = (queries: readonly string[]) =>
  queries.filter((query) => /\brecord\b[\s\S]*from "?(products|price_sheets)\b/i.test(query));

const rows = async (query: string) => (await env.DB.prepare(query).all()).results;
const written = async () => ({
  products: await rows('SELECT * FROM products ORDER BY id'),
  writes: await rows('SELECT count(*) AS n FROM product_writes'),
  events: await rows('SELECT count(*) AS n FROM household_events'),
});
const calls = async () =>
  (await env.DB.prepare('SELECT sum(calls) AS n FROM agent_tokens').first<number>('n')) ?? 0;

/** 1 つ呼んで、答えと、増えた回数と、記録を読んだ文 */
async function tried(agent: Agent, queries: string[], tool: string, input: object) {
  const before = await calls();
  queries.length = 0;
  const { text, isError } = await agent.result(tool, input);
  return { text, isError, counted: (await calls()) - before, read: reading(queries) };
}

it('記録を読んだ文を、見分けられる', async () => {
  const { agent, vault, queries, id } = await ready();
  const { read, counted, isError } = await tried(agent, queries, 'get_product', { vault, id });
  expect([isError, counted]).toEqual([false, 1]);
  expect(read).not.toEqual([]);
});

describe('どの道具も、何も読まず、書かず、数えない', () => {
  it('一覧の道具は、どれもここで確かめている', async () => {
    const { tools } = await ready();
    expect(tools.toSorted()).toEqual(Object.keys(CALLS).toSorted());
  });

  const argsOf = (tool: ToolName, id: string, vault: string) => ({
    ...CALLS[tool](id),
    ...(tool !== 'list_vaults' && { vault }),
  });

  it('「見るだけ」の人は、読む道具のほかが断られる', async () => {
    const { agent, vault, id, queries, tools } = await ready({ role: 'view' });
    const before = await written();
    for (const tool of tools) {
      const got = await tried(agent, queries, tool, argsOf(tool, id, vault));
      if (READING.includes(tool)) {
        expect([tool, got.isError, got.counted]).toEqual([tool, false, 1]);
      } else {
        expect([tool, got.text.includes('view_only'), got.counted, got.read]).toEqual([
          ...[tool, true, 0],
          [],
        ]);
      }
    }
    expect(await written()).toEqual(before);
  });

  it('回数の上限に達した後は、すべて断られる', async () => {
    const { agent, vault, id, queries, tools } = await ready(
      {},
      { AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' },
    );
    await agent.read('find_products', { vault });
    const before = await written();
    for (const tool of tools) {
      const got = await tried(agent, queries, tool, argsOf(tool, id, vault));
      const refused = got.text.includes('道具を呼べる回数に達しました');
      expect([tool, refused, got.counted, got.read]).toEqual([tool, true, 0, []]);
    }
    expect(await written()).toEqual(before);
  });

  it('使えなくなった保管庫は、すべて断られる', async () => {
    const { owner, agent, vault, id, queries, tools } = await ready();
    await allowVault(owner, false);
    const before = await written();
    // `list_vaults` は、保管庫を選ばず、使えるものを返す
    for (const tool of tools.filter((name) => name !== 'list_vaults')) {
      const got = await tried(agent, queries, tool, argsOf(tool, id, vault));
      const refused = got.text.includes('vault_unavailable');
      expect([tool, refused, got.counted, got.read]).toEqual([tool, true, 0, []]);
    }
    const { text } = await agent.result('list_vaults');
    expect(text).not.toContain(vault);
    expect(await written()).toEqual(before);
  });

  // `vault` を渡すと、選ぶ所で断る。渡さない呼び出しは、回数に数える文が断る
  it('設定を切った、自分だけの保管庫は、すべて断られる', async () => {
    const { guest, agent, queries, id, tools } = await ready();
    const off = await guest.browser.send('/api/agent/vault', {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ setting: 'access', allowed: false }),
    });
    expect(off.status).toBe(204);
    const before = await written();
    for (const tool of tools.filter((name) => name !== 'list_vaults')) {
      const got = await tried(agent, queries, tool, CALLS[tool](id));
      const refused = got.text.includes('vault_unavailable');
      expect([tool, refused, got.counted, got.read]).toEqual([tool, true, 0, []]);
    }
    expect(await written()).toEqual(before);
  });

  it('一時停止している間は、すべて断られる', async () => {
    const { guest, agent, vault, id, queries, tools } = await ready();
    const [token = ''] = await idsOf(guest.browser);
    const paused = await changeToken(guest.browser, token, { change: 'pause' });
    expect(paused.status).toBe(204);
    const before = await written();
    for (const tool of tools) {
      const got = await tried(agent, queries, tool, argsOf(tool, id, vault));
      const refused = got.text.includes('一時停止しています');
      expect([tool, refused, got.counted, got.read]).toEqual([tool, true, 0, []]);
    }
    expect(await written()).toEqual(before);
  });
});

/** 回数に数える前に断る、引数の間違い */
const WRONG: readonly (readonly [tool: string, input: object, part: string])[] = [
  [
    'add_product',
    { name: '架空の扇風機', vehicle: { grade: 'X' } },
    'この kind には入れられない項目',
  ],
  ['add_product', { kind: 'car', name: '架空の車', disposedOn: '2999-01-01' }, '引数が違います'],
  ['record_purchase', { id: SOME, price: 1, on: '2999-01-01' }, '日本の今日まで'],
  ['record_stock', { id: SOME, quantity: 1, on: '2999-01-01' }, '日本の今日まで'],
  ['record_care', { id: SOME, task: '点検', on: '2999-01-01' }, '日本の今日まで'],
  ['record_fuel', { id: SOME, price: 1, on: '2999-01-01' }, '日本の今日まで'],
  ['record_trade', { id: SOME, kind: 'buy', quantity: 1, on: '2999-01-01' }, '引数が違います'],
  ['add_reminder', { name: '架空の用事', repeat: 'once', date: '2000-01-01', time: '07:15' }, ''],
  ['complete_reminder', { id: SOME, round: '2999-01-01T07:15' }, ''],
];

describe('断る順番', () => {
  it.each(['view', 'edit'] as const)(
    '引数の間違いは、回数の上限と「%s」の人より先に断る',
    async (role) => {
      const { agent, vault, queries } = await ready(
        { role },
        { AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' },
      );
      await agent.read('find_products', { vault });
      for (const [tool, input, part] of WRONG) {
        const got = await tried(agent, queries, tool, { ...input, vault });
        expect([tool, got.isError, got.counted, got.read]).toEqual([tool, true, 0, []]);
        expect([tool, got.text]).toEqual([tool, expect.stringContaining(part)]);
        expect(got.text).not.toContain('view_only');
        expect(got.text).not.toContain('道具を呼べる回数');
      }
    },
  );

  it('資産を見せていないことは、「見るだけ」と回数の上限より先に断る', async () => {
    const limit = { AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' };
    const { agent, vault, id, queries } = await ready({ role: 'view' }, limit, 'none');
    await agent.read('find_products', { vault });
    const asked: readonly (readonly [string, object])[] = [
      ...ASSET_ONLY.map((tool) => [tool, CALLS[tool](id)] as const),
      ['add_product', { kind: 'asset', name: '架空の株', asset: { type: 'other' } }],
      ['find_products', { kind: 'asset' }],
    ];
    for (const [tool, input] of asked) {
      const got = await tried(agent, queries, tool, { ...input, vault });
      const refused = got.text.includes('資産を見せる範囲');
      expect([tool, refused, got.counted, got.read]).toEqual([tool, true, 0, []]);
    }
  });

  it('「見るだけ」は、回数の上限より先に断る', async () => {
    const limit = { AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' };
    const { agent, vault, id, queries, tools } = await ready({ role: 'view' }, limit);
    await agent.read('find_products', { vault });
    for (const tool of tools.filter((name) => !READING.includes(name))) {
      const got = await tried(agent, queries, tool, { ...CALLS[tool](id), vault });
      expect([tool, got.text.includes('view_only'), got.counted]).toEqual([tool, true, 0]);
    }
  });
});
