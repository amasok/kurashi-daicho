// エージェントの道具の、ドル建てを壊しにいくテスト。通貨の取り違え、おかしなレート、送り直し、見せる範囲、新しい版の記録。値は架空のもの
import type { AgentAssetScope } from '@torisetsu/domain/agent';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26
const TODAY = '2026-12-26';
const A = '000000000001';
/** 返事に混ざれば分かる、ほかに出ない数 */
const DOLLAR = {
  ...{ format: 2, kind: 'asset', name: 'ほしぞらロケット' },
  asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd', code: 'ZZZZ' },
  lots: [{ id: A, holder: 'はると', quantity: 37, cost: 100.77, usdSen: 14_321 }],
  quotes: [{ on: '2026-12-24', price: 150.25, checkedAt: 1 }],
};
const SECRETS = /100\.77|14321|143\.21|はると|"quantity"|InYen|usdRate|rateOn|163\.45|16345/;

async function start(fields: object = DOLLAR, assetScope: AgentAssetScope = 'all') {
  const made = await setUp();
  await env.DB.prepare("INSERT INTO usd_rates (day, sen) VALUES ('2026-12-24', 16345)").run();
  const { server, browser, account, library } = made;
  const { text } = await connect(browser, account, { canDelete: true, assetScope });
  const agent = new Agent(server, text);
  const id = await addProduct(library, account, fields);
  return {
    ...{ agent, account, id },
    saved: () => openRecord(account, id),
    call: (name: string, input: object) => agent.result(name, input),
    trade: (input: object) =>
      agent.result('record_trade', {
        ...{ id, lotId: A, kind: 'buy', on: '2026-12-25', quantity: 5, price: 160 },
        ...input,
      }),
    update: (input: object, version = 1) =>
      agent.result('update_product', { id, version, ...input }),
    price: (input: object) => agent.result('update_assets', { updates: [{ id, ...input }] }),
  };
}

describe('おかしな通貨とレート', () => {
  it.each(['USD', 'Usd', ' usd', '$', 'eur', '', null, 1, ['usd']])(
    'currency %j は、どの道具も断り、書かない',
    async (currency) => {
      const { trade, update, price, saved } = await start();
      const before = await saved();
      expect((await trade({ currency })).isError).toBe(true);
      expect((await update({ currency, lots: [{ id: A, cost: 101 }] })).isError).toBe(true);
      expect((await price({ currency, price: 151, priceOn: TODAY })).isError).toBe(true);
      expect(await saved()).toEqual(before);
    },
  );

  it.each(['150', '1e400', null, true, [150], {}, 1e300, -0.01, 19.999, 1000.001, 150.005])(
    'record_trade の usdRate %j は断る',
    async (usdRate) => {
      const { trade, saved } = await start();
      const before = await saved();
      expect((await trade({ currency: 'usd', usdRate })).isError).toBe(true);
      expect(await saved()).toEqual(before);
    },
  );

  it.each([20, 1000, 0.07 * 1000, 162.79, 999.99])(
    'usdRate %d 円は、銭の整数で残る',
    async (usdRate) => {
      const { trade, saved } = await start();
      const made = await trade({ currency: 'usd', usdRate });
      // 0.07 × 1000 のような、表せない端数があれば断ってよい。残すなら、整数の銭
      const sen = (await saved()).trades?.[0]?.usdSen;
      expect(made.isError ? undefined : sen).toBe(
        made.isError ? undefined : Math.round(usdRate * 100),
      );
    },
  );

  it('値段の分からない売買に、usdRate だけは付けられない', async () => {
    const { trade, saved } = await start();
    const before = await saved();
    const wrong = await trade({
      ...{ price: undefined, priceUnknown: true, currency: 'usd', usdRate: 150 },
    });
    expect(wrong.isError).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it('足すときも、おかしなレートと、円の銘柄のレートは断る', async () => {
    const { call } = await start();
    const add = (asset: object, lot: object) =>
      call('add_product', { name: '架空の ETF', kind: 'asset', asset, lots: [lot] });
    const usd = { type: 'etf', currency: 'usd' };
    for (const usdRate of [0, 19, 1001, 150.001, '150']) {
      expect((await add(usd, { quantity: 1, cost: 1, usdRate })).isError, String(usdRate)).toBe(
        true,
      );
    }
    expect((await add({ type: 'etf' }, { quantity: 1, cost: 1, usdRate: 150 })).isError).toBe(true);
    expect((await add({ type: 'stock-jp', currency: 'usd' }, { quantity: 1 })).isError).toBe(true);
  });
});

describe('通貨を付け忘れる', () => {
  it('ドル建てに、円に直した額を通貨なしで渡しても、書かない', async () => {
    const { trade, update, price, saved } = await start();
    const before = await saved();
    const replies = [
      await trade({ price: 24_000 }),
      await update({ lots: [{ id: A, cost: 16_000 }] }),
      await price({ price: 24_000, priceOn: TODAY }),
    ];
    for (const reply of replies) expect(reply.text).toContain('wrong-currency');
    expect(await saved()).toEqual(before);
  });
});

describe('送り直し', () => {
  it('レートを替えて送り直しても、売買は増えない', async () => {
    const { trade, saved } = await start();
    await trade({ currency: 'usd' });
    for (const usdRate of [undefined, 150, 170.5]) {
      expect((await trade({ currency: 'usd', usdRate })).text).toContain('"recorded":false');
    }
    expect((await saved()).trades).toHaveLength(1);
  });

  it('同じ銘柄を足し直しても、通貨やレートが違っても、黙って 2 つにしない', async () => {
    const { agent, call } = await start();
    const input = {
      ...{ name: '架空の ETF', kind: 'asset', asset: { type: 'etf', currency: 'usd' } },
      lots: [{ quantity: 2, cost: 41.5, boughtOn: '2026-12-24' }],
    };
    expect((await call('add_product', input)).isError).toBe(false);
    await call('add_product', input);
    await call('add_product', { ...input, lots: [{ ...input.lots[0], usdRate: 150 }] });
    await call('add_product', { ...input, asset: { type: 'etf' } });
    const { products } = await agent.read<{ products: { name: string }[] }>('find_products', {
      query: '架空の ETF',
    });
    expect(products).toHaveLength(1);
  });

  it('同じ版で update_product を送り直しても、持ち分は増えない', async () => {
    const { update, saved } = await start();
    const input = { currency: 'usd', lots: [{ quantity: 3, cost: 90, holder: 'みお' }] };
    await update(input);
    await update(input);
    await update(input, 2);
    expect((await saved()).lots).toHaveLength(2);
  });
});

describe('見せる範囲', () => {
  it.each(['none', 'prices'] as const)(
    '範囲が %s のトークンは、どの道具でも、円の額・レート・買値・数を読めない',
    async (scope) => {
      const { id, trade, update, price, saved, call } = await start(DOLLAR, scope);
      const replies = [
        await call('find_products', {}),
        await call('find_products', { query: 'ほしぞら' }),
        await call('get_product', { id }),
        await call('list_stale_assets', {}),
        await trade({ currency: 'usd' }),
        await trade({}),
        await update({ currency: 'usd', lots: [{ id: A, cost: 1 }] }),
        await update({ lots: [{ id: A, cost: 1 }] }),
        await update({ name: '別の名前' }, 99),
        await price({ price: 151, priceOn: TODAY }),
        await price({ price: 151, priceOn: TODAY, currency: 'jpy' }),
        await price({ dividends: [{ amount: 1, month: 3 }], currency: 'usd' }),
        await call('add_product', {
          ...{ name: 'ほしぞらロケット', kind: 'asset' },
          asset: { type: 'stock-foreign', currency: 'usd', code: 'ZZZZ' },
          lots: [{ quantity: 1, cost: 1 }],
        }),
      ];
      for (const reply of replies) expect(reply.text).not.toMatch(SECRETS);
      expect((await saved()).lots).toEqual(DOLLAR.lots);
    },
  );
});

describe('この版で直せない記録', () => {
  it.each([
    ['知らない通貨', { asset: { type: 'etf', currency: 'eur' } }],
    ['format と通貨が合わない', { format: 1 }],
    ['format 2 に通貨なし', { asset: { type: 'etf' } }],
    ['format 3', { format: 3 }],
  ])('%s: 額を返さず、書かない', async (_, part) => {
    const { id, trade, update, price, call } = await start({ ...DOLLAR, ...part });
    // 読めない形は、端末の開き方では確かめられないので、書かれた行が同じかを見る
    const row = () =>
      env.DB.prepare('SELECT version, record FROM products WHERE id = ?').bind(id).first();
    const before = await row();
    const replies = [
      await call('find_products', {}),
      await call('get_product', { id }),
      await call('list_stale_assets', {}),
      await trade({ currency: 'usd' }),
      await trade({}),
      await update({ currency: 'usd', lots: [{ id: A, cost: 1 }] }),
      await update({ name: '別の名前' }),
      await price({ price: 151, priceOn: TODAY, currency: 'usd' }),
      await price({ price: 151, priceOn: TODAY }),
    ];
    for (const reply of replies) expect(reply.text).not.toMatch(/100\.77|150\.25|InYen|16345/);
    expect(await row()).toEqual(before);
  });
});
