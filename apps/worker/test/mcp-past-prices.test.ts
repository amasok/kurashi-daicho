// 積立と再投資で足りない日の値段を、頼む・入れる (docs/assets.md の「積立と再投資」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const [HARUTO, MIO] = ['000000000001', '000000000002'];
const NOW = Date.UTC(2026, 11, 26, 3);
const FUND = {
  ...{ kind: 'asset', name: 'ほしぞら全世界株式' },
  asset: {
    ...{ type: 'fund', per: 10_000, dividendsCheckedAt: NOW },
    distribution: { day: 20, months: [12] },
    profile: { text: '世界の株に分けて持つ。', on: '2026-12-20' },
  },
  lots: [
    {
      ...{ id: HARUTO, holder: 'はると', account: 'ひかり証券', wrapper: 'nisa-tsumitate' },
      ...{ quantity: 100_000, cost: 20_000 },
      plans: [{ amount: 54_321, day: 10, from: '2026-10' }],
    },
    {
      ...{ id: MIO, holder: 'みお', account: 'みどり証券', wrapper: 'specific' },
      ...{ quantity: 200_000, cost: 20_000 },
      plans: [{ amount: 30_000, day: 10, from: '2026-11' }],
      reinvests: [{ from: '2026-12' }],
    },
  ],
  quotes: [{ on: '2026-12-25', price: 25_000, checkedAt: NOW }],
};

interface Asked {
  readonly on: string;
  readonly needsDistribution?: true;
}
interface Stale {
  readonly assets: { readonly stale: string[]; readonly pastDates?: Asked[] }[];
}
interface Result {
  readonly updated: boolean;
  readonly unchanged?: true;
  readonly ignoredDates?: string[];
  readonly date?: string;
  readonly message?: string;
}

async function start(fields: object = FUND, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const list = () => agent.read<Stale>('list_stale_assets');
  const asked = async () => (await list()).assets[0]?.pastDates?.map(({ on }) => on);
  const update = async (input: object) => {
    const { results } = await agent.read<{ results: Result[] }>('update_assets', {
      updates: [{ id, ...input }],
    });
    const [first] = results;
    if (!first) throw new Error('結果がない');
    return first;
  };
  const saved = () => openRecord(account, id);
  return { ...made, id, list, asked, update, saved };
}
const at = (on: string, price = 24_000) => ({ on, price });
const PLANS = [at('2026-10-13'), at('2026-11-10'), at('2026-12-10')];

describe('list_stale_assets', () => {
  it('値段が新しくても、足りない日を頼む。だれが、いくら積み立てているかは返さない', async () => {
    const { list } = await start();
    const found = await list();
    expect(found.assets).toEqual([
      expect.objectContaining({
        stale: [],
        pastDates: [
          { on: '2026-10-13' },
          { on: '2026-11-10' },
          { on: '2026-12-10' },
          { on: '2026-12-21', needsDistribution: true },
        ],
      }),
    ]);
    const text = JSON.stringify(found);
    for (const hidden of ['54321', '30000', '100000', '200000', 'はると', 'みお', '証券', 'nisa']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('何年もためていても、1 度に頼む日は 12 個まで', async () => {
    const plans = [{ amount: 1000, day: 10, from: '2020-01' }];
    const { asked } = await start({ ...FUND, lots: [{ id: HARUTO, quantity: 1, plans }] });
    expect(await asked()).toHaveLength(12);
  });
});

describe('update_assets の dates', () => {
  it('いまの値段と一緒に入れられ、残っている日を返すので、続けて呼べば済む', async () => {
    const { update, saved } = await start();
    const first = await update({ price: 25_000, priceOn: '2026-12-25', dates: PLANS });
    expect(first).toEqual({
      ...{ id: expect.any(String) as string, updated: true },
      pastDates: [{ on: '2026-12-21', needsDistribution: true }],
      message: expect.stringContaining('続けて update_assets') as string,
    });
    // 残りの日を渡さなくても、残っていることは伝える
    expect(await update({ profile: '架空の投資信託。' })).toHaveProperty('pastDates');
    const last = await update({ dates: [{ ...at('2026-12-21'), distribution: 50 }] });
    expect(last).toMatchObject({ updated: true });
    expect(last).not.toHaveProperty('pastDates');
    expect(last).not.toHaveProperty('message');
    expect((await saved()).quotes?.at(-1)?.price).toBe(25_000);
  });

  it('頼んだ日の値段を入れると、全員の分を買い増し、いまの値段は変えない', async () => {
    const { update, saved, asked } = await start();
    expect(await update({ dates: PLANS })).toMatchObject({ updated: true });
    const { trades, quotes, agent } = await saved();
    expect(trades?.map(({ lotId, on, quantity, from }) => [lotId, on, quantity, from])).toEqual([
      [HARUTO, '2026-10-13', 22_633, 'plan'],
      [HARUTO, '2026-11-10', 22_633, 'plan'],
      [MIO, '2026-11-10', 12_500, 'plan'],
      [HARUTO, '2026-12-10', 22_633, 'plan'],
      [MIO, '2026-12-10', 12_500, 'plan'],
    ]);
    expect(quotes).toEqual(FUND.quotes);
    // 予定どおりの買い増しなので、確かめてもらう印は付けない
    expect(agent).toMatchObject({ action: 'edited', unchecked: [] });
    expect(await asked()).toEqual(['2026-12-21']);
  });

  it('大きく違う値段で足した買い増しには、確かめてもらう印を付ける', async () => {
    const { update, saved } = await start();
    const far = { ...at('2026-11-10', 90_000), priceChecked: true };
    await update({ dates: [at('2026-10-13'), far, { ...at('2026-12-10'), priceChecked: true }] });
    const { trades = [], agent } = await saved();
    const doubted = trades.filter(({ on }) => on === '2026-11-10').map(({ id }) => `trade:${id}`);
    expect(doubted).toHaveLength(2);
    expect(agent?.unchecked.toSorted()).toEqual(doubted.toSorted());
  });

  it('間違えた値段を先に入れて、それに合わせた値段で足しても、確かめてもらう', async () => {
    const { update, saved, agent, id } = await start();
    const wrong = { id, price: 250_000, priceOn: '2026-12-26', priceChecked: true };
    await agent.result('update_prices', { prices: [wrong] });
    expect(await update({ dates: PLANS.map(({ on }) => at(on, 250_000)) })).toMatchObject({
      updated: true,
    });
    const { trades = [], agent: mark } = await saved();
    expect(trades).toHaveLength(5);
    expect(mark?.unchecked).toEqual(trades.map((trade) => `trade:${trade.id}`));
  });

  it('値段がまだないものを、いまの値段と一緒に入れた買い増しは、確かめてもらう', async () => {
    const { update, saved } = await start({ ...FUND, quotes: undefined });
    await update({ price: 250_000, priceOn: '2026-12-26', dates: [at('2026-10-13', 250_000)] });
    const { trades = [], agent } = await saved();
    expect(trades).toHaveLength(1);
    expect(agent?.unchecked).toContain(`trade:${trades[0]?.id ?? '-'}`);
  });

  it('今日の値段と一緒に入れられ、送り直しても増えない', async () => {
    const { update, saved } = await start();
    const input = { ...{ price: 25_500, priceOn: '2026-12-26' }, dates: PLANS };
    expect(await update(input)).toMatchObject({ updated: true });
    const before = await saved();
    expect(before.quotes?.at(-1)).toMatchObject({ on: '2026-12-26', price: 25_500 });
    expect(await update(input)).toMatchObject({
      ...{ updated: false, unchanged: true },
      ignoredDates: ['2026-10-13', '2026-11-10', '2026-12-10'],
    });
    expect(await saved()).toEqual(before);
  });

  it('頼んでいない日は使わず、ほかは書く', async () => {
    const { update, saved } = await start();
    const result = await update({ dates: [at('2026-10-12'), at('2026-10-13')] });
    expect(result).toMatchObject({ updated: true, ignoredDates: ['2026-10-12'] });
    expect((await saved()).trades).toHaveLength(1);
  });

  it('その日はないと返すと、次の営業日を頼み直す', async () => {
    const { update, asked, saved } = await start();
    await update({ dates: [{ on: '2026-10-13', none: true }] });
    expect(await asked()).toEqual(['2026-10-14', '2026-11-10', '2026-12-10', '2026-12-21']);
    expect((await saved()).trades).toBeUndefined();
  });

  it('「ない」の次の営業日と、止まった日は、値段を確かめていないので、頼むまで使わない', async () => {
    const { update, saved, asked } = await start();
    const result = await update({ dates: [{ on: '2026-10-13', none: true }, at('2026-10-14', 1)] });
    expect(result).toMatchObject({ updated: true, ignoredDates: ['2026-10-14'] });
    for (let count = 0; count < 10; count += 1) {
      await update({ dates: [{ on: (await asked())?.[0], none: true }] });
    }
    expect((await asked())?.[0]).toBe('2026-11-10');
    expect(await update({ dates: [at('2026-10-28', 1)] })).toMatchObject({
      ...{ unchanged: true, ignoredDates: ['2026-10-28'] },
    });
    expect((await saved()).trades).toBeUndefined();
  });

  it('決算日は、分配金を付けて、前の日から順に入れる', async () => {
    const { update, saved, asked } = await start();
    const paid = { ...at('2026-12-21'), distribution: 100 };
    const early = await update({ dates: [paid] });
    expect(early).toMatchObject({ updated: false, date: '2026-12-21' });
    expect(early.message).toContain('古い日から');
    // 断った 1 件は、何も書かない
    expect(await update({ dates: [at('2026-12-10'), paid] })).toMatchObject({ updated: false });
    expect((await saved()).trades).toBeUndefined();
    await update({ dates: PLANS });
    const missing = await update({ dates: [at('2026-12-21')] });
    expect(missing.message).toContain('distribution');
    expect(await update({ dates: [paid] })).toMatchObject({ updated: true });
    const { trades } = await saved();
    // 225,000 口の 2,250 円から税を引いた 1,792 円
    expect(trades?.find(({ from }) => from === 'reinvest')).toMatchObject({
      ...{ lotId: MIO, quantity: 746, price: 24_000 },
    });
    expect(await asked()).toBeUndefined();
  });

  it('桁の違う値段は断り、確かめた印があれば書く', async () => {
    const { update, saved } = await start();
    const wrong = at('2026-10-13', 2400);
    const refused = await update({ dates: [wrong] });
    expect(refused).toMatchObject({ updated: false, date: '2026-10-13' });
    expect(refused.message).toContain('priceJump');
    await update({ dates: [{ ...wrong, priceChecked: true }] });
    expect((await saved()).trades).toHaveLength(1);
  });

  it('分配金に、基準価額を入れたら断る', async () => {
    const { update } = await start();
    await update({ dates: PLANS });
    const swapped = { ...at('2026-12-21'), distribution: 24_000 };
    expect(await update({ dates: [swapped] })).toMatchObject({ updated: false });
  });

  it('分配金が 0 なら、済んだことにして、人が確かめる印を付ける', async () => {
    const { update, saved, asked } = await start();
    await update({ dates: PLANS });
    await update({ dates: [{ ...at('2026-12-21'), distribution: 0 }] });
    expect(await asked()).toBeUndefined();
    const { agent, trades } = await saved();
    expect(trades?.some(({ from }) => from === 'reinvest')).toBe(false);
    expect(agent?.unchecked).toContain(`round:${MIO}:2026-12`);
  });

  it('積立の額で 1 口も買えない値段は、確かめたと言われても断り、また頼む', async () => {
    const { update, saved, asked } = await start();
    const refused = await update({
      dates: [{ ...at('2026-10-13', 999_999_999), priceChecked: true }],
    });
    expect(refused).toMatchObject({ updated: false, date: '2026-10-13' });
    expect(refused.message).toContain('1 口も買えません');
    expect((await saved()).trades).toBeUndefined();
    expect((await asked())?.[0]).toBe('2026-10-13');
  });

  it('分配金が基準価額の 1 割を超えたら断り、確かめた印があれば書く', async () => {
    const { update, saved } = await start();
    await update({ dates: PLANS });
    const large = { ...at('2026-12-21'), distribution: 2400.0001 };
    const refused = await update({ dates: [large] });
    expect(refused).toMatchObject({ updated: false, date: '2026-12-21' });
    expect(refused.message).toContain('10 %');
    expect((await saved()).trades).toHaveLength(5);
    expect(await update({ dates: [{ ...large, priceChecked: true }] })).toMatchObject({
      updated: true,
    });
  });

  it('ちょうど 1 割の分配金は、そのまま書く', async () => {
    const { update } = await start();
    await update({ dates: PLANS });
    const paid = { ...at('2026-12-21'), distribution: 2400 };
    expect(await update({ dates: [paid] })).toMatchObject({ updated: true });
  });

  it('まだ値段のない資産では、一緒に渡した最新の値段と比べ、なければ求める', async () => {
    const { update, saved } = await start({ ...FUND, quotes: [] });
    const dates = [at('2026-10-13', 2400)];
    const alone = await update({ dates });
    expect(alone).toMatchObject({ updated: false, date: '2026-10-13' });
    expect(alone.message).toContain('一緒に渡してください');
    const latest = { price: 25_000, priceOn: '2026-12-25' };
    const jumped = await update({ ...latest, dates });
    expect(jumped).toMatchObject({
      ...{ updated: false, date: '2026-10-13' },
      last: { price: 25_000, on: '2026-12-25' },
    });
    expect((await saved()).trades).toBeUndefined();
    expect(await update({ ...latest, dates: PLANS })).toMatchObject({ updated: true });
    expect((await saved()).trades).toHaveLength(5);
  });

  it('形の違うものは、書かずに断る', async () => {
    const { agent, id, saved } = await start();
    const wrong: unknown[] = [
      [],
      [{ on: '2026-10-13' }],
      [{ on: '2026-10-13', price: 0 }],
      [{ on: '2026-10-13', price: 1, none: true }],
      [{ on: '2026-10-13', none: false }],
      [{ on: '2026-10-32', price: 1 }],
      [{ ...at('2026-10-13'), distribution: -1 }],
      [{ ...at('2026-10-13'), quantity: 1 }],
      [at('2026-10-13'), at('2026-10-13')],
      Array.from({ length: 4 }, (_, index) => at(`2026-10-1${String(index + 3)}`)),
    ];
    for (const dates of wrong) {
      const result = await agent.result('update_assets', { updates: [{ id, dates }] });
      expect([dates, result.isError]).toEqual([dates, true]);
    }
    expect((await saved()).trades).toBeUndefined();
  });

  it('同じ日を同時に何度送っても、1 か月に 1 つだけになる', async () => {
    const { update, saved } = await start();
    await Promise.all([1, 2, 3].map(() => update({ dates: PLANS })));
    expect((await saved()).trades).toHaveLength(5);
  });

  it('日付をいくつ入れても、書く行は 1 件分のまま', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { update } = await start(FUND, { DB });
    // はじめの 1 回で、日ごとの行を作っておく
    await update({ dates: [at('2026-10-13')] });
    const before = written();
    await update({ dates: PLANS.slice(1) });
    expect(written() - before).toBe(2 + 7);
  });
});

it('get_product は、積立と再投資の設定を見せる', async () => {
  const { agent, id } = await start();
  const { lots } = await agent.read<{ lots: object[] }>('get_product', { id });
  expect(lots[0]).toMatchObject({ monthlyPlan: { amount: 54_321, day: 10, from: '2026-10' } });
  expect(lots[1]).toMatchObject({ reinvestsDistributions: true });
});
