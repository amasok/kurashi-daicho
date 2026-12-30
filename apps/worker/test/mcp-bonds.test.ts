// 債券を足す・直す・見る・利率を確かめる道具 (docs/assets.md の「債券」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, newProduct, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const NOW = Date.UTC(2026, 11, 26, 3);
const RETAIL = {
  kind: 'asset',
  name: '個人向け国債 変動10年 第 0 回',
  asset: {
    ...{ type: 'bond', per: 100 },
    bond: {
      ...{ rate: 1250, months: [5, 11], maturesOn: '2036-05-15' },
      ...{ retail: true, floating: true },
    },
  },
  lots: [
    {
      ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 1_000_000, cost: 100 },
    },
  ],
};
const CORPORATE = {
  ...RETAIL,
  name: 'ほしぞら電鉄 社債',
  asset: {
    ...{ type: 'bond', per: 100, code: 'X000' },
    bond: { rate: 800, months: [6, 12], maturesOn: '2030-06-15' },
  },
};

interface Stale {
  readonly assets: { readonly id: string; readonly stale: string[] }[];
}
interface Updated {
  readonly results: { readonly updated: boolean; readonly message?: string }[];
}
interface Detail {
  readonly version: number;
  readonly [key: string]: unknown;
}

async function start(fields: object = RETAIL, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { account, library, agent } = made;
  const add = (more: object) => addProduct(library, account, more);
  const id = await add(fields);
  const stale = async () => (await agent.read<Stale>('list_stale_assets')).assets;
  const update = async (input: object) => {
    const updates = [{ id, ...input }];
    const [first] = (await agent.read<Updated>('update_assets', { updates })).results;
    return first;
  };
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object) =>
    agent.result('update_product', { id, version: (await detail()).version, ...input });
  const saved = () => openRecord(account, id);
  return { ...made, add, id, stale, update, detail, edit, saved };
}

describe('list_stale_assets', () => {
  it('個人向け国債は、変動金利の利率だけを頼む。持っている額・買値・持ち主・口座は返さない', async () => {
    const { id, stale } = await start();
    const found = await stale();
    expect(found).toEqual([
      {
        ...{ id, name: RETAIL.name, type: 'bond', currency: 'jpy' },
        ...{ pricedPer: '額面 100 円', stale: ['rate'] },
        bond: {
          ...{ ratePercent: 1.25, interestMonths: [5, 11], maturesOn: '2036-05-15' },
          ...{ retail: true, floating: true },
        },
      },
    ]);
    expect(JSON.stringify(found)).not.toMatch(/はると|ひかり証券|1000000|specific/);
  });

  it('固定金利の個人向け国債と、満期の来た社債は返さない。社債は値段を頼む', async () => {
    const { bond } = RETAIL.asset;
    const { add, stale } = await start(newProduct());
    await add({ ...RETAIL, asset: { ...RETAIL.asset, bond: { ...bond, floating: false } } });
    const matured = { ...CORPORATE.asset.bond, maturesOn: TODAY };
    await add({ ...CORPORATE, asset: { ...CORPORATE.asset, bond: matured } });
    const priced = await add(CORPORATE);
    expect((await stale()).map((each) => [each.id, each.stale])).toEqual([[priced, ['price']]]);
  });
});

describe('update_assets', () => {
  it('利率を確かめると、利子の予定が変わり、対象から外れる。すぐの送り直しは書かない', async () => {
    const { update, stale, detail, saved } = await start();
    expect(await update({ ratePercent: 1.4 })).toMatchObject({ updated: true });
    expect(await stale()).toEqual([]);
    expect((await saved()).asset).toMatchObject({ bond: { rate: 1400 }, rateCheckedAt: NOW });
    expect(await detail()).toMatchObject({
      ...{ yearlyDividend: 1.4, dividendTotal: { gross: 14_000, percentOnCost: 1.4 } },
      dividends: [
        { month: 5, amount: 0.7 },
        { month: 11, amount: 0.7 },
      ],
    });
    const { version } = await detail();
    expect(await update({ ratePercent: 1.4 })).toMatchObject({ unchanged: true });
    expect((await detail()).version).toBe(version);
  });

  it('同じ利率でも、確かめたことになる', async () => {
    const { update, stale } = await start();
    expect(await update({ ratePercent: 1.25 })).toMatchObject({ updated: true });
    expect(await stale()).toEqual([]);
  });

  it('個人向け国債の値段・配当の予定・配当性向は断り、何も書かない', async () => {
    const retail = await start();
    const before = (await retail.detail()).version;
    for (const input of [
      { price: 99, priceOn: '2026-12-25' },
      { dividends: [{ amount: 1, month: 6 }] },
      { payoutRatio: 30 },
      { price: 99, priceOn: '2026-12-25', ratePercent: 1.4 },
    ]) {
      expect([input, await retail.update(input)]).toEqual([
        input,
        expect.objectContaining({ updated: false }),
      ]);
    }
    expect((await retail.detail()).version).toBe(before);
  });

  it('社債は値段を入れられ、固定金利の利率は断る', async () => {
    const corporate = await start(CORPORATE);
    expect(await corporate.update({ ratePercent: 1 })).toMatchObject({ updated: false });
    expect(await corporate.update({ price: 98.5, priceOn: '2026-12-25' })).toMatchObject({
      updated: true,
    });
    expect(await corporate.detail()).toMatchObject({ total: { value: 985_000 } });
  });

  it('利率の範囲と桁を確かめる', async () => {
    const { agent, id } = await start();
    for (const ratePercent of [-1, 101, 1.2345, '1.4']) {
      const result = await agent.result('update_assets', { updates: [{ id, ratePercent }] });
      expect([ratePercent, result.isError]).toEqual([ratePercent, true]);
    }
  });

  it('1 件で書く行数は、値段と同じ', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { update } = await start(RETAIL, { DB });
    // はじめの 1 回で、日ごとの行を作っておく
    await update({ ratePercent: 1.3 });
    const before = written();
    await update({ ratePercent: 1.4 });
    expect(written() - before).toBe(2 + 7);
  });
});

describe('add_product と update_product', () => {
  const NEW = {
    ...{ kind: 'asset', name: 'あおぞら債券' },
    asset: {
      type: 'bond',
      bond: { ratePercent: 0.55, interestMonths: [12, 6], maturesOn: '2031-12-15', retail: true },
    },
    lots: [{ quantity: 500_000, holder: 'みお', wrapper: 'general' }],
  };

  it('足せて、額面で評価し、満期を返す', async () => {
    const { agent, account } = await start(newProduct());
    const added = await agent.read<{ added: boolean; product: { id: string } }>('add_product', NEW);
    expect(added.added).toBe(true);
    const { id } = added.product;
    expect((await openRecord(account, id)).asset).toEqual({
      ...{ type: 'bond', per: 100 },
      bond: { rate: 550, months: [6, 12], maturesOn: '2031-12-15', retail: true },
    });
    expect(await agent.read('get_product', { id })).toMatchObject({
      asset: { type: 'bond', pricedPer: '額面 100 円', bond: { ratePercent: 0.55 } },
      total: { value: 500_000, cost: 500_000 },
      dividendTotal: { gross: 2750 },
    });
  });

  it('債券のことがないもの・債券でないのにあるもの・NISA の持ち分・利子の月がないものは断る', async () => {
    const { agent } = await start(newProduct());
    const { asset, lots } = NEW;
    for (const wrong of [
      { asset: { type: 'bond' } },
      { asset: { ...asset, type: 'fund' } },
      { asset: { ...asset, bond: { ...asset.bond, interestMonths: [] } } },
      { asset: { ...asset, bond: { ...asset.bond, interestMonths: [13] } } },
      { asset: { ...asset, bond: { ...asset.bond, maturesOn: '2031-13-01' } } },
      { asset: { ...asset, bond: { ...asset.bond, notice: [1] } } },
      { asset: { ...asset, highDividend: true } },
      { asset: { ...asset, payoutRatio: 30 } },
      { lots: [{ ...lots[0], wrapper: 'nisa-growth' }] },
      { dividends: [{ amount: 1, month: 6 }] },
    ]) {
      const result = await agent.result('add_product', { ...NEW, ...wrong });
      expect([wrong, result.isError]).toEqual([wrong, true]);
    }
  });

  it('渡した所だけを直し、ほかと、人の決めたお知らせは残す', async () => {
    const { bond } = RETAIL.asset;
    const { edit, saved } = await start({
      ...RETAIL,
      asset: { ...RETAIL.asset, bond: { ...bond, notice: [90] } },
    });
    expect((await edit({ asset: { bond: { maturesOn: '2036-06-15' } } })).isError).not.toBe(true);
    expect((await saved()).asset?.bond).toEqual({
      ...{ ...bond, notice: [90], maturesOn: '2036-06-15' },
    });
    expect((await edit({ asset: { bond: { floating: false } } })).isError).not.toBe(true);
    expect((await saved()).asset?.bond).not.toHaveProperty('floating');
  });

  it('債券でないものには、債券のことを足せない', async () => {
    const { edit } = await start({ ...RETAIL, asset: { type: 'stock-jp' } });
    expect((await edit({ asset: { bond: { ratePercent: 1 } } })).isError).toBe(true);
  });
});

it('record_trade は、数を額面として足す', async () => {
  const { agent, id } = await start({ ...RETAIL, lots: [{ ...RETAIL.lots[0], cost: undefined }] });
  const bought = { kind: 'buy', on: '2026-12-01', quantity: 200_000, priceUnknown: true };
  expect(await agent.read('record_trade', { id, ...bought })).toMatchObject({
    recorded: true,
    product: { total: { value: 1_200_000, cost: 1_200_000 } },
  });
});

it('満期までに利子の入らない債券では、1 年の利子を返さない', async () => {
  const bond = { ...RETAIL.asset.bond, maturesOn: '2027-03-15' };
  const { detail } = await start({ ...RETAIL, asset: { ...RETAIL.asset, bond } });
  const found = await detail();
  expect(found.dividends).toEqual([]);
  expect(found).not.toHaveProperty('yearlyDividend');
  expect(found).not.toHaveProperty('dividendTotal');
});
