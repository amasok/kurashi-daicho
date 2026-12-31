// 資産をまとめて更新する道具と、持ち分を足す・直す・見る道具 (docs/assets.md の「エージェント」)。値は架空のもの
import { MAX_ASSET_UPDATES } from '@torisetsu/contract/mcp';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { addShared, noticesOf, openShared, setUpShared } from './support/agent-shared.ts';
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
const TODAY = '2026-12-26';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 26, 3);

interface Stale {
  readonly today: string;
  readonly assets: {
    readonly id: string;
    readonly stale: string[];
    readonly [key: string]: unknown;
  }[];
  readonly cursor?: string;
  readonly message: string;
}
interface Updated {
  readonly results: {
    readonly id: string;
    readonly updated: boolean;
    readonly unchanged?: true;
    readonly last?: { readonly price: number; readonly on: string };
    readonly message?: string;
  }[];
}
interface Detail {
  readonly version: number;
  readonly lots?: { readonly id: string; readonly [key: string]: unknown }[];
  readonly [key: string]: unknown;
}

const LOT = {
  ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
  ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03' },
};
/** 渡すときの形。ID は付けない */
const lotOf = (fields: object = {}) => ({
  ...Object.fromEntries(Object.entries(LOT).filter(([name]) => name !== 'id')),
  ...fields,
});
const quoteOf = (price: number, ago = 2 * DAY, on = '2026-12-24') => ({
  ...{ on, price, checkedAt: NOW - ago },
});
const dividend = (number: number, fields: object) => ({
  ...{ id: String(number).padStart(12, '0'), amount: 45, checkedAt: NOW - DAY },
  ...fields,
});
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: {
    ...{ type: 'stock-jp', code: '0000', benefitsCheckedAt: NOW - DAY },
    profile: { text: '車を作る。', on: '2026-12-20' },
  },
  lots: [LOT],
  quotes: [quoteOf(2650)],
  dividends: [
    dividend(3, { month: 6, holdUntil: '03-29', notice: [7] }),
    dividend(4, { month: 12 }),
  ],
};
const BAR = { id: '000000000005', quantity: 1, weight: 1000, cost: 12_000, boughtOn: '2023-01-10' };
const GOLD = {
  ...{ kind: 'asset', name: '金のバー', asset: { type: 'gold', purity: 'K24' } },
  lots: [{ ...BAR, holder: 'はると', account: '架空の金庫', shop: '架空の金の店' }],
};

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (more: object) => addProduct(library, account, more);
  const id = await add(fields);
  const stale = () => agent.read<Stale>('list_stale_assets');
  /** 1 回の上限より多ければ、分けて呼ぶ */
  const updateAll = async (updates: object[], by = agent) => {
    const results: Updated['results'][number][] = [];
    for (let from = 0; from < updates.length; from += MAX_ASSET_UPDATES) {
      const part = updates.slice(from, from + MAX_ASSET_UPDATES);
      results.push(...(await by.read<Updated>('update_assets', { updates: part })).results);
    }
    return { results };
  };
  /** 1 件だけの結果 */
  const update = async (input: object, by = agent) => {
    const { results } = await updateAll([{ id, ...input }], by);
    const [first] = results;
    if (!first) throw new Error('結果がない');
    return first;
  };
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object, by = deleter) =>
    by.result('update_product', { id, version: (await detail()).version, ...input });
  const saved = () => openRecord(account, id);
  return { ...made, deleter, add, id, stale, update, updateAll, detail, edit, saved };
}
const price = (value: number, priceOn = '2026-12-25') => ({ price: value, priceOn });

describe('list_stale_assets', () => {
  it('古い値段と、単位・前の値段・何が古いかだけを返す', async () => {
    const { id, stale } = await start();
    expect(await stale()).toEqual({
      today: TODAY,
      assets: [
        {
          ...{ id, name: 'ほしぞら自動車', code: '0000', type: 'stock-jp', currency: 'jpy' },
          ...{ pricedPer: '1 株', last: { price: 2650, on: '2026-12-24' }, stale: ['price'] },
        },
      ],
      message: expect.stringContaining('update_assets') as string,
    });
  });

  it('値段は 18 時間、配当は 30 日、会社のことは 30 日で古くなる。まだないものも返す', async () => {
    const { asset } = STOCK;
    const cases: [object, string[]][] = [
      [{ quotes: [quoteOf(1, 18 * HOUR - 1)] }, []],
      [{ quotes: [quoteOf(1, 18 * HOUR)] }, ['price']],
      [{ quotes: undefined }, ['price']],
      [{ dividends: [dividend(3, { month: 6, checkedAt: NOW - 30 * DAY + 1 })] }, []],
      [
        {
          dividends: [
            dividend(3, { month: 6 }),
            dividend(4, { month: 3, checkedAt: NOW - 30 * DAY }),
          ],
        },
        ['dividends'],
      ],
      [{ dividends: undefined }, ['dividends']],
      [{ dividends: undefined, asset: { ...asset, dividendsCheckedAt: NOW - DAY } }, []],
      [{ asset: { ...asset, profile: { text: '車', on: '2026-11-27' } } }, []],
      [{ asset: { ...asset, profile: { text: '車', on: '2026-11-26' } } }, ['profile']],
      [{ asset: { type: 'stock-jp' } }, ['profile', 'benefits']],
      // 金には、配当も会社のこともない
      [{ ...GOLD, dividends: undefined, quotes: undefined }, ['price']],
      // 評価額を出せないものと、手放したもの
      [{ quotes: undefined, lots: undefined }, []],
      [{ quotes: undefined, lots: [{ id: '000000000001', quantity: 0 }] }, []],
      [{ quotes: undefined, disposedOn: '2026-12-01' }, []],
    ];
    const { add, id, library, account, stale } = await start(newProduct());
    const ids = new Map<string, [object, string[]]>();
    const FRESH = { ...STOCK, quotes: [quoteOf(2650, HOUR)] };
    for (const each of cases) ids.set(await add({ ...FRESH, ...each[0] }), each);
    // 「消したもの」も返さない
    const gone = crypto.randomUUID();
    const record = await sealProduct(account, gone, newProduct({ ...STOCK, deletedAt: NOW }));
    await library.write(gone, 0, { record });
    await env.DB.prepare('UPDATE products SET deleted_at = 1 WHERE id = ?').bind(gone).run();
    const { assets } = await stale();
    const found = new Map(assets.map((each) => [each.id, each.stale]));
    for (const [key, [fields, expected]] of ids) {
      expect([fields, found.get(key) ?? []]).toEqual([fields, expected]);
    }
    expect([found.has(id), found.has(gone)]).toEqual([false, false]);
  });

  it('更新すると、対象から外れ、次の日の少し早い時刻に、また入る', async () => {
    const { server, update, stale } = await start();
    expect(await update(price(2650))).toMatchObject({ updated: true });
    expect((await stale()).assets).toEqual([]);
    server.time += DAY - 5 * 60_000;
    expect((await stale()).assets).toMatchObject([
      { last: { price: 2650, on: '2026-12-25' }, stale: ['price'] },
    ]);
  });

  it('「追加」の許可がなければ、どちらの道具も出ない', async () => {
    const { server, browser, account } = await start();
    const reader = new Agent(server, (await connect(browser, account, { canAdd: false })).text);
    for (const [name, input] of [
      ['list_stale_assets', {}],
      ['update_assets', { updates: [{ id: crypto.randomUUID(), ...price(1) }] }],
    ] as const) {
      expect(await (await reader.call(name, input)).json()).toHaveProperty('error');
    }
  });
});

describe('update_assets', () => {
  it('値段・配当・配当性向・会社のことを、1 回で書く。持ち分と、知らせる日は変えない', async () => {
    const { id, update, saved } = await start();
    const before = await saved();
    const dividends = [
      { amount: 50, month: 6 },
      { amount: 55, month: 12, holdUntil: '09-28' },
    ];
    const profile = '車を作る。\n電池にも力を入れている。';
    expect(await update({ ...price(2700.5), dividends, payoutRatio: 34.5, profile })).toEqual({
      id,
      updated: true,
    });
    const after = await saved();
    expect(after.quotes).toEqual([
      quoteOf(2650),
      { on: '2026-12-25', price: 2700.5, checkedAt: NOW },
    ]);
    expect(after.dividends).toEqual([
      dividend(3, { amount: 50, month: 6, holdUntil: '03-29', notice: [7], checkedAt: NOW }),
      dividend(4, { amount: 55, month: 12, holdUntil: '09-28', checkedAt: NOW }),
    ]);
    expect(after.asset).toEqual({
      ...{ type: 'stock-jp', code: '0000', benefitsCheckedAt: NOW - DAY, payoutRatio: 34.5 },
      profile: { text: profile, on: TODAY },
    });
    expect(after.lots).toEqual(before.lots);
    expect([...(after.agent?.unchecked ?? [])].sort()).toEqual([
      // 会社のことと配当性向だけでは、銘柄のことの印は付かない
      ...['dividend:000000000003', 'dividend:000000000004', 'quote:2026-12-25'],
    ]);
  });

  it('同じ値段でも、確かめた時刻が進む。中身が同じなら「確かめていない」印は増えない', async () => {
    const { update, saved } = await start();
    expect(await update(price(2650, '2026-12-24'))).toMatchObject({ updated: true });
    const after = await saved();
    expect(after.quotes).toEqual([quoteOf(2650, 0)]);
    expect(after.agent?.unchecked).toEqual([]);
  });

  it('送り直しても、増えず、書かない', async () => {
    const { server, update, saved, detail } = await start();
    const input = {
      ...price(2700),
      dividends: [
        { amount: 45, month: 6 },
        { amount: 50, month: 12 },
      ],
      profile: '新しい文',
    };
    await update(input);
    const before = await saved();
    server.time += 10 * 60_000;
    expect(await update(input)).toMatchObject({ updated: false, unchanged: true });
    expect(await saved()).toEqual(before);
    expect((await detail()).version).toBe(2);
  });

  it('1 件を断っても、ほかは書く', async () => {
    const { add, id, updateAll, library, account } = await start();
    const other = await add({ ...STOCK, name: '架空の食品', quotes: undefined });
    const supply = await add({ kind: 'supply', name: '洗剤' });
    const sold = await add({ ...STOCK, disposedOn: '2026-12-01' });
    const broken = crypto.randomUUID();
    await library.write(broken, 0, { record: await sealProduct(account, broken, '{}') });
    const missing = crypto.randomUUID();
    const { results } = await updateAll([
      { id: missing, ...price(1) },
      { id: supply, ...price(1) },
      { id: sold, ...price(1) },
      { id: broken, ...price(1) },
      { id, ...price(26_500) },
      { id: other, ...price(100) },
    ]);
    expect(results.map(({ id: key, updated }) => [key, updated])).toEqual([
      ...[missing, supply, sold, broken, id].map((key) => [key, false]),
      [other, true],
    ]);
    const messages = results.map(({ message = '' }) => message);
    for (const [index, part] of ['ありません', '資産では', '手放した', '読めません'].entries()) {
      expect(messages[index]).toContain(part);
    }
    expect((await openRecord(account, other)).quotes).toEqual([
      { on: '2026-12-25', price: 100, checkedAt: NOW },
    ]);
  });

  it('前の 2 倍を超えるか半分に満たない値段は断り、確かめた印があれば書く', async () => {
    const { update, saved } = await start({ ...STOCK, quotes: [quoteOf(1000)] });
    const { quotes } = await saved();
    for (const value of [2000.0001, 499.9999, 10_000]) {
      const result = await update(price(value));
      expect(result).toMatchObject({ updated: false, last: { price: 1000, on: '2026-12-24' } });
      expect(result.message).toContain('priceChecked');
    }
    expect((await saved()).quotes).toEqual(quotes);
    // ちょうど 2 倍と半分は、株式分割か併合かもしれない
    for (const value of [2000, 1000, 500]) {
      expect((await update(price(value))).message).toContain('priceChecked');
      expect((await update({ ...price(value), priceChecked: true })).updated).toBe(true);
    }
    expect((await update({ ...price(5000), priceChecked: true })).updated).toBe(true);
  });

  it('値段の日は、日本の今日まで。前の値段の日より前なら断るが、同じ値段なら確かめたことにする', async () => {
    const { update, saved } = await start();
    expect((await update(price(2650, '2026-12-27'))).message).toContain('今日まで');
    const old = await update(price(2600, '2026-12-23'));
    expect([old.updated, old.last]).toEqual([false, { price: 2650, on: '2026-12-24' }]);
    expect((await saved()).quotes).toEqual([quoteOf(2650)]);
    expect((await update(price(2650, '2026-12-23'))).updated).toBe(true);
    expect((await saved()).quotes).toEqual([quoteOf(2650, 0)]);
    expect((await update(price(2600, TODAY))).updated).toBe(true);
  });

  it('配当の回を減らすことには「削除」が要る。月を替えても、ほかの回は残る', async () => {
    const { update, deleter, saved } = await start();
    const one = { dividends: [{ amount: 45, month: 6 }] };
    const refusal = await update({ ...price(2700), ...one });
    expect([refusal.updated, refusal.message]).toEqual([false, expect.stringContaining('削除')]);
    // 1 件の中では、どれかを断れば、何も書かない
    expect((await saved()).quotes).toEqual([quoteOf(2650)]);
    const moved = [
      { amount: 45, month: 7 },
      { amount: 45, month: 12 },
    ];
    expect((await update({ dividends: moved })).message).toContain('holdUntil');
    const dated = moved.map((each) => ({ ...each, holdUntil: '04-10' }));
    expect((await update({ dividends: dated })).updated).toBe(true);
    expect((await saved()).dividends).toMatchObject([
      { id: '000000000003', month: 7, holdUntil: '04-10', notice: [7] },
      { id: '000000000004', month: 12, holdUntil: '04-10' },
    ]);
    expect((await update({ dividends: [] }, deleter)).updated).toBe(true);
    const after = await saved();
    expect(after.dividends).toBeUndefined();
    expect(after.asset?.dividendsCheckedAt).toBe(NOW);
  });

  it('配当のない銘柄も、[] で確かめたことにでき、金には入れられない', async () => {
    const { update, stale, add, updateAll } = await start({ ...STOCK, dividends: undefined });
    expect((await stale()).assets[0]?.stale).toEqual(['price', 'dividends']);
    expect((await update({ dividends: [] })).updated).toBe(true);
    expect((await stale()).assets[0]?.stale).toEqual(['price']);
    const gold = await add(GOLD);
    for (const extra of [{ dividends: [{ amount: 1, month: 1 }] }, { payoutRatio: 30 }]) {
      const { results } = await updateAll([{ id: gold, ...price(20_000), ...extra }]);
      expect(results[0]?.message).toContain('組み合わせ');
    }
  });

  it('1 件で例外が出ても、ほかは書き、結果を返す。例外の中身は出さない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { server, id, add, updateAll, saved } = await start();
    const other = await add(STOCK);
    beforeWrite({ server }, (attempt) =>
      attempt === 1 ? Promise.reject(new Error('ひみつ')) : Promise.resolve(),
    );
    const { results } = await updateAll([id, other].map((key) => ({ id: key, ...price(2700) })));
    expect(results.map(({ updated }) => updated)).toEqual([false, true]);
    expect(results[0]?.message).toContain('もう一度');
    expect(JSON.stringify(results)).not.toContain('ひみつ');
    expect((await saved()).quotes).toEqual([quoteOf(2650)]);
  });

  it('値段がいっぱいなら、人が入れた古いものを、画面と同じに間引いて書く', async () => {
    const quotes = Array.from({ length: 40 }, (_, index) =>
      quoteOf(2650, 2 * DAY, new Date(NOW - (41 - index) * DAY).toISOString().slice(0, 10)),
    );
    const { update, saved } = await start({ ...STOCK, quotes });
    expect((await update(price(2700))).updated).toBe(true);
    const after = (await saved()).quotes ?? [];
    expect(after.length).toBeLessThan(40);
    expect(after.slice(-10, -1)).toEqual(quotes.slice(-9));
    expect(after.at(-1)?.price).toBe(2700);
  });

  it('読んでから書くまでに人が直しても、どちらも残る', async () => {
    const { server, library, account, id, update, saved } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const record = await sealProduct(account, id, { ...newProduct(STOCK), note: '人のメモ' }, 2);
      await library.write(id, 1, { record });
    });
    expect((await update(price(2700))).updated).toBe(true);
    expect(await saved()).toMatchObject({
      note: '人のメモ',
      quotes: [quoteOf(2650), { on: '2026-12-25', price: 2700 }],
    });
  });

  it('同じものを同時に何度送っても、値段は 1 日に 1 つ', async () => {
    const { id, agent, saved } = await start();
    await Promise.all(
      Array.from({ length: 6 }, () =>
        agent.result('update_assets', { updates: [{ id, ...price(2700) }] }),
      ),
    );
    expect((await saved()).quotes).toHaveLength(2);
  });

  it('引数の間違いは、渡された値を入れずに断り、回数に数えない', async () => {
    const { id, agent } = await start();
    const calls = async () =>
      (await env.DB.prepare('SELECT sum(calls) AS n FROM agent_tokens').first<{ n: number }>())?.n;
    const before = await calls();
    const bad = [
      {},
      { price: 1 },
      { priceOn: TODAY },
      { price: 0, priceOn: TODAY },
      { price: 1.00000000001, priceOn: TODAY },
      { price: -1, priceOn: TODAY },
      { price: 1, priceOn: '2026-02-30' },
      { priceChecked: true },
      { dividends: [{ amount: 0, month: 1 }] },
      { dividends: [{ amount: 1, month: 13 }] },
      { dividends: [{ amount: 1, month: 1, holdUntil: '02-30' }] },
      { dividends: Array.from({ length: 13 }, () => ({ amount: 1, month: 1 })) },
      { payoutRatio: 0 },
      { profile: '' },
      { profile: '\u200b' },
      { profile: 'ひみつ'.repeat(134) },
      { price: 1, priceOn: TODAY, holder: 'ひみつ' },
    ].map((input) => [{ id, ...input }]);
    const many = Array.from({ length: MAX_ASSET_UPDATES + 1 }, () => ({
      id: crypto.randomUUID(),
      ...price(1),
    }));
    for (const updates of [...bad, many, []]) {
      const { text, isError } = await agent.result('update_assets', { updates });
      expect([updates, isError, text]).toEqual([
        updates,
        true,
        expect.stringMatching(/^引数が違います。(?!.*(ひみつ|Invalid|undefined))/),
      ]);
    }
    expect(await calls()).toBe(before);
  });

  it('見えない文字と、向きを変える文字は、会社のことに残らない', async () => {
    const { update, saved } = await start();
    await update({ profile: '車\u202eを\u200b作る\u0007' });
    expect((await saved()).asset?.profile?.text).toBe('車 を作る');
  });

  it('1 日に直せる回数は、1 件ずつ数える。達したら、書かない', async () => {
    const { add, id, updateAll } = await start(STOCK, { AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1' });
    const ids = [id, await add(STOCK), await add(STOCK)];
    const { results } = await updateAll(ids.map((key) => ({ id: key, ...price(2700) })));
    expect(results.map(({ updated }) => updated)).toEqual([true, false, false]);
    expect(results[2]?.message).toContain('回数に達しました');
  });
});

it('新しい版が書いた資産は、数の単位が分からないので、円とみなして渡さない', async () => {
  const { id, agent, stale, update } = await start({ ...STOCK, format: 2 });
  expect((await agent.read<{ products: object[] }>('find_products', {})).products).toEqual([]);
  expect((await agent.result('get_product', { id })).isError).toBe(true);
  expect((await stale()).assets).toEqual([]);
  expect((await update(price(2700))).updated).toBe(false);
});

describe('前からの「海外株・ETF」を振り分ける', () => {
  const OLD = { ...STOCK, name: 'ほしぞら海外', asset: { type: 'stock-foreign', code: 'ZZZZ' } };

  it('「追加」の許可だけで、まだ分けていないものを探し、1 度だけ分けられる。ほかの値は変わらない', async () => {
    const { id, agent, edit, saved, detail, stale } = await start(OLD);
    const find = async () =>
      (
        await agent.read<{ products: { id: string; asset: object }[] }>('find_products', {
          query: '海外株・ETF',
        })
      ).products;
    expect(await find()).toMatchObject([{ id, asset: { typeUnsorted: true } }]);
    expect((await stale()).assets).toMatchObject([{ id, typeUnsorted: true }]);
    expect((await detail()).asset).toMatchObject({ type: 'stock-foreign', typeUnsorted: true });
    const before = await saved();

    expect((await edit({ asset: { type: 'etf' } }, agent)).isError).toBe(false);
    const after = await saved();
    expect(after).toMatchObject({ asset: { ...OLD.asset, type: 'etf' }, lots: before.lots });
    expect(after.quotes).toEqual(before.quotes);
    expect(after.agent?.unchecked).toContain('asset');
    expect((await detail()).asset).not.toHaveProperty('typeUnsorted');
    expect(await find()).toEqual([]);

    // 送り直しは断らない。別の種類には、もう変えられない
    expect((await edit({ asset: { type: 'etf' } }, agent)).isError).toBe(false);
    const again = await edit({ asset: { type: 'stock-foreign' } });
    expect([again.isError, again.text]).toEqual([
      true,
      expect.stringContaining('種類は変えられません'),
    ]);
    expect((await saved()).asset?.type).toBe('etf');
  });

  it('海外株に決めれば、印だけが消える。コードも一緒に直せる', async () => {
    const { edit, saved, detail } = await start(OLD);
    await edit({ asset: { type: 'stock-foreign', code: 'YYYY' } });
    expect((await saved()).asset).toEqual({
      ...{ type: 'stock-foreign', typeChosen: true, code: 'YYYY' },
    });
    expect((await detail()).asset).not.toHaveProperty('typeUnsorted');
  });

  it('ほかの種類にするのも、日本株を変えるのも断り、書かない', async () => {
    const { add, deleter, edit, saved } = await start(OLD);
    const before = await saved();
    for (const type of ['stock-jp', 'fund', 'gold', '海外']) {
      expect(await edit({ asset: { type } })).toMatchObject({ isError: true });
    }
    expect(await saved()).toEqual(before);
    const { text } = await deleter.result('update_product', {
      ...{ id: await add(STOCK), version: 1, asset: { type: 'etf' } },
    });
    expect(text).toContain('種類は変えられません');
  });

  it('株主優待があれば、ETF にしない', async () => {
    const benefit = { id: '000000000009', name: '架空の券', kind: 'amount', months: [3] };
    const { edit, saved } = await start({
      ...OLD,
      benefits: [{ ...benefit, steps: [{ quantity: 100, value: 1000 }], checkedAt: NOW }],
    });
    const refused = await edit({ asset: { type: 'etf' } });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringContaining('株主優待が入っているので'),
    ]);
    expect((await saved()).asset).toEqual(OLD.asset);
  });

  it('はじめから ETF と海外株を分けて足せる', async () => {
    const { agent, account } = await start(OLD);
    for (const type of ['etf', 'stock-foreign']) {
      const { product } = await agent.read<{ product: { id: string } }>('add_product', {
        ...{ kind: 'asset', name: `架空の ${type}`, asset: { type } },
      });
      const detail = await agent.read<Detail>('get_product', { id: product.id });
      expect(detail.asset).toMatchObject({ type, pricedPer: '1 株' });
      expect(detail.asset).not.toHaveProperty('typeUnsorted');
      expect((await openRecord(account, product.id)).asset?.type).toBe(type);
    }
  });
});

describe('持ち分を足す', () => {
  const NEW = { kind: 'asset', name: '架空の銀行', asset: { type: 'stock-jp', code: '9999' } };

  it('銘柄と持ち分と配当の予定を足し、読める。説明書は待たない', async () => {
    const { agent } = await start(newProduct());
    const lot = lotOf();
    const added = await agent.read<{ added: boolean; product: Detail & { id: string } }>(
      'add_product',
      {
        ...NEW,
        asset: { ...NEW.asset, sector: '銀行', highDividend: true, payoutRatio: 40 },
        lots: [lot, { quantity: 50.5, holder: 'みお' }],
        dividends: [{ amount: 30, month: 6, holdUntil: '03-29' }],
      },
    );
    expect(added.added).toBe(true);
    const { id } = added.product;
    await agent.read('update_assets', { updates: [{ id, ...price(3000) }] });
    const shown = await agent.read<Detail>('get_product', { id });
    expect(shown).toMatchObject({
      kind: 'asset',
      asset: {
        type: 'stock-jp',
        code: '9999',
        sector: '銀行',
        highDividend: true,
        payoutRatio: 40,
      },
      quote: { price: 3000, on: '2026-12-25' },
      lots: [
        { ...lot, value: 300_000, paid: 200_000 },
        { quantity: 50.5, holder: 'みお', value: 151_500 },
      ],
      total: { value: 451_500, cost: 200_000, gain: 100_000, gainPercent: 50, uncosted: 1 },
      dividends: [{ month: 6, amount: 30, holdUntil: '03-29' }],
      dividendTotal: { gross: 4515, percentOnCost: 1.5, percentOnValue: 1 },
    });
    const { products } = await agent.read('find_products', { kind: 'asset' });
    expect(products).toMatchObject([{ id, total: { value: 451_500 }, asset: { code: '9999' } }]);
    expect(
      (await agent.read('find_products', { waitingForManual: true })).products,
    ).not.toContainEqual(expect.objectContaining({ id }));
  });

  it('証券コードが同じなら、名前が違っても、似たものとして返す', async () => {
    const { id, agent } = await start();
    const input = { ...NEW, asset: { type: 'stock-jp', code: '００００' } };
    expect(await agent.read('add_product', input)).toMatchObject({
      added: false,
      similar: [{ id }],
    });
    expect(await agent.read('add_product', { ...input, notDuplicateOf: [id] })).toMatchObject({
      added: true,
    });
  });

  it('精錬分割したバーを、分割する前の買った日・買値・店と一緒に足せる', async () => {
    const { agent, account } = await start(newProduct());
    const { asset, name } = GOLD;
    const split = {
      on: '2025-05-01',
      weight: 1000,
      quantity: 1,
      shop: '架空の精錬所',
      fee: 50_000,
    };
    const lot = {
      ...{ quantity: 8, weight: 100, cost: 12_000, boughtOn: '2023-01-10', shop: '架空の金の店' },
      split: { ...split, into: 10 },
    };
    const { product } = await agent.read<{ product: { id: string } }>('add_product', {
      ...{ kind: 'asset', name, asset, lots: [lot] },
    });
    expect((await openRecord(account, product.id)).lots).toEqual([
      { id: expect.stringMatching(/^[0-9a-f]{12}$/) as string, ...lot },
    ]);
    expect(await agent.read('get_product', { id: product.id })).toMatchObject({
      // 12,000 円 × 1,000 g のうち、残っている 8 本の分
      total: { cost: 9_600_000 },
      lots: [{ split: { ...split, into: 10 } }],
    });
  });

  it('種類に合わない値と、口座番号のような値は、書かずに断る', async () => {
    const { agent, saved } = await start(newProduct());
    const before = await saved();
    const gold = { kind: 'asset', name: '架空の金', asset: { type: 'gold' } };
    const stock = { ...NEW, name: '架空の別の株' };
    for (const [input, part] of [
      [{ kind: 'asset', name: '架空の株' }, 'type'],
      [{ ...gold, lots: [{ quantity: 1 }] }, 'weight'],
      [{ ...gold, lots: [{ quantity: 1.5, weight: 10 }] }, '本数'],
      [{ ...gold, lots: [{ quantity: 1, weight: 10, wrapper: 'ideco' }] }, 'wrapper'],
      [{ ...gold, dividends: [{ amount: 1, month: 1 }] }, '金'],
      [{ ...stock, lots: [{ quantity: 1, weight: 10 }] }, 'weight'],
      [{ ...stock, lots: [{ quantity: 1, boughtOn: '2026-12-27' }] }, '今日まで'],
      [{ ...stock, lots: [{ quantity: 1, account: 'ひかり証券 123-4567890' }] }, '口座番号'],
      [{ ...stock, lots: [{ quantity: 1, holder: '１２３４５６７' }] }, '口座番号'],
      ...['123\u22124567890', '123ー4567890', '123.456.7890', '(123)4567890'].map(
        (shop) => [{ ...stock, lots: [{ quantity: 1, shop }] }, '口座番号'] as const,
      ),
      [{ ...stock, price: 100 }, 'price'],
    ] as const) {
      const { text, isError } = await agent.result('add_product', input);
      expect([input, isError, text]).toEqual([input, true, expect.stringContaining(part)]);
      expect(text).not.toMatch(/4567890|１２３/);
    }
    expect(await saved()).toEqual(before);
    expect((await agent.read('find_products', { kind: 'asset' })).products).toEqual([]);
  });
});

describe('持ち分を直す', () => {
  it('id を付ければ直し、付けなければ足す。渡さなかった項目は残る', async () => {
    const { edit, saved } = await start();
    const lots = [
      { id: LOT.id, quantity: 200, shop: '架空の店' },
      lotOf({ boughtOn: '2025-07-01', cost: 2300 }),
    ];
    expect((await edit({ lots })).text).toContain('"updated":true');
    expect((await saved()).lots).toEqual([
      { ...LOT, quantity: 200, shop: '架空の店' },
      { id: expect.any(String) as string, ...lotOf({ boughtOn: '2025-07-01', cost: 2300 }) },
    ]);
  });

  it('直すつもりで足したものは断り、別のものと確かめたときだけ足す', async () => {
    const { edit, saved } = await start();
    for (const lot of [
      // 数・買値・持ち主・口座・買った日の、どれかの入れ間違い
      lotOf({ quantity: 200 }),
      lotOf({ cost: 2100 }),
      lotOf({ boughtOn: '2024-02-04' }),
      lotOf({ holder: 'みお' }),
      lotOf({ account: '別の証券' }),
      // 前に入れた項目が抜けている
      { quantity: 100 },
      { quantity: 300, holder: 'はると' },
      lotOf({ boughtOn: undefined, quantity: 5 }),
    ]) {
      const { text, isError } = await edit({ lots: [lot] });
      expect([lot, isError, text]).toEqual([lot, true, expect.stringContaining('notDuplicateOf')]);
    }
    expect((await saved()).lots).toEqual([LOT]);
    const sure = { lots: [lotOf({ holder: 'みお' })], notDuplicateOf: [LOT.id] };
    expect((await edit(sure)).text).toContain('"updated":true');
    expect((await saved()).lots).toHaveLength(2);
  });

  it('同じものを送り直しても増えない。1 度に渡した 2 つは、2 つになる', async () => {
    const { edit, saved } = await start();
    expect((await edit({ lots: [lotOf()] })).text).toContain('"updated":false');
    const kids = ['そら', 'うみ'].map((holder) => lotOf({ holder, cost: 2222 }));
    expect((await edit({ lots: kids })).text).toContain('"updated":true');
    expect((await edit({ lots: kids })).text).toContain('"updated":false');
    expect((await saved()).lots).toHaveLength(3);
  });

  it('消すことと空にすることには「削除」が要る', async () => {
    const { agent, edit, saved } = await start({
      ...STOCK,
      dividendLog: [{ id: '000000000009', on: '2026-06-05', amount: 45 }],
    });
    const changes = [
      { lots: [{ id: LOT.id, cost: null }] },
      { removeLotIds: [LOT.id] },
      { removeDividendLogIds: ['000000000009'] },
      { asset: { code: null } },
      { asset: { profile: null } },
      { dividends: [{ amount: 45, month: 6 }] },
    ];
    for (const change of changes) {
      expect((await edit(change, agent)).text).toContain('「削除」');
    }
    for (const change of changes) {
      expect([change, (await edit(change)).text]).toEqual([
        change,
        expect.stringContaining('"updated":true'),
      ]);
    }
    const after = await saved();
    expect([after.lots, after.dividendLog, after.dividends?.length]).toEqual([
      ...[undefined, undefined, 1],
    ]);
    expect(after.asset).toEqual({ type: 'stock-jp', benefitsCheckedAt: NOW - DAY });
  });

  it('入った配当を足す・直す。同じ月の 2 つ目は、確かめたときだけ', async () => {
    const { edit, saved } = await start();
    const paid = { on: '2026-06-05', amount: 45, received: 3586 };
    await edit({ dividendLog: [paid] });
    expect((await edit({ dividendLog: [paid] })).text).toContain('"updated":false');
    const wrong = { dividendLog: [{ ...paid, on: '2026-06-06' }] };
    expect((await edit(wrong)).text).toContain('同じ月');
    const [{ id } = { id: '' }] = (await saved()).dividendLog ?? [];
    await edit({ dividendLog: [{ id, on: '2026-06-06' }] });
    expect((await saved()).dividendLog).toEqual([{ id, ...paid, on: '2026-06-06' }]);
    await edit({ dividendLog: [{ ...paid, amount: 5 }], notDuplicateOf: [id] });
    expect((await saved()).dividendLog).toHaveLength(2);
    expect((await edit({ dividendLog: [{ on: '2026-12-27', amount: 1 }] })).text).toContain(
      '今日まで',
    );
  });

  it('入った配当がいっぱいなら、人が確かめた古いものを、「削除」なしで押し出せない', async () => {
    const dividendLog = Array.from({ length: 40 }, (_, index) => ({
      id: String(index + 100).padStart(12, '0'),
      on: `20${String(20 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}-05`,
      amount: 1,
    }));
    const { agent, edit, saved } = await start({ ...STOCK, dividendLog });
    const change = { dividendLog: [{ on: '2026-06-05', amount: 45 }] };
    expect((await edit(change, agent)).text).toContain('いっぱい');
    expect((await saved()).dividendLog).toEqual(dividendLog);
  });

  it('高配当の印を付けて外せる', async () => {
    const { edit, saved } = await start();
    await edit({ asset: { highDividend: true } });
    expect((await saved()).asset?.highDividend).toBe(true);
    await edit({ asset: { highDividend: false } });
    expect((await saved()).asset).toEqual(STOCK.asset);
  });

  it('いまあるバーの一部を精錬分割できる。買った額は変わらない', async () => {
    const lots = [{ ...GOLD.lots[0], quantity: 2 }];
    const { id, agent, edit, detail, saved } = await start({ ...GOLD, lots });
    const split = { on: '2026-05-01', weight: 1000, quantity: 1, fee: 50_000 };
    const change = { lots: [{ id: BAR.id, weight: 100, quantity: 10, split }] };
    const { total } = await detail();
    const wrong = { ...change.lots[0], split: { ...split, weight: 500 } };
    expect((await edit({ lots: [wrong] })).isError).toBe(true);
    await edit(change);
    expect((await saved()).lots).toMatchObject([
      { id: BAR.id, weight: 1000, quantity: 1 },
      { weight: 100, quantity: 10, cost: 12_000, boughtOn: BAR.boughtOn, split },
    ]);
    expect((await detail()).total).toEqual(total);
    // 送り直しても、残りまで分割しない
    const again = await agent.result('update_product', { id, version: 1, ...change });
    expect(again.text).toContain('"updated":false');
    expect((await saved()).lots).toHaveLength(2);
  });

  it('消すと「消したもの」に入る', async () => {
    const { id, deleter, saved } = await start();
    const input = { id, version: 1, name: STOCK.name };
    expect(await deleter.read('delete_product', input)).toMatchObject({ deleted: true });
    expect((await saved()).deletedAt).toBe(NOW);
  });
});

describe('共有の保管庫', () => {
  it('更新すると、1 件ごとに知らせる。「見るだけ」の人は、どちらも使えない', async () => {
    const { server, owner, guest, vault, agent } = await setUpShared();
    const ids = [await addShared(owner, STOCK), await addShared(owner, STOCK)];
    const updates = ids.map((id) => ({ id, ...price(2700) }));
    const updateEach = async (where: object) => {
      const found: boolean[] = [];
      for (const update of updates) {
        const input = { ...where, updates: [update] };
        const { results } = await agent.read<Updated>('update_assets', input);
        found.push(...results.map(({ updated }) => updated));
      }
      return found;
    };
    expect(await updateEach({ vault })).toEqual([true, true]);
    expect(await noticesOf(owner, 'agent-edited')).toHaveLength(2);
    expect(await openShared(owner, ids[0] ?? '')).toMatchObject({ agent: { by: guest.id } });
    // 送り直しでは、知らせない
    expect(await updateEach({ vault })).toEqual([false, false]);
    expect(await noticesOf(owner, 'agent-edited')).toHaveLength(2);
    // 指定しなければ、自分だけの保管庫を見る
    expect(await updateEach({})).toEqual([false, false]);

    await owner.setRole(guest, 'view');
    server.time += DAY;
    for (const [name, input] of [
      ['list_stale_assets', { vault }],
      ['update_assets', { vault, updates: updates.slice(0, 1) }],
    ] as const) {
      expect((await agent.result(name, input)).text).toContain('view_only');
    }
    expect(await noticesOf(owner, 'agent-edited')).toHaveLength(2);
  });
});

describe('費用', () => {
  it('自分だけの保管庫なら、1 件 7 行と、呼んだ 2 行', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { id, update, updateAll, add } = await start(STOCK, { DB });
    // はじめの 1 回で、日ごとの行を作っておく
    await update(price(2700));
    const others = [id, await add(STOCK), await add(STOCK)];
    const before = written();
    await updateAll(others.map((key) => ({ id: key, ...price(2800) })));
    expect(written() - before).toBe(3 * (2 + 7));
  });

  it('共有の保管庫なら、1 件に 2 行増える', async () => {
    const { DB, written, mostValues } = meteredD1(env.DB);
    const { owner, vault, agent } = await setUpShared({}, { DB });
    const measure = async (work: () => Promise<unknown>) => {
      const before = written();
      await work();
      return written() - before;
    };
    const add = async (count: number) => {
      const ids: string[] = [];
      for (let index = 0; index < count; index += 1) ids.push(await addShared(owner, STOCK));
      return ids.map((id) => ({ id, ...price(2700) }));
    };
    // はじめの 1 回で、日ごとの行を作っておく
    await agent.read('update_assets', { vault, updates: await add(1) });
    const updates = await add(MAX_ASSET_UPDATES);
    const rows = await measure(() => agent.read('update_assets', { vault, updates }));
    expect(rows).toBeLessThanOrEqual(2 + MAX_ASSET_UPDATES * (7 + 2));
    expect(rows).toBeGreaterThan(MAX_ASSET_UPDATES * 7);
    expect(await measure(() => agent.read('update_assets', { vault, updates }))).toBe(2);
    expect(await measure(() => agent.read('list_stale_assets', { vault }))).toBe(2);
    expect(mostValues()).toBeLessThanOrEqual(100);
  });
});
