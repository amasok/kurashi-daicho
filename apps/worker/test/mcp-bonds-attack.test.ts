// 債券の道具を、壊しにいく: 信用できない入力、部分の直し、時計のずれ、割り込み (docs/assets.md の「債券」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addProduct,
  beforeWrite,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const NOW = Date.UTC(2026, 11, 26, 3);
const BOND = { rate: 1250, months: [5, 11], maturesOn: '2036-05-15' };
const LOTS = [
  {
    ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
    ...{ quantity: 1_234_567, cost: 99.25 },
  },
];
const retail = (bond: object = {}, asset: object = {}) => ({
  ...{ kind: 'asset', name: '個人向け国債 変動10年 第 0 回', lots: LOTS },
  asset: {
    ...{ type: 'bond', per: 100, bond: { ...BOND, retail: true, floating: true, ...bond } },
    ...asset,
  },
});
const corporate = (bond: object = {}, more: object = {}) => ({
  ...{ kind: 'asset', name: 'ほしぞら電鉄 社債', lots: LOTS },
  asset: { type: 'bond', per: 100, bond: { ...BOND, ...bond } },
  ...more,
});

interface Updated {
  readonly results: { readonly updated: boolean; readonly unchanged?: boolean }[];
}
interface Stale {
  readonly assets: { readonly id: string; readonly stale: string[] }[];
}

async function start(fields: object = retail()) {
  const made = await setUp();
  const { account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const stale = async () => (await agent.read<Stale>('list_stale_assets')).assets;
  const update = async (input: object) =>
    (await agent.read<Updated>('update_assets', { updates: [{ id, ...input }] })).results[0];
  const detail = () => agent.read<{ version: number }>('get_product', { id });
  const edit = async (input: object) =>
    agent.result('update_product', { id, version: (await detail()).version, ...input });
  const saved = () => openRecord(account, id);
  return { ...made, id, stale, update, detail, edit, saved };
}

describe('信用できない入力', () => {
  const added = {
    ...{ kind: 'asset', name: 'あおぞら債券' },
    asset: {
      type: 'bond',
      bond: { ratePercent: 1, interestMonths: [6, 12], maturesOn: '2031-12-15' },
    },
  };

  it('add_product と update_product は、型違い・極端な数・余計な項目を断り、何も書かない', async () => {
    const { agent, edit, detail } = await start();
    const before = (await detail()).version;
    const wrongs: object[] = [
      { ratePercent: '1' },
      { ratePercent: 1e308 },
      { ratePercent: -0.001 },
      { ratePercent: 100.001 },
      { ratePercent: 0.0001 },
      { interestMonths: '6' },
      { interestMonths: [6, 6] },
      { interestMonths: [0] },
      { interestMonths: [1.5] },
      { interestMonths: Array.from({ length: 13 }, (_, at) => at + 1) },
      { maturesOn: 20311215 },
      { maturesOn: '2031-02-29' },
      { maturesOn: null },
      { retail: 'true' },
      { floating: 1 },
      { rate: 1000 },
      { rateCheckedAt: 0 },
    ];
    for (const wrong of wrongs) {
      const bond = { ...added.asset.bond, ...wrong };
      const first = await agent.result('add_product', { ...added, asset: { type: 'bond', bond } });
      const second = await edit({ asset: { bond: wrong } });
      expect([wrong, first.isError, second.isError]).toEqual([wrong, true, true]);
    }
    for (const bond of [null, [], 'bond', 1]) {
      expect([bond, (await edit({ asset: { bond } })).isError]).toEqual([bond, true]);
    }
    expect((await detail()).version).toBe(before);
  });

  it('利子があるのに月がない形には、直せない。利率 0 と一緒なら直せる', async () => {
    const { edit, saved } = await start();
    expect((await edit({ asset: { bond: { interestMonths: [] } } })).isError).toBe(true);
    const none = { bond: { interestMonths: [], ratePercent: 0 } };
    expect((await edit({ asset: none })).isError).not.toBe(true);
    expect((await saved()).asset?.bond).toMatchObject({ months: [], rate: 0 });
  });
});

describe('部分の直し', () => {
  it('利率以外を直しても確かめた時刻は進まず、利率を変えると進む', async () => {
    const fields = retail({}, { rateCheckedAt: 5 });
    const { edit, saved } = await start(fields);
    await edit({ asset: { bond: { maturesOn: '2036-11-15' } } });
    expect((await saved()).asset?.bond).toMatchObject({ retail: true, floating: true });
    expect((await saved()).asset?.rateCheckedAt).toBe(5);
    await edit({ asset: { bond: { ratePercent: 1.25 } } });
    expect((await saved()).asset?.rateCheckedAt).toBe(5);
    await edit({ asset: { bond: { ratePercent: 1.3 } } });
    expect((await saved()).asset?.rateCheckedAt).toBe(NOW);
  });

  it('社債を個人向け国債にすると、残った値段を使わず、値段を断る', async () => {
    const quotes = [{ on: '2026-12-01', price: 50, checkedAt: 1 }];
    const { edit, update, detail, stale } = await start(corporate({}, { quotes }));
    expect(await detail()).toMatchObject({ total: { value: 617_284 } });
    expect((await edit({ asset: { bond: { retail: true } } })).isError).not.toBe(true);
    expect(await detail()).toMatchObject({ total: { value: 1_234_567 } });
    expect(await update({ price: 51, priceOn: TODAY })).toMatchObject({ updated: false });
    expect(await stale()).toEqual([]);
    expect((await edit({ asset: { bond: { retail: false } } })).isError).not.toBe(true);
    expect((await stale()).map((each) => each.stale)).toEqual([['price']]);
  });
});

describe('時計のずれと境目', () => {
  it('先の時刻で確かめた利率は、頼んで、同じ利率の入れ直しで直る', async () => {
    const { stale, update, saved } = await start(retail({}, { rateCheckedAt: NOW + 86_400_000 }));
    expect((await stale()).map((each) => each.stale)).toEqual([['rate']]);
    expect(await update({ ratePercent: 1.25 })).toMatchObject({ updated: true });
    expect((await saved()).asset?.rateCheckedAt).toBe(NOW);
    expect(await stale()).toEqual([]);
  });

  it.each([
    ['今日が満期の社債', corporate({ maturesOn: TODAY }), []],
    ['明日が満期の社債', corporate({ maturesOn: '2026-12-27' }), [['price']]],
    ['今月が満期の変動金利', retail({ maturesOn: '2026-12-31' }), []],
    ['来月が満期の変動金利', retail({ months: [1, 7], maturesOn: '2027-01-01' }), [['rate']]],
    ['満期までに利子の入らない変動金利', retail({ months: [5, 11], maturesOn: '2027-01-01' }), []],
    ['持ち分のない変動金利', { ...retail(), lots: [] }, []],
  ])('%sの更新の対象', async (_, fields, expected) => {
    const { stale } = await start(fields);
    expect((await stale()).map((each) => each.stale)).toEqual(expected);
  });

  it('社債の一覧にも、額面・買値・持ち主・口座を返さない', async () => {
    const { stale } = await start(corporate({ floating: true }));
    const found = await stale();
    expect(found.map((each) => each.stale)).toEqual([['price', 'rate']]);
    expect(JSON.stringify(found)).not.toMatch(/はると|ひかり証券|1234567|99\.25|specific/);
  });
});

it('確かめた直後でも、違う利率は書く', async () => {
  const { update, saved } = await start();
  await update({ ratePercent: 1.4 });
  expect(await update({ ratePercent: 1.5 })).toMatchObject({ updated: true });
  expect((await saved()).asset?.bond?.rate).toBe(1500);
});

describe('割り込み', () => {
  it('利率を書く直前に画面で満期が直されたら、両方が残る', async () => {
    const { server, account, library, id, update, saved } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt !== 1) return;
      const changed = newProduct(retail({ maturesOn: '2037-05-15' }));
      await library.write(id, 1, { record: await sealProduct(account, id, changed, 2) });
    });
    expect(await update({ ratePercent: 1.4 })).toMatchObject({ updated: true });
    expect((await saved()).asset?.bond).toMatchObject({ rate: 1400, maturesOn: '2037-05-15' });
  });

  it('利率を書く直前に固定金利に直されたら、利率を書かない', async () => {
    const { server, account, library, id, update, saved } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt !== 1) return;
      const changed = newProduct(retail({ floating: false }));
      await library.write(id, 1, { record: await sealProduct(account, id, changed, 2) });
    });
    expect(await update({ ratePercent: 1.4 })).toMatchObject({ updated: false });
    expect((await saved()).asset?.bond).toMatchObject({ rate: 1250, floating: false });
  });
});
