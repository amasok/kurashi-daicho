// 配当の節目が来た資産を返し、入った配当を記録する (docs/assets.md の「更新が要るもの」)。値は架空のもの
import { type CalendarDate, paidDividendId } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const RECENT = NOW - 2 * 60 * 60_000;
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車' },
  asset: {
    ...{ type: 'stock-jp', benefitsCheckedAt: Date.UTC(2026, 11, 20) },
    profile: { text: '車を作る。', on: '2026-12-20' },
  },
  lots: [{ id: '000000000001', quantity: 7139, cost: 2003, boughtOn: '2024-02-03' }],
  quotes: [
    { on: '2026-08-31', price: 2600, checkedAt: Date.UTC(2026, 7, 31, 9) },
    { on: '2026-12-25', price: 2650, checkedAt: RECENT },
  ],
  dividends: [
    { id: '000000000003', month: 6, amount: 40, holdUntil: '03-29', checkedAt: RECENT },
    { id: '000000000004', month: 12, amount: 45, holdUntil: '09-28', checkedAt: RECENT },
  ],
};
const FOREIGN = {
  ...STOCK,
  format: 2,
  asset: { ...STOCK.asset, type: 'stock-foreign', currency: 'usd' },
};
const DECEMBER = { month: '2026-12', amount: 45, holdUntil: '09-28' };

interface Listed {
  readonly assets: { readonly stale: string[]; readonly [key: string]: unknown }[];
  readonly message: string;
}
async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const priced = new Agent(
    server,
    (await connect(browser, account, { assetScope: 'prices' })).text,
  );
  const list = (by = agent) => by.read<Listed>('list_stale_assets');
  const update = async (input: object, by = agent) =>
    (await by.result('update_assets', { updates: [{ id, ...input }] })).text;
  const add = (more: object) => addProduct(library, account, more);
  return { ...made, id, add, priced, list, update, saved: () => openRecord(account, id) };
}
const paid = (on = '2026-12-05', amount = 46) => ({ paidDividends: [{ on, amount }] });

describe('入る月が来たのに記録がない配当', () => {
  it('どの月の分かを返し、記録すると外れる。持ち分は返さない', async () => {
    const { list, update, saved } = await start();
    const { assets, message } = await list();
    expect(assets).toMatchObject([{ stale: ['dividendPaid'], missingDividends: [DECEMBER] }]);
    expect(JSON.stringify(assets)).not.toMatch(/7139|2003|2024-02-03/);
    expect(message).toContain('paidDividends');

    expect(await update(paid())).toContain('"updated":true');
    const { dividendLog, agent } = await saved();
    expect(dividendLog).toEqual([
      { id: expect.any(String) as string, on: '2026-12-05', amount: 46 },
    ]);
    expect(agent).toMatchObject({ action: 'edited', at: NOW, unchecked: [] });
    expect((await list()).assets).toEqual([]);
  });

  it('送り直しても増えない。人が手取りを足した後でも同じ。違う日なら、断って何も書かない', async () => {
    const record = { id: '000000000008', on: '2026-12-05', amount: 46, received: 261_679 };
    const { update, saved } = await start({ ...STOCK, dividendLog: [record] });
    expect(await update(paid())).toContain('"unchanged":true');
    const refused = await update({ ...paid('2026-12-08'), profile: '別の文。' });
    expect(refused).toContain('同じ月に入った配当');
    expect(refused).not.toContain('notDuplicateOf');
    expect(await saved()).toMatchObject({ dividendLog: [record], asset: STOCK.asset });
  });

  it('記録がいっぱいなら、外せばほかの項目を書けることを伝える', async () => {
    const dividendLog = Array.from({ length: 40 }, (_, index) => ({
      id: String(index + 100).padStart(12, '0'),
      on: `${String(1980 + index)}-06-05`,
      amount: 1,
    }));
    const { update, saved } = await start({ ...STOCK, dividendLog });
    const input = { profile: '別の文。' };
    expect(await update({ ...input, ...paid() })).toContain('paidDividends を外せば');
    expect((await saved()).dividendLog).toEqual(dividendLog);
    expect(await update(input)).toContain('"updated":true');
  });

  it('入れたものを人が直した後に、同じ日と額が来たら、別の ID で足して、確かめてもらう', async () => {
    const facts = { on: '2026-12-05' as CalendarDate, amount: 46 };
    const fixed = { id: paidDividendId(facts), on: '2026-06-05', amount: 40 };
    const { update, saved } = await start({ ...STOCK, dividendLog: [fixed] });
    expect(await update(paid())).toContain('"updated":true');
    const { dividendLog = [], agent } = await saved();
    expect(dividendLog).toMatchObject([fixed, facts]);
    expect(agent?.unchecked).toEqual([`dividendLog:${dividendLog[1]?.id ?? ''}`]);
  });

  it('いっぱいでも、前にこの道具で入れたものは押し出して、更新を続ける', async () => {
    const dividendLog = Array.from({ length: 40 }, (_, index) => {
      const facts = { on: `${String(1980 + index)}-06-05` as CalendarDate, amount: 1 };
      return { id: paidDividendId(facts), ...facts };
    });
    const { update, saved } = await start({ ...STOCK, dividendLog });
    expect(await update(paid())).toContain('"updated":true');
    const after = (await saved()).dividendLog;
    expect(after).toHaveLength(40);
    expect(after?.some(({ on }) => on === '1980-06-05')).toBe(false);
  });

  it('値段・予定と一緒に、1 回で書ける。書く行は増えない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { update, saved } = await start(STOCK, { DB });
    await update({ price: 2700, priceOn: '2026-12-26' });
    const before = written();
    const dividends = STOCK.dividends.map(({ month, amount }) => ({ month, amount }));
    const input = { price: 2710, priceOn: '2026-12-26', dividends, ...paid() };
    expect(await update(input)).toContain('"updated":true');
    expect(written() - before).toBe(2 + 7);
    expect(await saved()).toMatchObject({ dividendLog: [{ amount: 46 }] });
  });

  it('予定の回をなくせば、頼まない', async () => {
    const { server, browser, account, update, list } = await start();
    const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
    const dividends = [{ month: 6, amount: 40 }];
    expect(await update({ dividends })).toContain('"updated":false');
    expect(await update({ dividends }, deleter)).toContain('"updated":true');
    expect((await list()).assets).toEqual([]);
  });

  it('先の日付・同じ月の 2 つ・知らない項目は断る。ドル建ては、通貨が要る', async () => {
    const { update, add, agent } = await start();
    expect(await update(paid('2026-12-27'))).toContain('"updated":false');
    const [first] = paid().paidDividends;
    const wrongs = [
      { paidDividends: [] },
      { paidDividends: [first, { on: '2026-12-09', amount: 1 }] },
      { paidDividends: [{ ...first, received: 100 }] },
      { paidDividends: [{ on: '2026-12-05' }] },
      { paidDividends: [{ ...first, amount: 0 }] },
    ];
    for (const wrong of wrongs) expect(await update(wrong)).toContain('引数が違います');

    const id = await add(FOREIGN);
    const foreign = async (input: object) => {
      const updates = [{ id, ...paid('2026-12-05', 0.46), ...input }];
      return (await agent.result('update_assets', { updates })).text;
    };
    expect(await foreign({})).toContain('"updated":false');
    expect(await foreign({ currency: 'usd' })).toContain('"updated":true');
  });
});

describe('「値段の更新だけ」のトークン', () => {
  const record = { id: '000000000008', on: '2026-12-05', amount: 46 };

  it('記録があってもなくても、買った日がいつでも、同じ答えになる', async () => {
    // 会社のことを古くして、どれも一覧に出す
    const old = { ...STOCK, asset: { type: 'stock-jp' } };
    const { add, priced, list } = await start(old);
    await add({ ...old, dividendLog: [record] });
    await add({ ...old, lots: [{ ...STOCK.lots[0], boughtOn: '2026-12-01' }] });
    const { assets, message } = await list(priced);
    expect(message).not.toContain('missingDividends');
    const [first, ...others] = assets.map((asset) => ({ ...asset, id: '' }));
    expect(first).toMatchObject({ stale: ['profile'] });
    expect(first).not.toHaveProperty('missingDividends');
    expect(others).toEqual([first, first]);
  });

  it('入った配当の記録がないだけなら、一覧に出さない', async () => {
    const { priced, list } = await start();
    expect((await list()).assets).toHaveLength(1);
    expect((await list(priced)).assets).toEqual([]);
  });

  it('入った配当は、記録を見る前に断り、一緒に渡した項目も書かない', async () => {
    const { account, id, add, priced, saved } = await start();
    const recorded = await add({ ...STOCK, dividendLog: [record] });
    const before = [await saved(), await openRecord(account, recorded)];
    const texts = [];
    for (const each of [id, recorded, '00000000-0000-4000-8000-000000000001']) {
      const updates = [{ id: each, ...paid(), profile: '別の文。' }];
      texts.push((await priced.result('update_assets', { updates })).text);
    }
    expect(texts[0]).toContain('paidDividends を外せば');
    expect(texts).toEqual([texts[0], texts[0], texts[0]]);
    expect([await saved(), await openRecord(account, recorded)]).toEqual(before);
  });
});

describe('もらえる日', () => {
  const dividendsOf = (checkedAt: number, holdUntil: string | undefined = '12-20') =>
    STOCK.dividends.map((each) =>
      each.month === 12 ? { ...each, month: 3, checkedAt, holdUntil } : { ...each, checkedAt },
    );

  it('過ぎたら、30 日を待たずに配当を頼み、確かめると外れる', async () => {
    const { list, update } = await start({ ...STOCK, dividends: dividendsOf(NOW - 10 * DAY) });
    expect((await list()).assets).toMatchObject([{ stale: ['dividends'] }]);
    const dividends = STOCK.dividends.map(({ amount }, index) => ({
      amount,
      month: [6, 3][index],
    }));
    expect(await update({ dividends })).toContain('"updated":true');
    expect((await list()).assets).toEqual([]);
  });

  it('その日の夜に確かめても、日付が変わってすぐ確かめ直せる', async () => {
    const checkedAt = Date.UTC(2026, 11, 20, 14, 30);
    const { server, list, update } = await start({ ...STOCK, dividends: dividendsOf(checkedAt) });
    server.time = checkedAt + 40 * 60_000;
    const stale = async () => (await list()).assets.flatMap((asset) => asset.stale);
    expect(await stale()).toContain('dividends');
    const dividends = STOCK.dividends.map(({ amount }, index) => ({
      amount,
      month: [6, 3][index],
    }));
    expect(await update({ dividends })).toContain('"updated":true');
    expect(await stale()).not.toContain('dividends');
    expect(await update({ dividends })).toContain('"unchanged":true');
  });

  it('空いている月は、配当を確かめるときだけ返す', async () => {
    const unset = (checkedAt: number) =>
      STOCK.dividends.map(({ holdUntil, ...each }) => ({
        ...{ ...each, checkedAt },
        ...(each.month === 6 && { holdUntil }),
        ...(each.month === 12 && { month: 3 }),
      }));
    const { list, add } = await start({ ...STOCK, dividends: unset(RECENT) });
    expect((await list()).assets).toEqual([]);
    await add({ ...STOCK, dividends: unset(NOW - 30 * DAY) });
    expect((await list()).assets).toMatchObject([{ stale: ['dividends'], holdUntilMissing: [3] }]);
  });
});
