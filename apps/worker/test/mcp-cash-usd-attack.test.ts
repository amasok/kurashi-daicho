// ドルの口座を壊しにいく。送り直し、書く直前の通貨の替え、上限、間引き、ほかの道具。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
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

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const held = (amount: number, on: string) => ({ on, amount, checkedAt: NOW - 25 * 24 * HOUR });
const DOLLARS = {
  ...{ format: 5, kind: 'asset', name: 'ほしぞらドル口座' },
  asset: { type: 'cash', currency: 'usd' },
};
const CASH = { ...DOLLARS, balances: [held(0.1, '2026-12-18')] };
const YEN = { ...DOLLARS, asset: { type: 'cash' } };

async function start(fields: object = CASH) {
  const made = await setUp();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const update = async (input: object) =>
    (await agent.result('update_assets', { updates: [{ id, balanceOn: '2026-12-26', ...input }] }))
      .text;
  return { ...made, agent, id, update, saved: () => openRecord(account, id) };
}
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');

describe('ドルの残高の境目', () => {
  it('応答を失って送り直しても書き直さず、前の残高と差はドルで返す', async () => {
    const { id, update } = await start();
    const given = { balance: 0.3, currency: 'usd' };
    await update(given);
    const again = await update(given);
    expect(again).toContain('"unchanged":true');
    expect(again).toContain(
      '"balance":{"amount":0.3,"on":"2026-12-26","previous":{"amount":0.1,"on":"2026-12-18"},"change":0.2,"currency":"usd"}',
    );
    expect(await version(id)).toBe(2);
  });

  it.each([0, 0.01, 9_999_999_998.99, 9_999_999_999])(
    '%d ドルは、そのまま入る',
    async (balance) => {
      const { update, saved } = await start();
      await update({ balance, currency: 'usd' });
      expect((await saved()).balances?.at(-1)?.amount).toBe(balance);
    },
  );

  it.each([9_999_999_999.01, 0.1 + 0.2, 1e-7, 1e300, '10', null])(
    '%j ドルは、書かない',
    async (balance) => {
      const { id, update } = await start();
      await update({ balance, currency: 'usd' });
      expect(await version(id)).toBe(1);
    },
  );

  it.each(['USD', 'eur', '', null])('currency が %j なら、書かない', async (currency) => {
    const { id, update } = await start();
    await update({ balance: 10, currency });
    expect(await version(id)).toBe(1);
  });

  it('40 個を超えて間引いても、セントと通貨は変わらない', async () => {
    const balances = Array.from({ length: 40 }, (_, index) => {
      const on = new Date(Date.UTC(2023, index, 15)).toISOString().slice(0, 10);
      return held(index + 0.07, on);
    });
    const { update, saved } = await start({ ...DOLLARS, balances });
    await update({ balance: 40.07, currency: 'usd' });
    const after = await saved();
    expect(after.asset).toEqual(DOLLARS.asset);
    expect(after.balances?.map(({ amount }) => amount)).toEqual([
      ...balances.slice(1).map(({ amount }) => amount),
      40.07,
    ]);
  });
});

describe('書く直前に、人が口座の通貨を替える', () => {
  it.each([
    [YEN, DOLLARS, { balance: 5000 }, 'この資産の currency は usd です'],
    [DOLLARS, YEN, { balance: 5000, currency: 'usd' }, 'この資産の currency は jpy です'],
  ])('替わる前の通貨の額は、書かない', async (before, after, given, expected) => {
    const made = await start(before);
    const { account, library, id, update, saved } = made;
    beforeWrite(made, async (attempt) => {
      if (attempt !== 1) return;
      await library.write(id, 1, { record: await sealProduct(account, id, newProduct(after), 2) });
    });
    expect(await update(given)).toContain(expected);
    expect((await saved()).balances).toBeUndefined();
    expect(await version(id)).toBe(2);
  });
});

describe('ほかの道具', () => {
  it.each([
    [CASH, 'jpy'],
    [{ ...YEN, balances: [held(5000, '2026-12-18')] }, 'usd'],
  ])('update_product では、通貨を替えられない', async (fields, currency) => {
    const { agent, id, saved } = await start(fields);
    for (const change of [{ currency }, { asset: { currency } }]) {
      await agent.result('update_product', { id, version: 1, note: '架空のメモ', ...change });
    }
    expect((await saved()).asset).toEqual(fields.asset);
    expect((await saved()).note).toBeUndefined();
  });

  it('値段と売買の道具は、ドルの口座も断る', async () => {
    const { agent, id } = await start();
    const prices = [{ id, price: 1, priceOn: '2026-12-26', currency: 'usd' }];
    expect((await agent.result('update_prices', { prices })).text).toContain('これは現金・預金');
    const trade = { id, kind: 'buy', quantity: 1, price: 1, currency: 'usd' };
    expect((await agent.result('record_trade', trade)).text).toContain('これは現金・預金');
    expect(await version(id)).toBe(1);
  });

  it('足すときに currency を jpy にした口座には、通貨を残さない', async () => {
    const { agent, account } = await start();
    const asset = { type: 'cash', currency: 'jpy', balance: 0, balanceOn: '2026-12-26' };
    const input = { kind: 'asset', name: '貯金', asset };
    const { product } = await agent.read<{ product: { id: string } }>('add_product', input);
    expect((await openRecord(account, product.id)).asset).toEqual({ type: 'cash' });
  });

  it('レートがなくても、0 円と返さず、ドルの残高を返す', async () => {
    const { agent, id } = await start({ ...DOLLARS, balances: [held(0, '2026-12-18')] });
    const got = await agent.read('get_product', { id });
    expect(got).toMatchObject({ balance: { amount: 0 }, total: { value: 0 } });
    expect(got).not.toHaveProperty('totalInYen');
  });
});
