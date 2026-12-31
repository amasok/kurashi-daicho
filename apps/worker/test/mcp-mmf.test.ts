// MMF を、エージェントが見る・足す・残高と分配金を入れる (docs/assets.md の「MMF」)。値もレートも架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const MMF = {
  ...{ format: 6, kind: 'asset', name: 'ほしぞら外貨 MMF' },
  asset: {
    ...{ type: 'mmf', holder: 'はると', currency: 'usd', yieldRate: 4200 },
    paid: { yen: 150_000, on: '2026-12-01', balance: 1000 },
  },
  balances: [
    { on: '2026-12-01', amount: 1000, checkedAt: NOW - 25 * 24 * HOUR },
    { on: '2026-12-18', amount: 1003, checkedAt: NOW - 8 * 24 * HOUR },
  ],
  dividendLog: [{ id: '000000000001', on: '2026-12-15', amount: 3.77, received: 3 }],
};

async function start(fields: object = MMF, options: object = { canDelete: true }) {
  const made = await setUp();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, options)).text);
  const id = await addProduct(library, account, fields);
  const update = async (input: object) =>
    (await agent.result('update_assets', { updates: [{ id, ...input }] })).text;
  const edit = async (change: object) =>
    (await agent.result('update_product', { id, version: await version(id), ...change })).text;
  return { ...made, agent, id, update, edit, saved: () => openRecord(account, id) };
}
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');

describe('見る', () => {
  it('残高・利回り・見込み・払った額・分配金を返し、値段や持ち分の項目は返さない', async () => {
    const { agent, id } = await start();
    const shown = await agent.read<{ asset: object }>('get_product', { id });
    expect(shown).toMatchObject({
      asset: {
        ...{ type: 'mmf', holder: 'はると', currency: 'usd', yieldPercent: 4.2 },
        ...{ paidYen: 150_000, paidOn: '2026-12-01' },
      },
      balance: { amount: 1003, on: '2026-12-18' },
      expectedDistribution: { perMonth: 3.51, perYear: 42.13 },
      dividendLog: [{ id: '000000000001', on: '2026-12-15', amount: 3.77, received: 3 }],
    });
    expect(shown.asset).not.toHaveProperty('paidOutdated');
    for (const name of ['quote', 'quotes', 'lots', 'dividends', 'benefits']) {
      expect(shown).not.toHaveProperty(name);
    }
  });

  it('入出金で残高が変わった後の払った額には、印を付ける', async () => {
    const { agent, id } = await start({ ...MMF, dividendLog: undefined });
    expect(await agent.read('get_product', { id })).toMatchObject({
      asset: { paidOutdated: true },
    });
  });

  it('更新を頼むときに、種類と通貨を返し、額は返さない', async () => {
    const { agent } = await start();
    const { assets } = await agent.read<{ assets: object[] }>('list_stale_assets');
    expect(assets).toMatchObject([
      { type: 'mmf', currency: 'usd', lastOn: '2026-12-18', stale: ['balance'] },
    ]);
    expect(JSON.stringify(assets)).not.toMatch(/1003|150000/);
  });
});

describe('残高を入れる', () => {
  it('currency を付けたドルの額を受け、利回りと払った額は変えない', async () => {
    const { update, saved } = await start();
    const text = await update({ balance: 1006.5, balanceOn: '2026-12-26', currency: 'usd' });
    expect(text).toContain('"change":3.5,"currency":"usd"');
    const after = await saved();
    expect(after).toMatchObject({ format: 6, asset: MMF.asset });
    expect(after.balances?.at(-1)).toEqual({ on: '2026-12-26', amount: 1006.5, checkedAt: NOW });
  });

  const given = { balance: 1, balanceOn: '2026-12-26' };
  it.each([
    [given, 'この資産の currency は usd です'],
    [{ ...given, currency: 'usd', profile: '運用会社。' }, 'これは現金・預金か MMF なので'],
    [{ price: 1, priceOn: '2026-12-26', currency: 'usd' }, 'これは現金・預金か MMF なので'],
    [
      { paidDividends: [{ on: '2026-12-25', amount: 1 }], currency: 'usd' },
      'これは現金・預金か MMF なので',
    ],
  ])('%j は、書かずに断る', async (input, expected) => {
    const { id, update } = await start();
    expect(await update(input)).toContain(expected);
    expect(await version(id)).toBe(1);
  });
});

describe('足す', () => {
  const add = (asset: object, more: object = {}) => ({
    ...{ kind: 'asset', name: 'みなも MMF', asset: { type: 'mmf', ...asset }, ...more },
  });

  it('残高だけでも、利回りと払った額を付けても足せる', async () => {
    const { agent, account } = await start();
    const given = { currency: 'usd', balance: 20.05, balanceOn: '2026-12-26' };
    const { product } = await agent.read<{ product: { id: string } }>(
      'add_product',
      add({ ...given, holder: 'みお', yieldPercent: 3.905, paidYen: 3100 }),
    );
    expect(await openRecord(account, product.id)).toMatchObject({
      format: 6,
      asset: {
        ...{ type: 'mmf', currency: 'usd', holder: 'みお', yieldRate: 3905 },
        paid: { yen: 3100, on: '2026-12-26', balance: 20.05 },
      },
      balances: [{ on: '2026-12-26', amount: 20.05 }],
    });
    const plain = { ...add({ ...given, currency: 'jpy', balance: 500 }), name: '円の積立' };
    const yen = await agent.read<{ product: { id: string } }>('add_product', plain);
    const { asset } = await openRecord(account, yen.product.id);
    expect(asset).toEqual({ type: 'mmf' });
  });

  it.each([
    [add({ balance: 1, balanceOn: '2026-12-26' }), 'jpy か usd を必ず渡してください'],
    [add({ currency: 'usd', paidYen: 100 }), '残高がないか 0'],
    [add({ currency: 'usd', paidYen: 100, balance: 0, balanceOn: '2026-12-26' }), '残高がないか 0'],
    [add({ currency: 'usd', paidYen: 0.5 }), '引数が違います'],
    [add({ currency: 'usd', yieldPercent: -1 }), '引数が違います'],
    [add({ currency: 'usd' }, { note: '普通 1234567' }), '口座番号'],
    [add({ currency: 'usd' }, { lots: [{ quantity: 1 }] }), '組み合わせが違います'],
    [add({ currency: 'usd', sector: '債券' }), '組み合わせが違います'],
    [{ ...add({}), asset: { type: 'cash', yieldPercent: 1 } }, '組み合わせが違います'],
    [{ ...add({}), asset: { type: 'fund', paidYen: 1 } }, '組み合わせが違います'],
  ])('%j は足さない', async (input, expected) => {
    const { agent } = await start();
    expect(await agent.result('add_product', input)).toMatchObject({
      ...{ isError: true, text: expect.stringContaining(expected) as string },
    });
    const count = env.DB.prepare('SELECT COUNT(*) AS count FROM products');
    expect(await count.first('count')).toBe(1);
  });
});

describe('直す', () => {
  it('利回りと払った額を直すか、なくせる。払った額は、いまの残高に結び付く', async () => {
    const { edit, saved } = await start();
    await edit({ asset: { paidYen: 155_000, paidOn: '2026-12-18', yieldPercent: 3.8 } });
    expect((await saved()).asset).toEqual({
      ...{ ...MMF.asset, yieldRate: 3800 },
      paid: { yen: 155_000, on: '2026-12-18', balance: 1003 },
    });
    await edit({ asset: { paidYen: null, yieldPercent: null } });
    expect((await saved()).asset).toEqual({ type: 'mmf', holder: 'はると', currency: 'usd' });
    expect((await saved()).balances).toEqual(MMF.balances);
  });

  it('分配金を足せる。同じ月の 2 つ目は断り、ドルのままかを確かめる', async () => {
    const { edit, id, saved } = await start();
    const log = [{ on: '2026-11-30', amount: 3.7, received: 2.95 }];
    expect(await edit({ dividendLog: [{ ...log[0], received: 3 }] })).toContain(
      'この資産の currency は usd です',
    );
    // 丸めて入れ直させないように、通貨の付け方を伝える
    expect(await edit({ dividendLog: log })).toContain('丸めずに');
    expect(await version(id)).toBe(1);
    await edit({ dividendLog: log, currency: 'usd' });
    expect((await saved()).dividendLog).toHaveLength(2);
    const again = [{ on: '2026-11-29', amount: 3.8 }];
    expect(await edit({ dividendLog: again, currency: 'usd' })).toContain('同じ月に入った配当');
    expect(await version(id)).toBe(2);
  });

  it.each([
    [{ asset: { type: 'crypto' } }, '種類は変えられません'],
    [{ lots: [{ quantity: 1 }], currency: 'usd' }, '組み合わせが違います'],
    [{ dividends: [{ amount: 1, month: 3 }], currency: 'usd' }, '組み合わせが違います'],
    [{ name: '普通 1234567' }, '口座番号'],
  ])('%j は、書かずに断る', async (change, expected) => {
    const { edit, id } = await start();
    expect(await edit(change)).toContain(expected);
    expect(await version(id)).toBe(1);
  });

  it('いちばん新しい残高の日と違う額は断り、読んだ額を送り返しても、結び付け直さない', async () => {
    const { edit, id, update, saved } = await start();
    await update({ balance: 5000, balanceOn: '2026-12-26', currency: 'usd' });
    const read = { paidYen: 150_000, paidOn: '2026-12-01' };
    expect(await edit({ asset: { ...read, yieldPercent: 3.9 } })).toContain('残高の日');
    expect(await edit({ asset: { paidYen: 150_000 } })).toContain('paidOn を必ず');
    expect(await edit({ asset: { paidOn: '2026-12-26' } })).toContain('paidOn を必ず');
    expect(await version(id)).toBe(2);
    expect((await saved()).asset).toEqual(MMF.asset);
    await edit({ asset: { paidYen: 790_000, paidOn: '2026-12-26' } });
    expect((await saved()).asset?.paid).toEqual({
      ...{ yen: 790_000, on: '2026-12-26', balance: 5000 },
    });
  });

  it('「削除」の許可がなければ、払った額を空にできない', async () => {
    const { edit, id } = await start(MMF, {});
    await edit({ asset: { paidYen: null } });
    expect(await version(id)).toBe(1);
  });
});

it('値段の更新だけの範囲では、あることも伝えず、書けない', async () => {
  const { agent, id, update } = await start(MMF, { assetScope: 'prices' });
  expect(await agent.read('list_stale_assets')).toMatchObject({ assets: [] });
  const none = crypto.randomUUID();
  const given = { price: 1, priceOn: '2026-12-26', currency: 'usd' };
  const other = await agent.result('update_assets', { updates: [{ id: none, ...given }] });
  expect((await update(given)).replaceAll(id, 'ID')).toBe(other.text.replaceAll(none, 'ID'));
  const balance = { balance: 1.5, balanceOn: '2026-12-26', currency: 'usd' };
  expect(await update(balance)).toContain('値段などの更新だけ');
  expect(await version(id)).toBe(1);
});
