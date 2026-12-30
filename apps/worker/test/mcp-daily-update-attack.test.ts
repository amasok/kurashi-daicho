// 1 日 1 回の更新の、壊しにいくテスト。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const FOOD = '000000000004';
const MEAL = {
  ...{ id: FOOD, name: '架空の食事券', kind: 'amount', months: [3, 9] },
  steps: [
    { quantity: 100, value: 2137 },
    { quantity: 500, value: 9000 },
  ],
};
const ASSET = {
  ...{ type: 'stock-jp', dividendsCheckedAt: NOW, benefitsCheckedAt: NOW - 90 * DAY },
  profile: { text: '車を作る。', on: '2026-12-20' },
};
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: ASSET, benefits: [MEAL] },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 700, cost: 2003 }],
  quotes: [{ on: '2026-12-25', price: 2650, checkedAt: NOW }],
};
interface Listed {
  readonly assets: { readonly stale: string[]; readonly [key: string]: unknown }[];
}

async function start(fields: object = STOCK) {
  const { server, browser, account, library, agent } = await setUp();
  const id = await addProduct(library, account, fields);
  const by = async (options: object) =>
    new Agent(server, (await connect(browser, account, options)).text);
  const list = (from = agent) => from.read<Listed>('list_stale_assets');
  const update = async (input: object, from = agent) =>
    (await from.result('update_assets', { updates: [{ id, ...input }] })).text;
  const saved = () => openRecord(account, id);
  return { server, browser, account, library, id, by, list, update, saved };
}

describe('段階の額の守り', () => {
  it('「削除」の許可があっても、重複・小数・移しながらの書き換えでは、額が変わらない', async () => {
    const { by, update, saved } = await start();
    const deleter = await by({ canDelete: true });
    for (const steps of [
      [{ quantity: 100, value: 1 }, { quantity: 100, value: 2137 }, { quantity: 500 }],
      [{ quantity: 100 }, { quantity: 100, value: 5 }],
      [{ quantity: 200, value: 9001 }],
      [{ quantity: 500, value: 2137 }],
      [{ quantity: 100 }, { quantity: 500, value: 2137 }],
      [{ quantity: 100.5, value: 2137 }],
    ]) {
      const text = await update({ benefits: [{ id: FOOD, steps }], profile: '別' }, deleter);
      expect([steps, text.includes('"updated":true')]).toEqual([steps, false]);
    }
    expect(await saved()).toMatchObject({ benefits: [MEAL], asset: ASSET });
  });

  it('1 件に、直せるものと断るものが混ざれば、何も書かない', async () => {
    const { update, saved } = await start();
    const added = {
      ...{ name: '架空の買い物券', kind: 'amount', months: [6] },
      steps: [{ quantity: 100, value: 1000 }],
    };
    const bad = { id: FOOD, steps: [{ quantity: 100, value: 1 }, { quantity: 500 }] };
    for (const benefits of [
      [added, bad],
      [added, { id: '0000000000ff', months: [3] }],
      [added, { ...added, name: MEAL.name }],
    ]) {
      const text = await update({ benefits, profile: '別', price: 2700, priceOn: '2026-12-25' });
      expect(text).toContain('"updated":false');
    }
    expect(await saved()).toMatchObject({
      benefits: [MEAL],
      asset: ASSET,
      quotes: STOCK.quotes,
    });
  });
});

describe('同時と送り直し', () => {
  it('同じ追加を同時に送っても、1 つしか増えない', async () => {
    const { update, saved } = await start();
    const added = {
      ...{ name: '架空の買い物券', kind: 'amount', months: [6] },
      steps: [{ quantity: 100, value: 1000 }],
    };
    const texts = await Promise.all(Array.from({ length: 4 }, () => update({ benefits: [added] })));
    expect(texts.some((text) => text.includes('"updated":true'))).toBe(true);
    // 送り直しは、同じ名前の別の優待とみなさない
    for (const text of texts) expect(text).not.toContain('同じ名前');
    expect((await saved()).benefits).toHaveLength(2);
  });

  it('決算の日と優待を別々に同時に送っても、どちらも残る', async () => {
    const { update, saved } = await start();
    const texts = await Promise.all([
      update({ earningsOn: '2027-02-10' }),
      update({ benefits: [{ id: FOOD, months: [3, 6, 9] }] }),
    ]);
    for (const text of texts) expect(text).toContain('"updated":true');
    expect(await saved()).toMatchObject({
      benefits: [{ months: [3, 6, 9] }],
      asset: { earningsOn: '2027-02-10' },
    });
  });

  it('月が替わったら、1 時間以内の確かめ直しでも書く', async () => {
    // 日本の 12 月 31 日 23 時 50 分に確かめた
    const checkedAt = Date.UTC(2026, 11, 31, 14, 50);
    const { server, update, saved } = await start({
      ...STOCK,
      benefits: [{ ...MEAL, months: [12] }],
      asset: { ...ASSET, benefitsCheckedAt: checkedAt },
    });
    server.time = checkedAt + 20 * 60_000;
    expect(await update({ benefitsChecked: true })).toContain('"updated":true');
    expect((await saved()).asset?.benefitsCheckedAt).toBe(checkedAt + 20 * 60_000);
    expect(await update({ benefitsChecked: true })).toContain('"unchanged":true');
  });
});

describe('範囲ごとの答え', () => {
  it('「値段の更新だけ」には、優待のあるなしで、一覧も断り方も変わらない', async () => {
    const asset = { ...ASSET, earningsOn: '2026-12-26', benefitsCheckedAt: undefined };
    const { server, browser, account, library, id } = await start({ ...STOCK, asset });
    const bare = await addProduct(library, account, { ...STOCK, asset, benefits: undefined });
    const connected = await connect(browser, account, { assetScope: 'prices', canDelete: true });
    const priced = new Agent(server, connected.text);
    const { assets } = await priced.read<Listed>('list_stale_assets');
    const shown = (of: string) => ({ ...assets.find((each) => each['id'] === of), id: '' });
    expect(shown(id)).toEqual(shown(bare));
    for (const input of [
      { removeBenefitIds: [FOOD] },
      { benefitsChecked: true },
      { removeBenefitIds: [], profile: '別の文。' },
    ]) {
      const answers = [];
      for (const each of [id, bare]) {
        const updates = [{ ...input, id: each }];
        const { text } = await priced.result('update_assets', { updates });
        answers.push(text.replaceAll(each, 'ID'));
      }
      expect(answers[1]).toBe(answers[0]);
      // 優待の引数があれば、ほかの項目も書かずに断る
      if (input.removeBenefitIds?.length !== 0) expect(answers[0]).toContain('株主優待');
    }
  });

  it('株でないのに残った優待は、返さない', async () => {
    const { list } = await start({
      ...STOCK,
      asset: { ...ASSET, type: 'etf', earningsOn: '2026-12-26' },
    });
    expect((await list()).assets).toEqual([]);
  });

  it('引数の形が違う発表日は、受けない', async () => {
    const { update, saved } = await start();
    for (const earningsOn of ['2027-02-29', '2027-2-1', '', null, 20270201, '12027-02-01']) {
      expect(await update({ earningsOn })).toContain('引数が違います');
    }
    expect((await saved()).asset).not.toHaveProperty('earningsOn');
  });
});
