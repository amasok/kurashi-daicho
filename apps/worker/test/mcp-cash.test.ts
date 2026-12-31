// 現金・預金を、エージェントが見る・足す・残高を入れる (docs/assets.md の「現金・預金」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const CASH = {
  ...{ format: 5, kind: 'asset', name: 'ほしぞら生活費', nickname: 'ふだん用' },
  asset: { type: 'cash', holder: 'はると' },
  balances: [
    { on: '2026-12-01', amount: 183_257, checkedAt: NOW - 25 * 24 * HOUR },
    { on: '2026-12-18', amount: 241_913, checkedAt: NOW - 8 * 24 * HOUR },
  ],
};
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp' } },
  lots: [{ id: '000000000001', quantity: 100, cost: 2000 }],
  quotes: [{ on: '2026-12-25', price: 2650, checkedAt: NOW }],
};
interface Listed {
  readonly assets: { readonly stale: string[]; readonly [key: string]: unknown }[];
  readonly unreadable?: number;
  readonly message: string;
}

async function start(fields: object = CASH) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const by = async (options: object) =>
    new Agent(server, (await connect(browser, account, options)).text);
  const update = async (input: object, from = agent) =>
    (await from.result('update_assets', { updates: [{ id, ...input }] })).text;
  return { ...made, id, by, update, saved: () => openRecord(account, id) };
}
const list = (agent: Agent) => agent.read<Listed>('list_stale_assets');
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');

describe('残高の更新', () => {
  it('7 日たったものを、額を出さずに頼み、1 回で入れると、前の残高と差が返る', async () => {
    const { agent, id, update, saved } = await start();
    const { assets, message } = await list(agent);
    expect(assets).toEqual([
      {
        ...{ id, name: 'ほしぞら生活費', nickname: 'ふだん用', type: 'cash', holder: 'はると' },
        ...{ currency: 'jpy', lastOn: '2026-12-18', stale: ['balance'] },
      },
    ]);
    expect(message).toContain('balanceOn');
    const text = await update({ balance: 201_900, balanceOn: '2026-12-26' });
    expect(text).toContain(
      '"balance":{"amount":201900,"on":"2026-12-26","previous":{"amount":241913,"on":"2026-12-18"},"change":-40013}',
    );
    const after = await saved();
    expect(after).toMatchObject({ format: 5, asset: CASH.asset });
    expect(after.balances).toEqual([
      ...CASH.balances,
      { on: '2026-12-26', amount: 201_900, checkedAt: NOW },
    ]);
    expect(after.agent?.unchecked).toEqual(['balance:2026-12-26']);
    expect((await list(agent)).assets).toEqual([]);
    // 送り直しは、書かない
    expect(await update({ balance: 201_900, balanceOn: '2026-12-26' })).toContain(
      '"unchanged":true',
    );
    expect(await version(id)).toBe(2);
  });

  it('人が同じ日に入れた残高を書き換えたら、確かめてもらう印も付ける', async () => {
    const { update, saved } = await start();
    await update({ balance: 5, balanceOn: '2026-12-18' });
    expect((await saved()).agent?.unchecked).toEqual([
      ...['balance:2026-12-18', 'ask:balance:2026-12-18'],
    ]);
  });

  it('額が同じでも、確かめた日を進める。0 円も、桁の違う額も断らない', async () => {
    const { agent, update, saved } = await start();
    expect(await update({ balance: 241_913, balanceOn: '2026-12-18' })).toContain('"change":0');
    expect((await saved()).balances?.at(-1)?.checkedAt).toBe(NOW);
    expect((await list(agent)).assets).toEqual([]);
    expect(await update({ balance: 0, balanceOn: '2026-12-26' })).toContain('"change":-241913');
    expect((await saved()).balances?.at(-1)?.amount).toBe(0);
    expect(await update({ balance: 9_999_999_999, balanceOn: '2026-12-26' })).toContain(
      '"updated":true',
    );
  });

  it('送り直しても、書く前の残高との差を返す', async () => {
    const { update } = await start();
    const given = { balance: 2_419_130, balanceOn: '2026-12-26' };
    const compared = '"previous":{"amount":241913,"on":"2026-12-18"},"change":2177217}';
    expect(await update(given)).toContain(compared);
    const again = await update(given);
    expect(again).toContain('"unchanged":true');
    expect(again).toContain(compared);
  });

  it('まだ残高のないものも頼み、差は返さない', async () => {
    const { agent, update } = await start({ ...CASH, balances: undefined });
    expect((await list(agent)).assets).toMatchObject([{ stale: ['balance'] }]);
    const text = await update({ balance: 5, balanceOn: '2026-12-26' });
    expect(text).toContain('"balance":{"amount":5,"on":"2026-12-26"}');
  });

  it.each([
    [{ balance: -1, balanceOn: '2026-12-26' }, '引数が違います'],
    [{ balance: 1.5, balanceOn: '2026-12-26' }, '引数が違います'],
    [{ balance: 10_000_000_000, balanceOn: '2026-12-26' }, '引数が違います'],
    [{ balance: 1 }, '引数が違います'],
    [{ balanceOn: '2026-12-26' }, '引数が違います'],
    [{ balance: 1, balanceOn: '2026-12-27' }, '先の日付は記録できません'],
    [{ balance: 1, balanceOn: '2026-12-17' }, '"lastBalance":{"amount":241913,"on":"2026-12-18"}'],
    [{ balance: 1, balanceOn: '2026-12-26', currency: 'usd' }, '"updated":false'],
    [{ balance: 1, balanceOn: '2026-12-26', profile: '銀行。' }, 'これは現金・預金か MMF なので'],
    [{ price: 1, priceOn: '2026-12-26' }, 'これは現金・預金か MMF なので'],
  ])('%j は、書かずに断る', async (input, expected) => {
    const { id, update } = await start();
    expect(await update(input)).toContain(expected);
    expect(await version(id)).toBe(1);
  });

  const given = { balance: 1, balanceOn: '2026-12-26' };
  it('現金でないものには入れない', async () => {
    const stock = await start(STOCK);
    expect(await stock.update(given)).toContain('これは現金・預金でも MMF でもない');
  });

  it('手放したものには入れず、頼みもしない', async () => {
    const gone = await start({ ...CASH, disposedOn: '2026-12-20' });
    expect(await gone.update(given)).toContain('"updated":false');
    expect((await list(gone.agent)).assets).toEqual([]);
  });

  it('値段の道具と売買の道具では書けない', async () => {
    const { agent, id } = await start();
    const prices = [{ id, price: 1, priceOn: '2026-12-26' }];
    expect((await agent.result('update_prices', { prices })).text).toContain('これは現金・預金');
    const trade = { id, kind: 'buy', quantity: 1, price: 1 };
    expect((await agent.result('record_trade', trade)).text).toContain('これは現金・預金');
    expect(await version(id)).toBe(1);
  });
});

describe('見る', () => {
  it('残高・前との差・記録を返し、値段や持ち分の項目は返さない', async () => {
    const { agent, id } = await start();
    const shown = await agent.read<object>('get_product', { id });
    expect(shown).toMatchObject({
      asset: { type: 'cash', holder: 'はると', currency: 'jpy' },
      balance: { amount: 241_913, on: '2026-12-18' },
      balanceChange: { amount: 58_656, from: '2026-12-01' },
      total: { value: 241_913 },
    });
    for (const name of ['quote', 'quotes', 'lots', 'dividends', 'benefits']) {
      expect(shown).not.toHaveProperty(name);
    }
    const { products } = await agent.read('find_products', { query: 'はると' });
    expect(products).toMatchObject([{ id, balance: { amount: 241_913 } }]);
  });
});

describe('足す・直す', () => {
  const adding = (asset: object, more: object = {}) => ({
    ...{ kind: 'asset', name: '貯金', asset: { type: 'cash', ...asset }, ...more },
  });

  it('口座の呼び方・持ち主・残高で足せる。残高は後でもよい', async () => {
    const { agent, account } = await start();
    const { product } = await agent.read<{ product: { id: string } }>(
      'add_product',
      adding({ holder: 'みお', balance: 0, balanceOn: '2026-12-26' }),
    );
    expect(await openRecord(account, product.id)).toMatchObject({
      ...{ format: 5, name: '貯金', asset: { type: 'cash', holder: 'みお' } },
      balances: [{ on: '2026-12-26', amount: 0, checkedAt: NOW }],
    });
    const later = await agent.read<{ added: boolean }>('add_product', {
      ...{ kind: 'asset', name: '旅行の積立用', asset: { type: 'cash' } },
    });
    expect(later.added).toBe(true);
  });

  it.each([
    [adding({ balance: 1 }), '引数が違います'],
    [adding({ balance: -1, balanceOn: '2026-12-26' }), '引数が違います'],
    [adding({ balance: 1, balanceOn: '2026-12-27' }), '先の日付'],
    [adding({ holder: '口座 1234567' }), '口座番号'],
    [adding({}, { name: '貯金 123-4567' }), '口座番号'],
    [adding({}, { nickname: '１２３４５６７' }), '口座番号'],
    [adding({}, { note: '普通 1234567' }), '口座番号'],
    [
      adding({}, { links: [{ type: 'other', name: '普通 1234567', url: 'https://example.com/' }] }),
      '口座番号',
    ],
    [adding({ currency: 'usd', sector: '銀行' }), '組み合わせが違います'],
    [adding({ sector: '銀行' }), '組み合わせが違います'],
    [adding({}, { lots: [{ quantity: 1 }] }), '組み合わせが違います'],
    [
      { ...adding({}), asset: { type: 'stock-jp', balance: 1, balanceOn: '2026-12-26' } },
      '組み合わせが違います',
    ],
    [{ ...adding({}), asset: { type: 'stock-jp', holder: 'みお' } }, '組み合わせが違います'],
  ])('%j は足さない', async (input, expected) => {
    const { agent } = await start();
    expect(await agent.result('add_product', input)).toMatchObject({
      ...{ isError: true, text: expect.stringContaining(expected) as string },
    });
    const count = env.DB.prepare('SELECT COUNT(*) AS count FROM products');
    expect(await count.first('count')).toBe(1);
  });

  it('名前を直しても、持ち主と残高は消えない。番号は断り、種類は替えられない', async () => {
    const { by, id, saved } = await start();
    const agent = await by({ canDelete: true });
    const edit = async (change: object) =>
      (await agent.result('update_product', { id, version: await version(id), ...change })).text;
    await edit({ name: '家のお金' });
    expect(await saved()).toMatchObject({ name: '家のお金', ...{ asset: CASH.asset } });
    await edit({ asset: { holder: 'みお' } });
    expect((await saved()).asset).toEqual({ type: 'cash', holder: 'みお' });
    expect((await saved()).balances).toEqual(CASH.balances);
    expect(await edit({ name: '普通 1234567' })).toContain('口座番号');
    expect(await edit({ asset: { type: 'crypto' } })).toContain('種類は変えられません');
    expect(await edit({ lots: [{ quantity: 1 }] })).toContain('組み合わせが違います');
    expect(await edit({ dividends: [{ amount: 1, month: 3 }] })).not.toContain('"updated":true');
    await edit({ asset: { holder: null } });
    expect((await saved()).asset).toEqual({ type: 'cash' });
  });
});

it('人が打った続く数字は、送り返しても断らず、ほかの項目を直せる', async () => {
  const link = { id: crypto.randomUUID(), type: 'other', url: 'https://example.com/' };
  const { agent, id, saved } = await start({
    ...{ ...CASH, name: '貯金 2026-12-31', links: [{ ...link, name: '控え 2026-12-31' }] },
  });
  const edit = async (change: object) =>
    (await agent.result('update_product', { id, version: await version(id), ...change })).text;
  await edit({
    ...{ name: '貯金 2026-12-31', nickname: 'ふだん' },
    links: [{ id: link.id, name: '控え 2026-12-31' }],
  });
  expect(await saved()).toMatchObject({ name: '貯金 2026-12-31', nickname: 'ふだん' });
  expect(await edit({ name: '貯金 1234567' })).toContain('口座番号');
  expect(await edit({ links: [{ id: link.id, name: '普通 1234567' }] })).toContain('口座番号');
});

describe('資産をすべては見せないトークン', () => {
  const given = { balance: 1, balanceOn: '2026-12-26' };
  /** 道具ごとの呼び方。`id` には、現金・預金か、どこにもないものを入れる */
  const CALLS = (id: string) =>
    [
      ['find_products', {}],
      ['find_products', { query: 'ほしぞら' }],
      ['get_product', { id }],
      ['update_product', { id, version: 1, name: '別の名前' }],
      ['update_product', { id, version: 1, asset: { holder: 'みお' } }],
      ['add_product', { kind: 'asset', name: CASH.name, asset: { type: 'cash' } }],
      ['record_stock_split', { id, on: '2026-12-01', from: 1, to: 2 }],
      ['set_fund_plan', { id, monthly: { stop: true } }],
      ['delete_product', { id, version: 1, name: CASH.name }],
      ['record_trade', { id, kind: 'buy', quantity: 1, price: 1 }],
      ['record_purchase', { id, price: 1 }],
      ['update_assets', { updates: [{ id, ...given }] }],
      ['update_assets', { updates: [{ id, price: 1, priceOn: '2026-12-26' }] }],
      ['update_assets', { updates: [{ id, profile: '銀行。' }] }],
      ['update_prices', { prices: [{ id, price: 1, priceOn: '2026-12-26' }] }],
      ['list_stale_assets', {}],
    ] as const;

  it.each(['prices', 'none'] as const)(
    '範囲が %s なら、どの道具の答えも、登録していないときと同じで、書けない',
    async (assetScope) => {
      const { by, id, server, browser, account } = await start();
      const agent = await by({ assetScope, canDelete: true });
      const none = crypto.randomUUID();
      const real = [];
      for (const [tool, input] of CALLS(id)) {
        real.push([tool, (await agent.result(tool, input)).text.replaceAll(id, 'ID')]);
      }
      expect(await version(id)).toBe(1);
      expect(JSON.stringify(real)).not.toMatch(/はると|241913|183257|ふだん用|"unreadable"/);
      await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
      const other = new Agent(
        server,
        (await connect(browser, account, { assetScope, canDelete: true })).text,
      );
      const missing = [];
      for (const [tool, input] of CALLS(none)) {
        missing.push([tool, (await other.result(tool, input)).text.replaceAll(none, 'ID')]);
      }
      expect(real).toEqual(missing);
    },
  );
});
