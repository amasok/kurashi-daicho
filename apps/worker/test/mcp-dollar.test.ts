// ドル建ての資産の、エージェントの読み書き (docs/assets.md の「エージェント (段 2)」)。値は架空のもの
import type { AgentAssetScope } from '@torisetsu/domain/agent';
import type { CalendarDate } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { rateReader } from '../src/contexts/rates/infrastructure/rate-reader.ts';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26
const TODAY = '2026-12-26';
const [A, B] = ['000000000001', '000000000002'];
const DOLLAR = {
  ...{ format: 2, kind: 'asset', name: 'ほしぞらロケット' },
  asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd', code: 'ZZZZ' },
  lots: [
    { ...{ id: A, holder: 'はると', quantity: 10 }, cost: 100.5, usdSen: 15_000 },
    { id: B, holder: 'みお', quantity: 4, cost: 120, boughtOn: '2025-02-13' },
  ],
  quotes: [{ on: '2026-12-24', price: 150.25, checkedAt: 1 }],
  dividends: [{ id: '000000000003', amount: 0.5, month: 6, checkedAt: 1 }],
};
const YEN = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-foreign', typeChosen: true } },
  lots: [{ id: A, quantity: 10, cost: 100 }],
  quotes: [{ on: '2026-12-24', price: 150, checkedAt: 1 }],
};
interface Detail {
  readonly version: number;
  readonly lots: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly [key: string]: unknown;
}

async function start(fields: object = DOLLAR, assetScope: AgentAssetScope = 'all') {
  const made = await setUp();
  await env.DB.batch(
    [
      ['2026-12-01', 15_500],
      ['2026-12-24', 16_000],
    ].map((row) => env.DB.prepare('INSERT INTO usd_rates (day, sen) VALUES (?, ?)').bind(...row)),
  );
  const { server, browser, account, library } = made;
  const { text } = await connect(browser, account, { canDelete: true, assetScope });
  const agent = new Agent(server, text);
  const id = await addProduct(library, account, fields);
  return {
    ...{ ...made, agent, id },
    saved: () => openRecord(account, id),
    detail: () => agent.read<Detail>('get_product', { id }),
    update: (input: object, version = 1) =>
      agent.result('update_product', { id, version, ...input }),
    price: (input: object) =>
      agent.read<{ results: [{ updated: boolean; message?: string }] }>('update_assets', {
        updates: [{ id, ...input }],
      }),
    trade: (input: object) =>
      agent.result('record_trade', {
        ...{ id, lotId: A, kind: 'buy', on: '2026-12-02', quantity: 5, price: 160 },
        ...input,
      }),
  };
}

describe('読む', () => {
  it('額はドルのまま返し、円の額には、使ったレートと日付を付ける', async () => {
    const { detail, agent } = await start();
    const total = { value: 2103.5, cost: 1485, gain: 618.5, gainPercent: 41.65 };
    const totalInYen = {
      ...{ value: 336_560, cost: 150_750, gain: 89_650, gainPercent: 59.47, unrated: 1 },
      ...{ usdRate: 160, rateOn: '2026-12-24' },
    };
    const found = await detail();
    expect(found).toMatchObject({
      ...{ asset: { currency: 'usd' }, quote: { price: 150.25 }, total, totalInYen },
      lots: [
        { cost: 100.5, usdRate: 150, value: 1502.5, paid: 1005, valueInYen: 240_400 },
        { cost: 120, rateUnknown: true, value: 601, paid: 480, valueInYen: 96_160 },
      ],
      // 14 株 × 0.5 ドル。利回りは、どちらもいまのレートで計算する
      ...{ yearlyDividend: 0.5, dividendTotal: { gross: 7, percentOnCost: 0.47 } },
      dividendTotalInYen: { gross: 1120 },
    });
    expect(found.lots[1]).not.toHaveProperty('paidInYen');
    const { products } = await agent.read('find_products', { kind: 'asset' });
    expect(products).toMatchObject([{ asset: { currency: 'usd' }, total, totalInYen }]);
  });

  it('レートが 1 つもなければ、円の額を返さず、ドルはそのまま返す', async () => {
    const { detail } = await start();
    await env.DB.prepare('DELETE FROM usd_rates').run();
    const found = await detail();
    expect(found).toMatchObject({ total: { value: 2103.5 } });
    expect(JSON.stringify(found)).not.toMatch(/valueInYen|totalInYen|TotalInYen|rateOn/);
  });

  /** レートの表がいっぱいのときと、空のときの、読んだ行の数の差 */
  async function rateRows({ server, detail }: Awaited<ReturnType<typeof start>>) {
    const { DB, read } = meteredD1(env.DB);
    server.env.DB = DB;
    // 使った記録の行ができてから数える
    await detail();
    const first = read();
    await detail();
    const second = read();
    await env.DB.prepare('DELETE FROM usd_rates').run();
    await detail();
    return second - first - (read() - second);
  }

  it('円の資産だけなら、レートを読まず、通貨のほかは何も増えない', async () => {
    const made = await start(YEN);
    const found = await made.detail();
    expect(await rateRows(made)).toBe(0);
    expect(await made.detail()).toEqual(found);
    expect(found).toMatchObject({ asset: { currency: 'jpy' }, total: { value: 1500, cost: 1000 } });
    const text = JSON.stringify([found, await made.agent.read('find_products', {})]);
    expect(text).not.toMatch(/InYen|usdRate|rateUnknown|unrated/);
  });

  it('レートは、表に何行あっても、1 つの日につき 1 行だけ読む', async () => {
    await start();
    const { DB, read } = meteredD1(env.DB);
    const dates = ['2026-12-26', '2026-12-02', '2020-01-01'].map((on) => on as CalendarDate);
    expect(await rateReader(DB).on(dates)).toEqual([
      { on: '2026-12-24', sen: 16_000 },
      { on: '2026-12-01', sen: 15_500 },
      undefined,
    ]);
    expect(read()).toBeLessThanOrEqual(dates.length);
  });

  it('値段の更新だけのトークンには、通貨だけを足し、数・買値・持ち主・レートは返さない', async () => {
    const { agent, price, trade, update } = await start(DOLLAR, 'prices');
    const found = await agent.read('list_stale_assets');
    expect(found).toMatchObject({ assets: [{ currency: 'usd', last: { price: 150.25 } }] });
    const wrong = await price({ price: 151, priceOn: TODAY });
    expect(wrong.results[0].updated).toBe(false);
    const written = await price({ price: 151, priceOn: TODAY, currency: 'usd' });
    expect(written.results[0].updated).toBe(true);
    const text = JSON.stringify([found, wrong, written]);
    expect(text).not.toMatch(/はると|みお|100\.5|quantity|InYen|usdRate|rateUnknown/);
    expect((await trade({ currency: 'usd' })).text).toContain('許しているのは');
    expect((await update({ currency: 'usd' })).text).toContain('許しているのは');
  });
});

describe('額の通貨を言ってもらう', () => {
  const RECORD = { on: '2026-12-10', amount: 0.5, received: 4.21 };

  it('ドル建てに、通貨を付けないか円と言って額を渡すと、どの道具も断り、書かない', async () => {
    const { price, trade, update, saved } = await start();
    const before = await saved();
    for (const currency of [undefined, 'jpy']) {
      const { results } = await price({ price: 24_000, priceOn: TODAY, currency });
      expect(results[0].message).toMatch(/wrong-currency: .*usd です/);
      const refused = [
        await price({ dividends: [{ amount: 80, month: 6 }], currency }),
        await trade({ price: 24_000, currency }),
        await update({ lots: [{ id: A, cost: 16_000 }], currency }),
        await update({ lots: [{ id: A, usdRate: 160 }], currency }),
        await update({ lots: [{ quantity: 1, cost: 16_000 }], currency }),
        await update({ dividends: [{ amount: 80, month: 6 }], currency }),
        await update({ dividendLog: [{ ...RECORD, received: 600 }], currency }),
      ];
      for (const result of refused) {
        expect(JSON.stringify(result)).toMatch(/wrong-currency: .*usd です/);
      }
    }
    expect(await saved()).toEqual(before);
  });

  it('円の資産にドルと言って渡しても断る', async () => {
    const { price, trade, update, saved } = await start(YEN);
    const before = await saved();
    const currency = 'usd';
    for (const result of [
      await price({ price: 151, priceOn: TODAY, currency }),
      await trade({ currency }),
      // usdRate は、ドルのつもりだという印。円として足さない
      await trade({ usdRate: 155 }),
      await update({ lots: [{ id: A, cost: 101 }], currency }),
      await update({ dividendLog: [RECORD], currency }),
    ]) {
      expect(JSON.stringify(result)).toMatch(/wrong-currency: .*jpy です/);
    }
    // 円の額は、今までどおり整数だけ
    expect((await update({ dividendLog: [RECORD] })).isError).toBe(true);
    expect((await update({ lots: [{ id: A, usdRate: 160 }] })).isError).toBe(true);
    expect(await saved()).toEqual(before);
    expect((await trade({})).isError).toBe(false);
  });

  it('額を渡さなければ、通貨は要らない', async () => {
    const { price, update, saved } = await start();
    expect((await update({ lots: [{ id: A, account: 'ひかり証券' }] })).isError).toBe(false);
    expect((await price({ profile: '宇宙の会社。' })).results[0].updated).toBe(true);
    expect((await saved()).lots?.[0]).toMatchObject({ cost: 100.5, usdSen: 15_000 });
  });

  it('資産でないものに通貨を渡しても、書かない', async () => {
    const { update, saved } = await start({});
    const before = await saved();
    expect((await update({ currency: 'usd', name: '別の名前' })).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });
});

describe('その日のレート', () => {
  it('渡さなければ、その日か、前の 10 日までのものを入れる。なければ空にして、分からないと返す', async () => {
    const { trade, saved } = await start();
    const near = await trade({ currency: 'usd' });
    expect(near.text).toContain('"usdRate":155');
    expect(near.text).not.toContain('レートが分からない');
    const far = await trade({ currency: 'usd', on: '2026-12-13', quantity: 1 });
    expect(far.text).toMatch(/"rateUnknown":true.*レートが分からない/s);
    const given = await trade({ currency: 'usd', on: '2026-11-02', usdRate: 151.23 });
    expect(given.text).toContain('"usdRate":151.23');
    expect((await saved()).trades?.map(({ on, usdSen }) => [on, usdSen])).toEqual([
      ...[
        ['2026-12-02', 15_500],
        ['2026-12-13', undefined],
        ['2026-11-02', 15_123],
      ],
    ]);
  });

  it('送り直しは、ドル建てでも増えない', async () => {
    const { trade, saved } = await start();
    await trade({ currency: 'usd' });
    expect((await trade({ currency: 'usd' })).text).toContain('"recorded":false');
    expect((await saved()).trades).toHaveLength(1);
  });

  it('買った日を替えたら、その日のものに替える。買値だけを直しても、入っているレートは残る', async () => {
    const { update, saved } = await start();
    const currency = 'usd';
    const lotAt = async (index: number) => (await saved()).lots?.[index];
    await update({ lots: [{ id: A, cost: 101 }], currency });
    expect(await lotAt(0)).toMatchObject({ cost: 101, usdSen: 15_000 });
    await update({ lots: [{ id: B, boughtOn: '2026-12-25' }] }, 2);
    expect(await lotAt(1)).toMatchObject({ cost: 120, usdSen: 16_000 });
    // ほかのことだけを直すときは、レートを勝手に入れない
    await update({ lots: [{ id: B, usdRate: null }] }, 3);
    await update({ lots: [{ id: B, holder: 'さくら' }] }, 4);
    expect(await lotAt(1)).toEqual({
      ...{ id: B, holder: 'さくら', quantity: 4, cost: 120, boughtOn: '2026-12-25' },
    });
    await update({ lots: [{ id: B, usdRate: 160.5 }], currency }, 5);
    expect(await lotAt(1)).toMatchObject({ usdSen: 16_050 });
  });

  it('売買を直すときも同じ', async () => {
    const { trade, update, saved } = await start();
    await trade({ currency: 'usd' });
    const tradeNow = async () => (await saved()).trades?.[0];
    const id = (await tradeNow())?.id;
    await update({ trades: [{ id, price: 161 }], currency: 'usd' }, 2);
    expect(await tradeNow()).toMatchObject({ price: 161, usdSen: 15_500 });
    await update({ trades: [{ id, on: '2026-12-24' }] }, 3);
    expect(await tradeNow()).toMatchObject({ price: 161, usdSen: 16_000 });
    await update({ trades: [{ id, usdRate: 149.99 }], currency: 'usd' }, 4);
    expect(await tradeNow()).toMatchObject({ usdSen: 14_999 });
  });

  it('実際の数に合わせた記録には、日付からレートを入れない。入っている平均は残す', async () => {
    const adjust = (id: string, part: object) => ({
      ...{ id, lotId: A, on: '2026-12-02', kind: 'adjust', quantity: 11, cost: 50 },
      ...part,
    });
    const [C, D] = ['000000000101', '000000000102'];
    const { update, saved } = await start({
      ...DOLLAR,
      trades: [adjust(C, { usdSen: 8000 }), adjust(D, { lotId: B })],
    });
    const change = { on: '2026-12-24', cost: 51 };
    const trades = [C, D].map((id) => ({ id, ...change }));
    expect((await update({ trades, currency: 'usd' })).isError).toBe(false);
    const after = (await saved()).trades ?? [];
    expect(after.find(({ id }) => id === C)).toMatchObject({ ...change, usdSen: 8000 });
    expect(after.find(({ id }) => id === D)).toMatchObject(change);
    expect(after.find(({ id }) => id === D)).not.toHaveProperty('usdSen');
  });

  it.each([19.99, 1000.01, 150.123, -150, 0])('1 ドル %d 円は断る', async (usdRate) => {
    const { trade } = await start();
    expect((await trade({ currency: 'usd', usdRate })).isError).toBe(true);
  });
});

describe('add_product', () => {
  const INPUT = {
    ...{ name: '架空の ETF', kind: 'asset', asset: { type: 'etf', currency: 'usd' } },
    lots: [
      { quantity: 2, cost: 412.34, boughtOn: '2026-12-24' },
      { quantity: 1, cost: 300, boughtOn: '2024-01-04' },
      { quantity: 3, cost: 280, boughtOn: '2023-01-04', usdRate: 131.5 },
    ],
  };

  it('ドルのまま足す。レートの分からない持ち分は、そう返す', async () => {
    const { agent, account } = await start();
    const { product } = await agent.read<{ product: Detail & { id: string } }>(
      'add_product',
      INPUT,
    );
    const saved = await openRecord(account, product.id);
    expect(saved).toMatchObject({ format: 2, asset: { type: 'etf', currency: 'usd' } });
    expect(saved.lots?.map(({ usdSen }) => usdSen)).toEqual([16_000, undefined, 13_150]);
    expect(product.lots.map((lot) => [lot.usdRate, lot.rateUnknown])).toEqual([
      [160, undefined],
      [undefined, true],
      [131.5, undefined],
    ]);
  });

  it('渡さなければ円で、前と同じ形になる。円だけの種類にドルは入れられない', async () => {
    const { agent, account } = await start();
    const asset = { type: 'etf' };
    const lots = [{ quantity: 2, cost: 50_000 }];
    const { product } = await agent.read<{ product: { id: string } }>('add_product', {
      ...INPUT,
      ...{ asset, lots },
    });
    const saved = await openRecord(account, product.id);
    expect(saved.format).toBe(1);
    expect(saved.asset).toEqual(asset);
    for (const type of ['stock-jp', 'fund', 'gold', 'other']) {
      const wrong = { ...INPUT, name: type, asset: { type, currency: 'usd' } };
      expect((await agent.result('add_product', wrong)).isError).toBe(true);
    }
  });
});
