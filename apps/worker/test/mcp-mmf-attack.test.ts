// MMF を、壊しにいく側から確かめる (許可の漏れ・送り直し・競合・変な記録・通貨の取り違え・書く行)。値は架空のもの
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
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const balance = (on: string, amount: number, checkedAt = NOW - 25 * 24 * HOUR) => ({
  ...{ on, amount, checkedAt },
});
const PAID = { yen: 163_481, on: '2026-12-01', balance: 7311.13 };
const MMF = {
  ...{ format: 6, kind: 'asset', name: 'ゆきうさぎ MMF' },
  asset: { type: 'mmf', holder: 'みお', currency: 'usd', yieldRate: 4200, paid: PAID },
  balances: [balance('2026-12-01', 7311.13)],
};
const SHAPES: Record<string, object> = {
  普通: MMF,
  円: { ...MMF, asset: { type: 'mmf' }, balances: [balance('2026-12-01', 731_113)] },
  新しい版: { ...MMF, format: 7 },
  版が違う: { ...MMF, format: 5 },
  版が現金: { ...MMF, asset: { type: 'cash' } },
  払った額が文字: { ...MMF, asset: { ...MMF.asset, paid: { ...PAID, yen: '163481' } } },
  利回りが文字: { ...MMF, asset: { ...MMF.asset, yieldRate: '4.2' } },
  手放した: { ...MMF, disposedOn: '2026-12-20' },
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const given = { balance: 1.5, balanceOn: '2026-12-26', currency: 'usd' };

async function start(fields: object = MMF, overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const made = await setUp(overrides);
  const agent = new Agent(
    made.server,
    (await connect(made.browser, made.account, { canDelete: true })).text,
  );
  const id = await addProduct(made.library, made.account, fields);
  const update = async (input: object) =>
    (await agent.result('update_assets', { updates: [{ id, ...input }] })).text;
  return { ...made, agent, id, update, saved: () => openRecord(made.account, id) };
}
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');
const count = () => env.DB.prepare('SELECT COUNT(*) AS count FROM products').first('count');

const calls = (id: string) =>
  [
    ['find_products', { kind: 'asset' }],
    ['find_products', { query: 'ゆきうさぎ' }],
    ['find_products', { query: 'MMF' }],
    ['get_product', { id }],
    ['record_trade', { id, kind: 'buy', quantity: 1, price: 1, currency: 'usd' }],
    ['record_stock_split', { id, from: 1, to: 2, on: '2026-12-01' }],
    ['set_fund_plan', { id, monthly: { day: 1, amount: 1000, from: '2026-12' } }],
    ['update_prices', { prices: [{ id, price: 1, priceOn: '2026-12-26', currency: 'usd' }] }],
    ['update_assets', { updates: [{ id, price: 1, priceOn: '2026-12-26', priceChecked: true }] }],
    ['update_assets', { updates: [{ id, ...given }] }],
    ['update_product', { id, version: 1, asset: { paidYen: 1, paidOn: '2026-12-01' } }],
    ['update_product', { id, version: 1, asset: { yieldPercent: 1 } }],
    [
      'update_product',
      { id, version: 1, currency: 'usd', dividendLog: [{ on: '2026-12-25', amount: 1 }] },
    ],
    ['delete_product', { id, version: 1 }],
    ['list_stale_assets', {}],
  ] as const;

describe.each(['prices', 'none'] as const)('範囲が %s のトークン', (assetScope) => {
  it.each(Object.keys(SHAPES))('%s の記録があっても、ないときと同じ答え', async (shape) => {
    const made = await start(SHAPES[shape]);
    const agent = new Agent(
      made.server,
      (await connect(made.browser, made.account, { assetScope, canDelete: true })).text,
    );
    const run = async (id: string) => {
      const found = [];
      for (const [tool, input] of calls(id)) {
        found.push([tool, (await agent.result(tool, input)).text.replace(UUID, 'ID')]);
      }
      return found;
    };
    const real = await run(made.id);
    expect(await version(made.id)).toBe(1);
    expect(JSON.stringify(real)).not.toMatch(/163481|163,481|7311|731113|みお/);
    await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(made.id).run();
    expect(await run(crypto.randomUUID())).toEqual(real);
  });
});

describe('おかしな記録を、すべて見せるトークンで開く', () => {
  it.each(Object.keys(SHAPES))(
    '%s でも、道具は答えを返し、おかしな所へは書かない',
    async (shape) => {
      const made = await start(SHAPES[shape]);
      for (const [tool, input] of [
        ['find_products', { kind: 'asset' }],
        ['get_product', { id: made.id }],
        ['list_stale_assets', {}],
      ] as const) {
        const { text } = await made.agent.result(tool, input);
        expect(text).not.toMatch(/internal|TypeError|NaN/);
      }
      if (['新しい版', '版が違う', '版が現金', '払った額が文字', '利回りが文字'].includes(shape)) {
        await made.update(given);
        await made.agent.result('update_product', { id: made.id, version: 1, note: '架空のメモ' });
        expect(await version(made.id)).toBe(1);
      }
    },
  );
});

describe('送り直し', () => {
  it('同じ残高を 2 度渡しても、書くのは 1 度で、払った額は結び付け直さない', async () => {
    const { update, saved, id } = await start();
    const input = { balance: 8000, balanceOn: '2026-12-26', currency: 'usd' };
    await update(input);
    expect(await update(input)).toContain('"unchanged":true');
    expect(await version(id)).toBe(2);
    expect((await saved()).asset?.paid).toEqual(PAID);
  });

  it('同じ MMF を 2 度足しても、1 つだけ', async () => {
    const { agent } = await start();
    const input = {
      ...{ kind: 'asset', name: 'みなも MMF' },
      asset: { type: 'mmf', currency: 'usd', balance: 20, balanceOn: '2026-12-26', paidYen: 3100 },
    };
    expect((await agent.result('add_product', input)).text).toContain('"added":true');
    expect((await agent.result('add_product', input)).text).not.toContain('"added":true');
    expect(await count()).toBe(2);
  });

  it('同じ版で分配金を 2 度足しても、1 件だけ', async () => {
    const { agent, id, saved } = await start();
    const input = {
      ...{ id, version: 1, currency: 'usd' },
      dividendLog: [{ on: '2026-12-25', amount: 25.6, received: 20.4 }],
    };
    await agent.result('update_product', input);
    await agent.result('update_product', input);
    expect((await saved()).dividendLog).toHaveLength(1);
    expect(await version(id)).toBe(2);
  });
});

describe('書く直前に、人が変える', () => {
  const rewrite = async (made: Awaited<ReturnType<typeof start>>, fields: object) => {
    const record = await sealProduct(made.account, made.id, newProduct(fields), 2);
    await made.library.write(made.id, 1, { record });
  };

  it('残高を入れる間に直した、払った額と利回りは、残る', async () => {
    const made = await start();
    const asset = { ...MMF.asset, yieldRate: 3905, paid: { ...PAID, yen: 171_592 } };
    beforeWrite(made, (attempt) =>
      attempt === 1 ? rewrite(made, { ...MMF, asset }) : Promise.resolve(),
    );
    await made.update({ balance: 8000, balanceOn: '2026-12-26', currency: 'usd' });
    expect((await made.saved()).asset).toEqual(asset);
    expect((await made.saved()).balances?.at(-1)?.amount).toBe(8000);
  });

  it('払った額を渡す間に残高が変わったら、新しい残高に黙って結び付けない', async () => {
    const made = await start();
    const balances = [...MMF.balances, balance('2026-12-26', 100, NOW)];
    beforeWrite(made, (attempt) =>
      attempt === 1 ? rewrite(made, { ...MMF, balances }) : Promise.resolve(),
    );
    await made.agent.result('update_product', {
      ...{ id: made.id, version: 1 },
      asset: { paidYen: 170_000, paidOn: '2026-12-01' },
    });
    expect((await made.saved()).asset?.paid).toEqual(PAID);
    expect(await version(made.id)).toBe(2);
  });
});

describe('利回りだけを直す', () => {
  it('残高が変わった後でも、払った額を結び付け直さない', async () => {
    const balances = [...MMF.balances, balance('2026-12-20', 100)];
    const { agent, id, saved } = await start({ ...MMF, balances });
    await agent.result('update_product', { id, version: 1, asset: { yieldPercent: 3.9 } });
    expect((await saved()).asset).toEqual({ ...MMF.asset, yieldRate: 3900 });
  });
});

describe('円とドルを取り違えない', () => {
  const add = (asset: object) => ({
    ...{ kind: 'asset', name: 'みなも MMF' },
    asset: { type: 'mmf', balanceOn: '2026-12-26', ...asset },
  });

  it.each([
    { currency: 'jpy', balance: 20.05 },
    { currency: 'usd', balance: 20.005 },
    { currency: 'eur', balance: 20 },
    { currency: null, balance: 20 },
    { balance: 20 },
  ])('%j では、足さない', async (asset) => {
    const { agent } = await start();
    await agent.result('add_product', add(asset));
    expect(await count()).toBe(1);
  });

  it.each([undefined, 'jpy'])('currency が %s の残高と分配金は、書かない', async (currency) => {
    const { agent, id, update } = await start();
    await update({ balance: 1_000_000, balanceOn: '2026-12-26', ...(currency && { currency }) });
    await agent.result('update_product', {
      ...{ id, version: 1, ...(currency && { currency }) },
      dividendLog: [{ on: '2026-12-25', amount: 3000 }],
    });
    expect(await version(id)).toBe(1);
  });
});

describe('D1 の書く行', () => {
  it('足すのも、残高を入れるのも、現金・預金より増えない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { agent } = await start(MMF, { DB });
    const rowsOf = async (name: string, input: object) => {
      const before = written();
      const { text } = await agent.result(name, input);
      return { text, rows: written() - before };
    };
    const run = async (type: 'cash' | 'mmf') => {
      const added = await rowsOf('add_product', {
        ...{ kind: 'asset', name: `架空の${type}` },
        asset: { type, currency: 'usd', balance: 10, balanceOn: '2026-12-01' },
      });
      const id = added.text.match(UUID)?.[0];
      expect(added.text).toContain('"added":true');
      const updated = await rowsOf('update_assets', {
        updates: [{ id, balance: 11, balanceOn: '2026-12-26', currency: 'usd' }],
      });
      expect(updated.text).not.toContain('"updated":false');
      return [added.rows, updated.rows] as const;
    };
    const [cashAdded, cashUpdated] = await run('cash');
    const [mmfAdded, mmfUpdated] = await run('mmf');
    expect(cashUpdated).toBeGreaterThan(0);
    expect(mmfAdded).toBeLessThanOrEqual(cashAdded);
    expect(mmfUpdated).toBeLessThanOrEqual(cashUpdated);
  });
});
