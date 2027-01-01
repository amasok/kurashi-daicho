// 資産を見せる範囲を、エージェントごとに選ぶこと (docs/stage-4.md の「資産を見せる範囲」)。値は架空のもの
import type { AgentAssetScope } from '@torisetsu/domain/agent';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { changeToken, listTokens, newToken, stopToken, TOKENS } from './support/agent.ts';
import { expectError, OTHER_ALLOWED, register } from './support/client.ts';
import { addProduct, Agent, beforeWrite, connect, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

const WHERE = '「資産を見せる範囲」を選んでもらうように';
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [
    {
      ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 137, cost: 2003, boughtOn: '2024-02-03' },
    },
  ],
  quotes: [{ on: '2026-12-01', price: 2650, checkedAt: 1 }],
};
const NEW_ASSET = { kind: 'asset', name: 'みなも食品', asset: { type: 'stock-jp', code: '0001' } };
const UPDATE = { price: 2700, priceOn: '2026-12-25' };

const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;
const savedScope = (id: string) =>
  env.DB.prepare('SELECT asset_scope FROM agent_tokens WHERE id = ?').bind(id).first('asset_scope');

async function ready(
  assetScope: AgentAssetScope | null,
  overrides: Parameters<typeof setUp>[0] = {},
) {
  const made = await setUp(overrides);
  const { server, browser, account, library } = made;
  const { authKey } = account.request;
  const { text, body } = await connect(browser, account, { canDelete: true, assetScope });
  const { id } = body;
  return {
    ...made,
    id,
    body,
    agent: new Agent(server, text),
    add: (fields: object) => addProduct(library, account, fields),
    /** 証しなし */
    narrow: (scope: string) => changeToken(browser, id, { change: 'assets', scope }),
    widen: (scope: string) => changeToken(browser, id, { change: 'assets', scope, authKey }),
    shown: async () => (await listTokens(browser)).tokens.find((token) => token.id === id),
  };
}

describe('範囲を選ぶ', () => {
  it('前からあるトークンと、前の画面が作ったトークンは、まだ選んでいないことが分かり、見せない', async () => {
    const { server, browser, account, add } = await ready('all');
    await add(STOCK);
    const { text, body } = await newToken(account);
    const { assetScope, ...old } = body;
    expect(assetScope).toBe('all');
    expect((await browser.post(TOKENS, old)).status).toBe(204);
    const found = (await listTokens(browser)).tokens.find(({ id }) => id === body.id);
    expect(found?.assetScope).toBeNull();
    const answer = await new Agent(server, text).result('list_stale_assets');
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(WHERE);
  });

  it('広げるには証しが要り、狭めるのは証しなしですぐできる', async () => {
    const { agent, add, id, browser, narrow, widen, shown } = await ready(null);
    const asset = await add(STOCK);
    for (const scope of ['prices', 'all']) {
      await expectError(await narrow(scope), 403, 'proof_rejected');
      const wrong = { change: 'assets', scope, authKey: 'A'.repeat(43) };
      await expectError(await changeToken(browser, id, wrong), 403, 'proof_rejected');
    }
    expect(await savedScope(id)).toBeNull();
    expect((await narrow('none')).status).toBe(204);
    expect((await shown())?.assetScope).toBe('none');

    expect((await widen('prices')).status).toBe(204);
    expect((await agent.result('list_stale_assets')).isError).toBe(false);
    await expectError(await narrow('all'), 403, 'proof_rejected');
    expect((await widen('all')).status).toBe(204);
    expect((await agent.result('get_product', { id: asset })).text).toContain('ひかり証券');
    expect((await narrow('prices')).status).toBe(204);
    expect((await agent.result('get_product', { id: asset })).isError).toBe(true);
    expect((await narrow('none')).status).toBe(204);
    expect((await agent.result('list_stale_assets')).isError).toBe(true);
    await expectError(await narrow('some'), 400, 'invalid_request');
  });

  it('作るときの範囲も、送り直しで変えられない。ほかの人とやめたトークンの範囲は変えられない', async () => {
    const { sent, server, browser, body, id, narrow, widen } = await ready('prices');
    expect((await browser.post(TOKENS, body)).status).toBe(204);
    await expectError(
      await browser.post(TOKENS, { ...body, assetScope: 'all' }),
      400,
      'invalid_request',
    );
    const other = await register(server, sent, OTHER_ALLOWED);
    const change = { change: 'assets', scope: 'none' };
    await expectError(await changeToken(other.browser, id, change), 404, 'not_found');
    expect(await savedScope(id)).toBe('prices');
    await stopToken(browser, id);
    await expectError(await narrow('none'), 404, 'not_found');
    await expectError(await widen('all'), 404, 'not_found');
  });

  it('書く行は、狭めるのが 1 行、広げるのが 2 行まで。もうそうなっていれば書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { agent, narrow, widen } = await ready('all', { DB });
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = written();
      await action();
      return written() - before;
    };
    // 証しなしで続けられるのは、ここまで (docs/cost.md)
    expect(await rowsOf(() => narrow('prices'))).toBe(1);
    expect(await rowsOf(() => narrow('none'))).toBe(1);
    expect(await rowsOf(() => narrow('none'))).toBe(0);
    expect(await rowsOf(() => narrow('all'))).toBe(0);
    // 断る呼び出しは、1 行も書かない
    expect(await rowsOf(() => agent.result('list_stale_assets'))).toBe(0);
    expect(await rowsOf(() => widen('all'))).toBeLessThanOrEqual(2);
    expect(await rowsOf(() => widen('all'))).toBe(0);
  });
});

describe.each(['none', 'prices'] as const)('%s のとき、値段の更新のほかの道具では', (scope) => {
  it('資産があってもなくても、同じ答えになる', async () => {
    const { agent, add } = await ready(scope);
    const product = await add({ name: '架空の加湿器' });
    const missing = crypto.randomUUID();
    const asks = (id: string) =>
      [
        ['find_products', {}],
        ['find_products', { query: 'ほしぞら' }],
        ['find_products', { kind: 'asset' }],
        ['get_product', { id }],
        ['add_product', NEW_ASSET],
        ['update_product', { id, version: 1, name: '別の名前' }],
        ['update_product', { id, version: 9, note: null }],
        ['update_product', { id, version: 1, lots: [{ id: '000000000001', quantity: 1 }] }],
        ['delete_product', { id, version: 1, name: STOCK.name }],
        ['record_trade', { id, kind: 'buy', quantity: 1, price: 100 }],
        ['record_trade', { name: STOCK.name, kind: 'buy', quantity: 1, price: 100 }],
        ['record_stock_split', { id, on: '2026-12-01', from: 1, to: 2, checked: true }],
        ['record_stock_split', { name: STOCK.name, on: '2027-01-15', from: 1, to: 2 }],
        ['set_fund_plan', { id, monthly: { amount: 1000, day: 1 } }],
        ['set_fund_plan', { name: STOCK.name, monthly: { stop: true } }],
        ['record_purchase', { id, price: 100 }],
        ['record_purchase', { name: STOCK.name, price: 100 }],
      ] as const;
    const answers = async (id: string) => {
      const found = [];
      for (const [tool, input] of asks(id)) found.push([tool, await agent.result(tool, input)]);
      return found;
    };
    const without = await answers(missing);
    // 直せる形、新しすぎる形、読めない形、手放したもの、この版が知らない種類
    for (const shape of [
      STOCK,
      { ...STOCK, format: 2 },
      { ...STOCK, name: '' },
      { ...STOCK, disposedOn: '2026-12-01' },
      { ...STOCK, format: 2, kind: 'asset-2' },
    ]) {
      const asset = await add(shape);
      const before = await records();
      expect(await answers(asset)).toEqual(without);
      expect(await records()).toEqual(before);
    }
    const { products } = await agent.read('find_products');
    expect(products.map(({ id }) => id)).toEqual([product]);
  });

  it('どの範囲にすれば使えるかを、どこで選ぶかと一緒に伝える', async () => {
    const { agent } = await ready(scope);
    for (const [tool, input] of [
      ['record_trade', { name: STOCK.name, kind: 'buy', quantity: 1, price: 100 }],
      ['record_stock_split', { name: STOCK.name, on: '2026-12-01', from: 1, to: 2 }],
      ['set_fund_plan', { name: STOCK.name, monthly: { amount: 1000, day: 1 } }],
      ['add_product', NEW_ASSET],
      ['find_products', { kind: 'asset' }],
      ['update_product', { id: crypto.randomUUID(), version: 1, removeLotIds: ['000000000001'] }],
      [
        'update_product',
        { id: crypto.randomUUID(), version: 1, removeStockSplitIds: ['000000000001'] },
      ],
    ] as const) {
      const { text, isError } = await agent.result(tool, input);
      expect([tool, isError, text.includes(WHERE)]).toEqual([tool, true, true]);
    }
    const { text } = await agent.result('find_products');
    expect(text).toContain('登録されているかどうかも分かりません');
  });

  it('似た名前の製品を足すとき、資産があることを伝えずに足す', async () => {
    const { agent, add } = await ready(scope);
    await add(STOCK);
    const { added } = await agent.read<{ added: boolean }>('add_product', { name: STOCK.name });
    expect(added).toBe(true);
  });
});

describe('値段の更新だけのとき', () => {
  it('更新に要るものだけを返し、値段を入れられる', async () => {
    const { agent, add } = await ready('prices');
    const id = await add(STOCK);
    const { text } = await agent.result('list_stale_assets');
    expect(text).toContain(STOCK.name);
    // ID は乱数なので、株数と同じ並びの数字が入ることがある
    const shown = text.replaceAll(id, '');
    for (const secret of ['137', '2003', 'はると', 'ひかり証券', 'specific', '2024-02-03']) {
      expect(shown).not.toContain(secret);
    }
    const updated = await agent.result('update_assets', { updates: [{ id, ...UPDATE }] });
    expect(updated.text).toContain('"updated":true');
  });

  it('list_stale_assets が返さない資産は、更新でも、ないものと同じに断る', async () => {
    const { agent, add } = await ready('prices');
    const ask = async (id: string) => {
      const { text } = await agent.result('update_assets', { updates: [{ id, ...UPDATE }] });
      return text.replace(id, 'ID');
    };
    const missing = await ask(crypto.randomUUID());
    expect(await ask(await add({ ...STOCK, disposedOn: '2026-12-01' }))).toBe(missing);
    expect(await ask(await add({ ...STOCK, lots: [] }))).toBe(missing);
    // 中身を読めない資産は、更新の相手かどうかも分からない。数にも入れない
    expect(await ask(await add({ ...STOCK, format: 2 }))).toBe(missing);
    expect(await ask(await add({ ...STOCK, name: '' }))).toBe(missing);
    expect(await agent.read('list_stale_assets')).not.toHaveProperty('unreadable', 2);
  });

  it('見せないなら、値段の更新も、資産を見ずに断る', async () => {
    const { agent, add } = await ready('none');
    const id = await add(STOCK);
    const before = await records();
    const wanted = { updates: [{ id, ...UPDATE }] };
    const answer = await agent.result('update_assets', wanted);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(WHERE);
    expect(await records()).toEqual(before);
  });
});

describe('確かめてから書くまでの間に', () => {
  it.each([
    ['prices', 'none', 'update_assets'],
    ['all', 'prices', 'update_product'],
    ['all', 'prices', 'delete_product'],
    ['all', 'none', 'record_trade'],
    ['all', 'none', 'add_product'],
  ] as const)('%s から %s に狭められたら、%s は書かない', async (from, to, tool) => {
    const made = await ready(from);
    const { agent, add } = made;
    const id = await add(STOCK);
    const before = await records();
    let interrupted = 0;
    beforeWrite(made, () => {
      interrupted += 1;
      return run('UPDATE agent_tokens SET asset_scope = ?', to);
    });
    const { text } = await agent.result(
      tool,
      {
        update_assets: { updates: [{ id, ...UPDATE }] },
        update_product: { id, version: 1, name: '別の名前' },
        delete_product: { id, version: 1, name: STOCK.name },
        record_trade: { id, kind: 'buy', quantity: 1, price: 100 },
        add_product: NEW_ASSET,
      }[tool],
    );
    expect(interrupted).toBe(1);
    expect(text).toContain('途中で、持ち主が資産を見せる範囲を変えました');
    expect(await records()).toEqual(before);
  });

  it.each(['find_products', 'get_product', 'list_stale_assets'])(
    '回数を数えた後に狭められたら、%s は何も返さない',
    async (tool) => {
      const made = await ready('all');
      const { server, agent, add } = made;
      const id = await add(STOCK);
      const { DB } = server.env;
      let isNarrowed = false;
      server.env.DB = {
        prepare: (query: string) => DB.prepare(query),
        batch: async (statements: D1PreparedStatement[]) => {
          const results = await DB.batch(statements);
          // 道具がはじめに行う batch は、回数を数えるもの
          if (!isNarrowed) await run("UPDATE agent_tokens SET asset_scope = 'none'");
          isNarrowed = true;
          return results;
        },
      } as unknown as D1Database;
      const { text, isError } = await agent.result(tool, tool === 'get_product' ? { id } : {});
      expect([isNarrowed, isError]).toEqual([true, true]);
      expect(text).not.toContain(STOCK.name);
      expect(text).toContain('途中で、持ち主が資産を見せる範囲を変えました');
    },
  );
});
