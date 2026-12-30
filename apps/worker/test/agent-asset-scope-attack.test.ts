// 資産を見せる範囲を壊しにいく (docs/stage-4.md の「資産を見せる範囲」)。値は架空のもの
import type { AgentAssetScope } from '@torisetsu/domain/agent';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addShared,
  connectShared,
  noticesOf,
  openShared,
  setUpShared,
} from './support/agent-shared.ts';
import { changeToken, stopToken, TOKENS } from './support/agent.ts';
import { expectError, ORIGIN, OTHER_ALLOWED, register } from './support/client.ts';
import { recordOf } from './support/library.ts';
import {
  addProduct,
  Agent,
  connect,
  newProduct,
  openRecord,
  rpc,
  sealProduct,
  setUp,
} from './support/mcp.ts';
import { ON } from './support/signals.ts';
import { toolsWhere } from './support/tools.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const NOW = Date.UTC(2026, 11, 26, 3);
const NARROWED = '途中で、持ち主が資産を見せる範囲を変えました';

const lot = (more: object = {}) => ({
  ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
  ...{ quantity: 31_337, cost: 8642, boughtOn: '2024-02-03' },
  ...more,
});
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  place: '架空の金庫',
  note: '架空のないしょのメモ',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [lot()],
  quotes: [{ on: '2026-12-01', price: 2650, checkedAt: 1 }],
};
const GOLD = {
  kind: 'asset',
  name: 'ほしぞら金の延べ板',
  asset: { type: 'gold', purity: 'K24' },
  lots: [
    {
      ...{ id: '000000000002', holder: 'はると', quantity: 7, weight: 100, cost: 8642 },
      ...{ shop: '架空の貴金属店', boughtOn: '2024-02-03' },
    },
  ],
};
const FUND = {
  ...{ kind: 'asset', name: 'ほしぞら全世界株式' },
  asset: { type: 'fund', per: 10_000 },
  lots: [
    lot({
      ...{ quantity: 100_000, cost: 8642 },
      plans: [{ amount: 54_321, day: 10, from: '2026-10' }],
    }),
  ],
  quotes: [{ on: '2026-12-25', price: 25_000, checkedAt: NOW }],
};
const SECRETS = [
  ...['はると', 'ひかり証券', '31337', '31,337', '8642', '54321', '54,321'],
  ...['2024-02-03', '架空の金庫', '架空のないしょのメモ', '架空の貴金属店'],
];

const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const narrowTo = (scope: AgentAssetScope) => run('UPDATE agent_tokens SET asset_scope = ?', scope);
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;

async function ready(assetScope: AgentAssetScope | null, canDelete = true) {
  const made = await setUp(ON);
  const { server, browser, account, library } = made;
  const { text, body } = await connect(browser, account, { canDelete, assetScope });
  const agent = new Agent(server, text);
  return {
    ...made,
    body,
    id: body.id,
    agent,
    add: (fields: object) => addProduct(library, account, fields),
  };
}

const toolNames = async (agent: Agent) => {
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  return result.tools.map(({ name }) => name).sort();
};

type Ask = readonly [tool: string, input: object];

/** 資産の ID か名前を指して、どの道具も呼ぶ。書けてしまう呼び出しは入れない */
const asks = (id: string, vault: object = {}): Ask[] =>
  (
    [
      ['find_products', {}],
      ['find_products', { query: 'ほしぞら' }],
      ['find_products', { kind: 'asset' }],
      ['find_products', { kind: 'product' }],
      ['find_products', { careSoon: true }],
      ['find_products', { buySoon: true }],
      ['find_products', { waitingForManual: true }],
      ['find_products', { expiresWithinDays: 3000 }],
      ['get_product', { id }],
      ['add_product', { name: '架空の加湿器' }],
      ['add_product', { kind: 'asset', name: STOCK.name, asset: STOCK.asset }],
      ['update_product', { id, version: 1, name: '別の名前' }],
      ['update_product', { id, version: 9, name: '別の名前' }],
      ['update_product', { id, version: 1, note: null }],
      ['update_product', { id, version: 1, disposedOn: '2026-12-01' }],
      ['update_product', { id, version: 1, lots: [{ id: '000000000001', quantity: 1 }] }],
      ['delete_product', { id, version: 1, name: STOCK.name }],
      ['delete_product', { id, version: 2, name: '違う名前' }],
      ['record_purchase', { id, price: 100 }],
      ['record_purchase', { name: STOCK.name, price: 100 }],
      ['record_stock', { id, quantity: 1 }],
      ['record_stock', { name: STOCK.name, quantity: 1 }],
      ['record_care', { id, items: ['点検'] }],
      ['record_care', { name: STOCK.name, items: ['点検'] }],
      ['record_fuel', { id, odometer: 100, amount: 10 }],
      ['record_fuel', { name: STOCK.name, odometer: 100, amount: 10 }],
      ['record_trade', { id, kind: 'buy', quantity: 1, price: 100 }],
      ['record_trade', { name: STOCK.name, kind: 'buy', quantity: 1, price: 100 }],
      ['record_stock_split', { id, on: '2026-12-01', from: 1, to: 2 }],
      ['record_stock_split', { name: STOCK.name, on: '2026-12-01', from: 1, to: 2 }],
      ['set_fund_plan', { id, monthly: { amount: 1000, day: 1 } }],
      ['set_fund_plan', { name: FUND.name, monthly: { amount: 1000, day: 1 } }],
      ['set_fund_plan', { name: FUND.name, monthly: { stop: true } }],
      ['find_reminders', {}],
      ['find_reminders', { query: 'ほしぞら' }],
      ['add_reminder', { name: '植木に水をやる', repeat: 'daily', time: '07:15' }],
      ['update_reminder', { id, version: 1, name: '別の文' }],
      ['complete_reminder', { id, round: '2026-12-26T07:15' }],
      ['list_stale_assets', {}],
      ['update_assets', { updates: [{ id, price: 2700, priceOn: '2026-12-25' }] }],
      ['update_prices', { prices: [{ id, price: 2700, priceOn: '2026-12-25' }] }],
    ] as const
  ).map(([tool, input]) => [tool, { ...input, ...vault }] as const);

/** 「値段の更新だけ」で使える道具 */
const PRICE_TOOLS: readonly string[] = toolsWhere(({ assets }) => assets === 'prices');
const ASKED_ELSEWHERE = new Set(['list_vaults']);

async function answersOf(agent: Agent, id: string, list: readonly Ask[]) {
  const found = [];
  for (const [tool, input] of list) {
    const { text, isError } = await agent.result(tool, input);
    found.push([tool, isError, text.replaceAll(id, 'ID')]);
  }
  return found;
}

/** 見分けられる資産・見分けられないもの・消してある資産 */
const HIDDEN_SHAPES: readonly object[] = [
  STOCK,
  GOLD,
  FUND,
  { ...STOCK, format: 2 },
  { ...STOCK, name: '' },
  { ...STOCK, disposedOn: '2026-12-01' },
  { ...STOCK, deletedAt: NOW },
  { ...STOCK, lots: [] },
  { ...STOCK, kind: 'toString' },
  { ...STOCK, kind: null },
  { ...STOCK, kind: ['asset'] },
  { ...STOCK, format: 2, kind: 'まだ知らない種類' },
];

/** 開けないか、JSON がオブジェクトでないもの */
async function addBroken({ account, library }: Awaited<ReturnType<typeof ready>>) {
  const made: string[] = [];
  for (const json of ['[1]', '"asset"', 'こわれた', 'null']) {
    const id = crypto.randomUUID();
    await library.write(id, 0, { record: await sealProduct(account, id, json) });
    made.push(id);
  }
  made.push(await library.add({ record: recordOf() }));
  return made;
}

describe('見せないトークンでは、すべての道具で', () => {
  it('資産・見分けられない記録・消してある資産が、ないものと同じになる', async () => {
    const made = await ready('none');
    const { agent, add } = made;
    await add({ name: '架空の加湿器' });
    await agent.result('add_reminder', { name: '植木に水をやる', repeat: 'daily', time: '07:15' });
    const missing = crypto.randomUUID();
    const list = asks(missing);
    const covered = [...new Set(list.map(([tool]) => tool))].sort();
    expect((await toolNames(agent)).filter((name) => !ASKED_ELSEWHERE.has(name))).toEqual(covered);
    const without = await answersOf(agent, missing, list);

    const ids: string[] = [];
    for (const shape of HIDDEN_SHAPES) ids.push(await add(shape));
    ids.push(...(await addBroken(made)));
    const before = await records();
    for (const [index, id] of ids.entries()) {
      expect([index, await answersOf(agent, id, asks(id))]).toEqual([index, without]);
    }
    expect(await records()).toEqual(before);
  });

  it('list_vaults も、資産のあるなしで変わらない', async () => {
    const { owner, guest } = await setUpShared({}, ON);
    const agent = await connectShared(guest, { assetScope: 'none' });
    const before = await agent.result('list_vaults');
    await addShared(owner, STOCK);
    expect(await agent.result('list_vaults')).toEqual(before);
  });
});

describe('値段の更新だけのトークンでは', () => {
  it('値段の道具のほかは、資産がないのと同じになる', async () => {
    const made = await ready('prices');
    const { agent, add } = made;
    await add({ name: '架空の加湿器' });
    await agent.result('add_reminder', { name: '植木に水をやる', repeat: 'daily', time: '07:15' });
    const others = (id: string) => asks(id).filter(([tool]) => !PRICE_TOOLS.includes(tool));
    const missing = crypto.randomUUID();
    const without = await answersOf(agent, missing, others(missing));
    const ids: string[] = [];
    for (const shape of HIDDEN_SHAPES) ids.push(await add(shape));
    ids.push(...(await addBroken(made)));
    const before = await records();
    for (const [index, id] of ids.entries()) {
      expect([index, await answersOf(agent, id, others(id))]).toEqual([index, without]);
    }
    expect(await records()).toEqual(before);
  });

  it('手放した・消した・持ち分のない・見分けられない資産の更新は、ない ID と同じに断る', async () => {
    const made = await ready('prices');
    const { agent, add } = made;
    const ask = async (id: string) => {
      const update = { id, price: 2700, priceOn: '2026-12-25' };
      const { text } = await agent.result('update_assets', { updates: [update] });
      return text.replaceAll(id, 'ID');
    };
    const missing = await ask(crypto.randomUUID());
    const hidden = [
      { ...STOCK, disposedOn: '2026-12-01' },
      { ...FUND, disposedOn: '2026-12-01' },
      { ...STOCK, deletedAt: NOW },
      { ...STOCK, lots: [] },
      { ...STOCK, kind: 'toString' },
      { ...STOCK, format: 2, kind: 'まだ知らない種類' },
    ];
    const ids: string[] = [];
    for (const shape of hidden) ids.push(await add(shape));
    ids.push(...(await addBroken(made)));
    const before = await records();
    for (const [index, id] of ids.entries()) {
      expect([index, await ask(id)]).toEqual([index, missing]);
    }
    expect(await records()).toEqual(before);
    const { text } = await agent.result('list_stale_assets');
    expect(text).not.toContain('unreadable');
  });

  it('返す中身にも、断る文にも、数・買値・持ち主・口座・買った日が出ない', async () => {
    const { agent, add } = await ready('prices', false);
    const ids = [await add(STOCK), await add(GOLD), await add(FUND)];
    const seen: string[] = [(await agent.result('list_stale_assets')).text];
    const inputs = [
      {},
      { price: 999_999_999, priceOn: '2026-12-25' },
      { price: 1, priceOn: '2026-12-25' },
      { price: 2700, priceOn: '2020-01-01' },
      { price: 2700, priceOn: '2030-01-01' },
      { ratePercent: 1.5 },
      { dividends: [{ amount: 1, month: 3 }] },
      { payoutRatio: 30 },
      { profile: '架空の会社の説明。' },
      { dates: [{ on: '2026-10-13', price: 1 }] },
      { dates: [{ on: '2026-10-13', price: 999_999_999, priceChecked: true }] },
      { dates: [{ on: '2026-10-13', none: true }] },
      { dates: [{ on: '2000-01-01', price: 25_000 }] },
      {
        price: 25_000,
        priceOn: '2026-12-25',
        dates: [{ on: '2026-11-10', price: 24_000, distribution: 20_000 }],
      },
      { price: 25_000, priceOn: '2026-12-25' },
    ];
    for (const id of ids) {
      for (const input of inputs) {
        const answer = await agent.result('update_assets', { updates: [{ id, ...input }] });
        seen.push(answer.text.replaceAll(id, 'ID'));
      }
    }
    seen.push((await agent.result('list_stale_assets')).text);
    const all = seen.join('\n');
    for (const secret of SECRETS) expect(all).not.toContain(secret);
  });

  it('積立の日の値段を入れられ、持ち分は変わらず、記録した中身は返さない', async () => {
    const { agent, add, account } = await ready('prices');
    const id = await add(FUND);
    const before = await openRecord(account, id);
    const { text } = await agent.result('update_assets', {
      updates: [{ id, dates: [{ on: '2026-10-13', price: 24_000 }] }],
    });
    expect(text).toContain('"updated":true');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    const after = await openRecord(account, id);
    expect(after.trades).toHaveLength(1);
    expect(after.lots?.[0]?.holder).toBe(before.lots?.[0]?.holder);
    expect(after.lots?.[0]?.plans).toEqual(before.lots?.[0]?.plans);
  });
});

describe('回数を数えた後に範囲が変わったら', () => {
  /** 道具がはじめに行う batch (回数を数える) の後に、範囲を変える */
  function afterCount(
    { server }: Awaited<ReturnType<typeof ready>>,
    action: () => Promise<unknown>,
  ) {
    const { DB } = server.env;
    let isDone = false;
    server.env.DB = {
      prepare: (query: string) => DB.prepare(query),
      batch: async (statements: D1PreparedStatement[]) => {
        const results = await DB.batch(statements);
        if (!isDone) {
          isDone = true;
          await action();
        }
        return results;
      },
    } as unknown as D1Database;
  }

  it.each([
    ['record_trade', { name: STOCK.name, kind: 'buy', quantity: 1, price: 100 }],
    ['record_stock_split', { name: STOCK.name, on: '2026-12-01', from: 1, to: 2 }],
    ['set_fund_plan', { name: STOCK.name, monthly: { amount: 1000, day: 1 } }],
    ['add_product', { kind: 'asset', name: STOCK.name, asset: STOCK.asset }],
    ['update_product', { version: 9, name: '別の名前' }],
    ['delete_product', { version: 1, name: '違う名前' }],
    ['update_assets', { price: 2700, priceOn: '2026-12-25' }],
    ['update_prices', { price: 2700, priceOn: '2026-12-25' }],
  ] as const)('%s は、資産の中身を返さない', async (tool, input) => {
    const made = await ready('all');
    const { agent, add } = made;
    const id = await add(STOCK);
    const before = await records();
    afterCount(made, () => narrowTo('none'));
    const args =
      tool === 'update_assets'
        ? { updates: [{ id, ...input }] }
        : tool === 'update_prices'
          ? { prices: [{ id, ...input }] }
          : tool === 'update_product' || tool === 'delete_product'
            ? { id, ...input }
            : input;
    const { text } = await agent.result(tool, args);
    expect(text).toContain(NARROWED);
    for (const secret of [...SECRETS, STOCK.name]) expect(text).not.toContain(secret);
    expect(await records()).toEqual(before);
  });

  it.each(PRICE_TOOLS)(
    '値段の更新だけから「見せない」に狭められたら、%s は読まず、書かない',
    async (tool) => {
      const made = await ready('prices');
      const { agent, add } = made;
      const id = await add(STOCK);
      const before = await records();
      afterCount(made, () => narrowTo('none'));
      const update = { id, price: 2700, priceOn: '2026-12-25' };
      const { text } = await agent.result(
        tool,
        tool === 'list_stale_assets'
          ? {}
          : { [tool === 'update_assets' ? 'updates' : 'prices']: [update] },
      );
      expect(text).toContain(NARROWED);
      expect(text).not.toContain(STOCK.name);
      expect(await records()).toEqual(before);
    },
  );

  it('広げられても、その要求には、はじめの範囲のまま答える', async () => {
    const made = await ready('none');
    const { agent, add } = made;
    await add(STOCK);
    afterCount(made, () => narrowTo('all'));
    const { text, isError } = await agent.result('find_products');
    expect(isError).toBe(false);
    expect(text).not.toContain(STOCK.name);
  });
});

describe('共有の保管庫の資産', () => {
  it.each(['none', 'prices'] as const)(
    '%s のトークンは、書けず、知らせも残らず、資産がないのと同じになる',
    async (assetScope) => {
      const { owner, guest, vault } = await setUpShared({}, ON);
      const agent = await connectShared(guest, { canAdd: true, canDelete: true, assetScope });
      await addShared(owner, { name: '架空の加湿器' });
      const where = { vault };
      await agent.result('add_reminder', {
        ...{ name: '植木に水をやる', repeat: 'daily', time: '07:15' },
        ...where,
      });
      const others = (id: string) =>
        asks(id, where).filter(([tool]) => assetScope === 'none' || !PRICE_TOOLS.includes(tool));
      const missing = crypto.randomUUID();
      const without = await answersOf(agent, missing, others(missing));
      const notices = await noticesOf(owner);
      for (const shape of [
        STOCK,
        { ...STOCK, format: 2 },
        { ...STOCK, disposedOn: '2026-12-01' },
      ]) {
        const id = await addShared(owner, shape);
        const before = await openShared(owner, id);
        expect(await answersOf(agent, id, others(id))).toEqual(without);
        expect(await openShared(owner, id)).toEqual(before);
      }
      expect(await noticesOf(owner)).toEqual(notices);
    },
  );
});

describe('範囲の API を攻める', () => {
  const change = (scope: unknown, more: object = {}) => ({ change: 'assets', scope, ...more });
  const saved = (id: string) =>
    env.DB.prepare('SELECT asset_scope FROM agent_tokens WHERE id = ?')
      .bind(id)
      .first('asset_scope');

  it('形の違う要求は断り、範囲は変わらない', async () => {
    const { browser, id, account } = await ready('none');
    const { authKey } = account.request;
    for (const body of [
      change('ALL', { authKey }),
      change(null, { authKey }),
      change(['all'], { authKey }),
      change(undefined, { authKey }),
      change('all', { authKey, extra: 1 }),
      change('all', { authKey: 1 }),
      change('all', { authKey: '' }),
      change('none', { assetScope: 'all' }),
      { change: 'asset', scope: 'all', authKey },
    ]) {
      await expectError(await changeToken(browser, id, body), 400, 'invalid_request');
    }
    expect(await saved(id)).toBe('none');
  });

  it('証しがなければ、「見せない」から、どちらの広い範囲にもできない', async () => {
    const { browser, id } = await ready('none');
    for (const scope of ['prices', 'all']) {
      await expectError(await changeToken(browser, id, change(scope)), 403, 'proof_rejected');
    }
    expect(await saved(id)).toBe('none');
  });

  it('エージェントのトークンと、ほかのサイトからは、広げられない', async () => {
    const { server, browser, id, agent, account } = await ready('none');
    const body = JSON.stringify(change('all', { authKey: account.request.authKey }));
    const send = (headers: Record<string, string>) =>
      server.fetch(`${TOKENS}/${id}`, { method: 'PUT', headers, body });
    const json = { 'Content-Type': 'application/json' };
    const bearer = await send({
      ...json,
      Origin: ORIGIN,
      Authorization: `Bearer ${agent.token}`,
    });
    expect(bearer.status).toBe(401);
    const foreign = await browser.send(`${TOKENS}/${id}`, {
      method: 'PUT',
      headers: { ...json, Origin: 'https://example.invalid' },
      body,
    });
    expect(foreign.status).toBe(403);
    expect(await saved(id)).toBe('none');
  });

  it('ほかの人の証し、期限の切れたトークン、やめたトークンでは変えられない', async () => {
    const { sent, server, browser, id, account } = await ready('prices');
    const other = await register(server, sent, OTHER_ALLOWED);
    const theirs = { authKey: other.account.request.authKey };
    await expectError(await changeToken(browser, id, change('all', theirs)), 403, 'proof_rejected');
    await expectError(
      await changeToken(other.browser, id, change('all', theirs)),
      404,
      'not_found',
    );
    const mine = { authKey: account.request.authKey };
    await run('UPDATE agent_tokens SET expires_at = 1 WHERE id = ?', id);
    await expectError(await changeToken(browser, id, change('all', mine)), 404, 'not_found');
    await expectError(await changeToken(browser, id, change('none')), 404, 'not_found');
    await stopToken(browser, id);
    expect(await saved(id)).toBe('prices');
  });

  it('広げると狭めるが同時に来ても、どちらかの値になり、後からの狭めは効く', async () => {
    const { browser, id, account } = await ready('prices');
    const { authKey } = account.request;
    for (let round = 0; round < 5; round += 1) {
      const [widened, narrowed] = await Promise.all([
        changeToken(browser, id, change('all', { authKey })),
        changeToken(browser, id, change('none')),
      ]);
      expect([widened.status, narrowed.status]).toEqual([204, 204]);
      expect(['all', 'none']).toContain(await saved(id));
      expect((await changeToken(browser, id, change('none'))).status).toBe(204);
      expect(await saved(id)).toBe('none');
      // 証しを付けた要求の送り直しでなければ、戻らない
      await expectError(await changeToken(browser, id, change('all')), 403, 'proof_rejected');
    }
  });

  it('作る要求の送り直しは、狭めた後でも、範囲を戻さない', async () => {
    const { browser, id, body } = await ready('all');
    expect((await changeToken(browser, id, change('none'))).status).toBe(204);
    const resent = await browser.post(TOKENS, body);
    expect(resent.status).not.toBe(500);
    expect(await saved(id)).toBe('none');
  });

  it('範囲の列が NULL のトークンは、道具を呼んでも NULL のままで、見せない', async () => {
    const { agent, id, library, account } = await ready(null);
    await addProduct(library, account, newProduct(STOCK));
    const { text } = await agent.result('find_products');
    expect(text).not.toContain(STOCK.name);
    expect(await saved(id)).toBeNull();
  });
});
