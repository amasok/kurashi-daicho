// ドルの口座を、エージェントが見る・足す・残高を入れる (docs/assets.md の「現金・預金」)。値もレートも架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const CASH = {
  ...{ format: 5, kind: 'asset', name: 'ほしぞらドル口座' },
  asset: { type: 'cash', holder: 'はると', currency: 'usd' },
  balances: [
    { on: '2026-12-01', amount: 1000.1, checkedAt: NOW - 25 * 24 * HOUR },
    { on: '2026-12-18', amount: 1250.25, checkedAt: NOW - 8 * 24 * HOUR },
  ],
};
const YEN = { ...CASH, asset: { type: 'cash' }, balances: [{ ...CASH.balances[0], amount: 500 }] };

async function start(fields: object = CASH, options: object = { canDelete: true }) {
  const made = await setUp();
  await env.DB.prepare("INSERT INTO usd_rates (day, sen) VALUES ('2026-12-24', 16000)").run();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, options)).text);
  const id = await addProduct(library, account, fields);
  const update = async (input: object) =>
    (await agent.result('update_assets', { updates: [{ id, ...input }] })).text;
  return { ...made, agent, id, update, saved: () => openRecord(account, id) };
}
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');

describe('見る', () => {
  it('通貨と、ドルの残高・差と、いまのレートでの円を返す', async () => {
    const { agent, id } = await start();
    const total = { value: 1250.25 };
    const totalInYen = { value: 200_040, usdRate: 160, rateOn: '2026-12-24' };
    expect(await agent.read('get_product', { id })).toMatchObject({
      asset: { type: 'cash', holder: 'はると', currency: 'usd' },
      balance: { amount: 1250.25, on: '2026-12-18' },
      balanceChange: { amount: 250.15, from: '2026-12-01' },
      ...{ total, totalInYen },
    });
    const { products } = await agent.read<{ products: object[] }>('find_products', {});
    expect(products).toMatchObject([{ asset: { currency: 'usd' }, total, totalInYen }]);
    await env.DB.prepare('DELETE FROM usd_rates').run();
    expect(await agent.read('get_product', { id })).not.toHaveProperty('totalInYen');
  });

  it('更新を頼むときに、通貨を返し、額は返さない', async () => {
    const { agent } = await start();
    const { assets } = await agent.read<{ assets: object[] }>('list_stale_assets');
    expect(assets).toMatchObject([{ currency: 'usd', lastOn: '2026-12-18', stale: ['balance'] }]);
    expect(JSON.stringify(assets)).not.toContain('1250');
  });
});

describe('残高を入れる', () => {
  it('currency を付けたドルの額を受け、前の残高と差をドルで返す', async () => {
    const { update, saved } = await start();
    const text = await update({ balance: 1300.35, balanceOn: '2026-12-26', currency: 'usd' });
    expect(text).toContain(
      '"balance":{"amount":1300.35,"on":"2026-12-26","previous":{"amount":1250.25,"on":"2026-12-18"},"change":50.1,"currency":"usd"}',
    );
    const after = await saved();
    expect(after).toMatchObject({ format: 5, asset: CASH.asset });
    expect(after.balances?.at(-1)).toEqual({ on: '2026-12-26', amount: 1300.35, checkedAt: NOW });
  });

  it.each([
    [{ balance: 1300 }, 'この資産の currency は usd です'],
    [{ balance: 1300, currency: 'jpy' }, 'この資産の currency は usd です'],
    [{ balance: 1300.5 }, '引数が違います'],
    [{ balance: 1.005, currency: 'usd' }, '引数が違います'],
    [{ balance: -1, currency: 'usd' }, '引数が違います'],
    [
      { balance: 1, currency: 'usd', balanceOn: '2026-12-17' },
      '"lastBalance":{"amount":1250.25,"on":"2026-12-18","currency":"usd"}',
    ],
  ])('%j は、書かずに断る', async (input, expected) => {
    const { id, update } = await start();
    expect(await update({ balanceOn: '2026-12-26', ...input })).toContain(expected);
    expect(await version(id)).toBe(1);
  });

  it('円の口座に、ドルの残高は入れない', async () => {
    const { id, update } = await start(YEN);
    const given = { balance: 12.5, balanceOn: '2026-12-26', currency: 'usd' };
    const text = await update(given);
    expect(text).toContain('この資産の currency は jpy です');
    expect(text).toContain('ドルの預金なら、別の口座として');
    expect(await version(id)).toBe(1);
  });
});

describe('足す・直す', () => {
  const add = (asset: object) => ({
    kind: 'asset',
    name: '貯金',
    asset: { type: 'cash', ...asset },
  });

  it('ドルの口座を足せる。直しても、通貨と残高は変わらない', async () => {
    const { agent, account, id, saved } = await start();
    const given = { currency: 'usd', balance: 20.05, balanceOn: '2026-12-26' };
    const { product } = await agent.read<{ product: { id: string } }>('add_product', add(given));
    expect(product).toMatchObject({ asset: { currency: 'usd' }, totalInYen: { value: 3208 } });
    expect(await openRecord(account, product.id)).toMatchObject({
      ...{ format: 5, asset: { type: 'cash', currency: 'usd' } },
      balances: [{ on: '2026-12-26', amount: 20.05 }],
    });
    await agent.result('update_product', { id, version: 1, asset: { holder: 'みお' } });
    expect(await saved()).toMatchObject({
      ...{ asset: { ...CASH.asset, holder: 'みお' }, balances: CASH.balances },
    });
  });

  it('currency のない小数の残高は、足さない', async () => {
    const { agent } = await start();
    const input = add({ balance: 20.05, balanceOn: '2026-12-26' });
    expect((await agent.result('add_product', input)).text).toContain('引数が違います');
  });
});

it('値段の更新だけの範囲では、ドルの口座があることも伝えない', async () => {
  const { agent, id, update } = await start(CASH, { assetScope: 'prices' });
  expect(await agent.read('list_stale_assets')).toMatchObject({ assets: [] });
  const none = crypto.randomUUID();
  const given = { price: 1, priceOn: '2026-12-26', currency: 'usd' };
  const other = await agent.result('update_assets', { updates: [{ id: none, ...given }] });
  expect((await update(given)).replaceAll(id, 'ID')).toBe(other.text.replaceAll(none, 'ID'));
  expect(await update({ balance: 1.5, balanceOn: '2026-12-26', currency: 'usd' })).toContain(
    '値段などの更新だけ',
  );
  expect(await version(id)).toBe(1);
});
