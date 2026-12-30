// 「更新対象を更新して」で、株主優待と決算の情報も更新する (docs/assets.md の「エージェント」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const FOOD = '000000000004';
const CUT = '000000000005';
const BENEFITS = [
  {
    ...{ id: FOOD, name: '架空の食事券', kind: 'amount', months: [3, 9], note: 'ひみつのメモ' },
    steps: [{ quantity: 100, value: 2137 }, { quantity: 500 }],
  },
  {
    ...{ id: CUT, name: '架空の割引券', kind: 'percent', months: [3], spend: 48_611, unused: true },
    ...{ cap: 5000, steps: [{ quantity: 100, value: 10 }] },
  },
];
const ASSET = {
  ...{ type: 'stock-jp', dividendsCheckedAt: NOW, benefitsCheckedAt: NOW - 90 * DAY },
  profile: { text: '車を作る。', on: '2026-12-20' },
};
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: ASSET, benefits: BENEFITS },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 7139, cost: 2003 }],
  quotes: [{ on: '2026-12-25', price: 2650, checkedAt: NOW }],
};
interface Listed {
  readonly assets: { readonly stale: string[]; readonly [key: string]: unknown }[];
  readonly message: string;
}

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const by = async (options: object) =>
    new Agent(server, (await connect(browser, account, options)).text);
  const list = (from = agent) => from.read<Listed>('list_stale_assets');
  const update = async (input: object, from = agent) =>
    (await from.result('update_assets', { updates: [{ id, ...input }] })).text;
  const add = (more: object) => addProduct(library, account, more);
  return { ...made, id, add, by, list, update, saved: () => openRecord(account, id) };
}
const withAsset = (asset: object, fields: object = {}) => ({
  ...STOCK,
  ...fields,
  asset: { ...ASSET, benefitsCheckedAt: NOW, ...asset },
});

describe('株主優待', () => {
  it('いまの中身を返す。使う前提・使わない・メモは返さない。確かめると外れ、1 時間は書かない', async () => {
    const { list, update, saved } = await start();
    const { assets, message } = await list();
    expect(assets).toMatchObject([{ stale: ['benefits'] }]);
    expect(assets[0]?.['benefits']).toEqual([
      {
        ...{ id: FOOD, name: '架空の食事券', kind: 'amount', months: [3, 9] },
        steps: [{ quantity: 100, value: 2137 }, { quantity: 500 }],
      },
      {
        ...{ id: CUT, name: '架空の割引券', kind: 'percent', months: [3], cap: 5000 },
        steps: [{ quantity: 100, value: 10 }],
      },
    ]);
    expect(JSON.stringify(assets)).not.toMatch(/48611|unused|ひみつ|7139|2003|はると/);
    expect(message).toContain('benefitsChecked');

    expect(await update({ benefitsChecked: true })).toContain('"updated":true');
    const after = await saved();
    expect(after).toMatchObject({ benefits: BENEFITS, asset: { benefitsCheckedAt: NOW } });
    expect(after.agent?.unchecked).toEqual([]);
    expect((await list()).assets).toEqual([]);
    expect(await update({ benefitsChecked: true })).toContain('"unchanged":true');
  });

  it('優待のない株も 1 度出し、ないと確かめた印を残す', async () => {
    const { list, update, saved } = await start({
      ...STOCK,
      ...{ benefits: undefined, asset: { ...ASSET, benefitsCheckedAt: undefined } },
    });
    expect((await list()).assets).toMatchObject([{ stale: ['benefits'], benefits: [] }]);
    // 空の並びだけでは、確かめたことにしない
    expect(await update({ removeBenefitIds: [] })).toContain('引数が違います');
    await update({ profile: '別の文。', removeBenefitIds: [] });
    expect((await list()).assets).toHaveLength(1);
    expect(await update({ benefitsChecked: true })).toContain('"updated":true');
    expect(await saved()).toMatchObject({ asset: { benefitsCheckedAt: NOW } });
    expect((await list()).assets).toEqual([]);
  });

  it('変わったものを直し、新しいものを足す。人が決めたものは変えない。送り直しても増えない', async () => {
    const { update, saved } = await start();
    const added = {
      ...{ name: '架空の買い物券', kind: 'amount', months: [6] },
      steps: [{ quantity: 100, value: 1000 }],
    };
    const input = {
      benefits: [
        { id: CUT, steps: [{ quantity: 200, value: 15 }], cap: 3000 },
        { id: FOOD, months: [3, 6] },
        added,
      ],
    };
    expect(await update(input)).toContain('"updated":true');
    expect(await update(input)).toContain('"unchanged":true');
    const { benefits, agent, asset } = await saved();
    const made = benefits?.[2]?.id ?? '';
    expect(benefits).toEqual([
      { ...BENEFITS[0], months: [3, 6] },
      { ...BENEFITS[1], cap: 3000, steps: [{ quantity: 200, value: 15 }] },
      { ...added, id: made },
    ]);
    expect(agent?.unchecked.toSorted()).toEqual(
      [`benefit:${FOOD}`, `benefit:${CUT}`, `benefit:${made}`].toSorted(),
    );
    expect(asset?.benefitsCheckedAt).toBe(NOW);
    // 同じ名前は、別のものと確かめるまで足さない
    const twin = { ...added, months: [12] };
    const refused = await update({ benefits: [twin] });
    expect(refused).toContain('同じ名前の株主優待');
    expect(refused).not.toContain('notDuplicateOf');
  });

  it('入っている額は、確かめたと言わなければ変えない。株数だけの変更と、省いた額はそのまま', async () => {
    const { update, saved, by } = await start();
    const deleter = await by({ canDelete: true });
    const stepsOf = (...steps: object[]) => ({ benefits: [{ id: FOOD, steps }] });
    const [first, second] = BENEFITS[0]?.steps ?? [];
    for (const steps of [
      [{ quantity: 100, value: 3000 }, second],
      // まだ決まっていない額も、見積もりで入れない
      [first, { quantity: 500, value: 9000 }],
      [first, second, { quantity: 1000, value: 9000 }],
      // 移した段階の額を落とす
      [{ quantity: 200 }, second],
    ]) {
      const text = await update({ ...stepsOf(...(steps as object[])), profile: '別' }, deleter);
      expect([steps, text]).toEqual([steps, expect.stringContaining('valueChecked')]);
    }
    expect(await saved()).toMatchObject({ benefits: BENEFITS, asset: { profile: ASSET.profile } });

    await update(stepsOf({ quantity: 100 }, { quantity: 1000 }), deleter);
    expect((await saved()).benefits?.[0]?.steps).toEqual([first, { quantity: 1000 }]);
    await update(stepsOf({ quantity: 200, value: 2137 }, { quantity: 1000 }));
    expect((await saved()).benefits?.[0]?.steps).toEqual([
      { quantity: 200, value: 2137 },
      { quantity: 1000 },
    ]);
    const face = {
      ...{ id: FOOD, valueChecked: true },
      steps: [{ quantity: 200, value: 3000 }, { quantity: 1000 }],
    };
    expect(await update({ benefits: [face] })).toContain('"updated":true');
    expect((await saved()).benefits?.[0]?.steps[0]).toEqual({ quantity: 200, value: 3000 });
  });

  it('なくすことと減らすことには「削除」が要る。人が決めることは、引数として受け取らない', async () => {
    const { update, saved, by } = await start();
    const deleter = await by({ canDelete: true });
    expect(await update({ removeBenefitIds: [CUT], profile: '別' })).toContain('「削除」の許可');
    const fewer = { benefits: [{ id: FOOD, months: [3] }], profile: '別' };
    expect(await update(fewer)).toContain('「削除」の許可');
    expect(await saved()).toMatchObject({ benefits: BENEFITS, asset: ASSET });
    for (const wrong of [
      { benefits: [] },
      { benefits: [{ id: FOOD }] },
      { benefits: [{ name: '名前だけ' }] },
      { benefits: [{ id: FOOD, kind: 'yearly', steps: [{ quantity: 1, value: 1 }] }] },
      ...['spend', 'note', 'unused'].map((name) => ({ benefits: [{ id: FOOD, [name]: 1 }] })),
      { benefits: [{ id: FOOD, months: [3, 9] }], removeBenefitIds: [FOOD] },
      { benefitsChecked: false },
    ]) {
      expect([wrong, await update(wrong, deleter)]).toEqual([
        wrong,
        expect.stringContaining('引数が違います'),
      ]);
    }
    expect(await update(fewer, deleter)).toContain('"updated":true');
    expect(await update({ removeBenefitIds: [CUT] }, deleter)).toContain('"updated":true');
    expect(await saved()).toMatchObject({ benefits: [{ id: FOOD, months: [3] }] });
  });

  it('株でないものには、確かめた印も付けない', async () => {
    const { update } = await start({ ...withAsset({ type: 'etf' }), benefits: undefined });
    expect(await update({ benefitsChecked: true })).toContain('"updated":false');
  });

  it('「値段の更新だけ」のトークンには返さず、記録を見る前に断って、ほかの項目も書かない', async () => {
    const { by, list, update, saved, id } = await start(withAsset({ earningsOn: '2026-12-26' }));
    const priced = await by({ assetScope: 'prices' });
    const { assets, message } = await list(priced);
    expect(assets).toMatchObject([{ stale: ['earnings'], earningsOn: '2026-12-26' }]);
    expect(assets[0]).not.toHaveProperty('benefits');
    expect(message).not.toContain('benefitsChecked');
    const before = await saved();
    const inputs = [
      { benefitsChecked: true },
      { benefits: [{ id: FOOD, months: [3] }] },
      { removeBenefitIds: [FOOD] },
    ];
    for (const input of inputs) {
      const answers = [];
      for (const each of [id, '00000000-0000-4000-8000-000000000001']) {
        const updates = [{ ...input, id: each, profile: '別' }];
        answers.push((await priced.result('update_assets', { updates })).text);
      }
      expect(answers[0]).toContain('株主優待');
      expect(answers[1]).toBe(answers[0]);
    }
    expect(await saved()).toEqual(before);
    const next = { earningsOn: '2027-02-10', profile: '決算の要点。' };
    expect(await update(next, priced)).toContain('"updated":true');
    expect(await saved()).toMatchObject({
      benefits: BENEFITS,
      asset: { earningsOn: '2027-02-10' },
    });
  });
});

describe('決算発表日', () => {
  it('その日に頼み、1 回でまとめて更新すると、どれも確かめたことになる。書く行は増えない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { list, update, saved, server } = await start(
      withAsset({ earningsOn: '2026-12-26', benefitsCheckedAt: NOW - 80 * DAY }),
      { DB },
    );
    const { assets, message } = await list();
    // 優待は古くなくても、比べられるように返す
    expect(assets).toMatchObject([
      { stale: ['earnings'], earningsOn: '2026-12-26', benefits: [{ id: FOOD }, { id: CUT }] },
    ]);
    expect(message).toContain('決算');
    const before = written();
    const text = await update({
      ...{ profile: '決算は増収。', payoutRatio: 31, benefitsChecked: true },
      ...{ dividends: [{ month: 6, amount: 41, holdUntil: '03-29' }], earningsOn: '2027-02-10' },
    });
    expect(text).toContain('"updated":true');
    expect(written() - before).toBe(2 + 7);
    expect(await saved()).toMatchObject({
      asset: {
        ...{ earningsOn: '2027-02-10', earningsCheckedAt: NOW, benefitsCheckedAt: NOW },
        profile: { text: '決算は増収。', on: '2026-12-26' },
      },
      dividends: [{ amount: 41, checkedAt: NOW }],
    });
    expect((await list()).assets).toEqual([]);
    // 続けて 30 日・90 日の確かめが来ない。値段だけ
    server.time += 20 * DAY;
    expect((await list()).assets).toMatchObject([{ stale: ['price'] }]);
  });

  it('発表の前なら書かずに残り、次の日が決まっていなければ、頼まなくなる', async () => {
    const { list, update, saved } = await start(withAsset({ earningsOn: '2026-12-26' }));
    await update({ price: 2700, priceOn: '2026-12-25' });
    expect((await list()).assets).toMatchObject([{ stale: ['earnings'] }]);
    expect(await update({ earningsUndecided: true })).toContain('"updated":true');
    expect((await saved()).asset).not.toHaveProperty('earningsOn');
    expect((await list()).assets).toEqual([]);
  });

  it('発表日がないことだけでは頼まず、会社のことを調べるときに、一緒に頼む', async () => {
    const { list, update, server } = await start(withAsset({}));
    expect((await list()).assets).toEqual([]);
    server.time += 25 * DAY;
    expect((await list()).assets).toMatchObject([
      { stale: ['price', 'profile'], earningsOnMissing: true },
    ]);
    await update({ earningsOn: '2027-02-10' });
    expect((await list()).assets).toMatchObject([{ earningsOn: '2027-02-10' }]);
  });

  it('過ぎた日・今日・遠すぎる日・株でないもの・まだ来ていない日を空にすることは断る', async () => {
    const { update, saved, add, agent } = await start(withAsset({ earningsOn: '2027-01-20' }));
    for (const on of ['2026-12-01', '2026-12-26', '2027-12-27']) {
      expect(await update({ earningsOn: on, profile: '別' })).toContain('1 年先まで');
    }
    const guide = await update({ earningsOn: '2026-12-26' });
    expect(guide).toContain('代わりに earningsUndecided');
    expect(guide).not.toContain('null');
    expect(await update({ earningsUndecided: true })).toMatch(
      /まだ来ていない.*earningsUndecided を外して/,
    );
    expect(await update({ earningsUndecided: true, earningsOn: '2027-02-01' })).toContain(
      '引数が違います',
    );
    expect((await saved()).asset).toMatchObject({
      earningsOn: '2027-01-20',
      profile: ASSET.profile,
    });
    expect(await update({ earningsOn: '2027-02-01' })).toContain('"updated":true');
    const etf = await add({ ...withAsset({ type: 'etf' }), benefits: undefined });
    const updates = [{ id: etf, earningsOn: '2027-02-01' }];
    expect((await agent.result('update_assets', { updates })).text).toContain('株だけです');
  });
});

it('続きがあるページにも、決算と優待の案内を付ける', async () => {
  const { agent, add } = await start(withAsset({ earningsOn: '2026-12-26' }));
  for (let index = 0; index < 40; index += 1) await add({ ...withAsset({}), name: '架空の銘柄' });
  const { assets, message, cursor } = await agent.read<Listed & { cursor?: string }>(
    'list_stale_assets',
  );
  expect(assets).toHaveLength(1);
  expect(message).toMatch(/cursor を付けて.*earnings のある.*benefitsChecked/);
  const last = await agent.read<Listed>('list_stale_assets', { cursor });
  expect(last).toMatchObject({
    assets: [],
    message: expect.stringContaining('前の結果') as string,
  });
});
