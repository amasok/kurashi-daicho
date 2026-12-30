// 株式分割と併合を入れる道具と、値段で分割に気づく所 (docs/assets.md の「株式分割・併合」)。値は架空のもの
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
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const [HARUTO, MIO] = ['000000000001', '000000000002'];
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp', code: '0000' } },
  lots: [
    {
      ...{ id: HARUTO, holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03' },
    },
    { id: MIO, holder: 'みお', account: 'みどり証券', quantity: 33, cost: 2500 },
  ],
  quotes: [{ on: '2026-12-14', price: 3000, checkedAt: NOW - 12 * DAY }],
  dividends: [{ id: '000000000003', month: 6, amount: 45, checkedAt: NOW - 20 * DAY }],
};
const SPLIT = { on: '2026-12-21', from: 1, to: 5 };
const MERGER = { on: '2026-12-21', from: 10, to: 1 };

interface Numbers {
  readonly quantity?: number;
  readonly cost?: number;
}
interface Answer {
  readonly recorded: boolean;
  readonly unchanged?: true;
  readonly split?: { readonly id: string; readonly applied?: boolean };
  readonly lots?: {
    readonly id: string;
    readonly before: Numbers;
    readonly after: Numbers;
    readonly hasFraction?: true;
    readonly excluded?: true;
  }[];
  readonly dividends?: object[];
  readonly message: string;
}
interface Detail {
  readonly version: number;
  readonly lots: (Numbers & { readonly id: string; readonly value?: number })[];
  readonly quote?: object;
  readonly quotes: object[];
  readonly stockSplits?: { readonly id: string; readonly applied: boolean }[];
  readonly total: object;
  readonly dividends: object[];
}

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const split = (input: object, by = agent) =>
    by.read<Answer>('record_stock_split', { id, ...input });
  const refusal = async (input: object, tool = 'record_stock_split', by = agent) => {
    const { isError, text } = await by.result(tool, { id, ...input });
    expect(isError).toBe(true);
    return text;
  };
  const saved = () => openRecord(account, id);
  const detail = () => agent.read<Detail>('get_product', { id });
  const price = async (value: number, priceOn: string, more: object = {}) =>
    agent.read<{ written: number; refused?: { last?: object; message: string }[] }>(
      'update_prices',
      { prices: [{ id, price: value, priceOn, ...more }] },
    );
  return { ...made, deleter, id, split, refusal, saved, detail, price };
}

describe('record_stock_split', () => {
  it('確かめた印がなければ、書かずに、持ち分ごとの前と後を返す', async () => {
    const { split, saved } = await start();
    const before = await saved();
    for (const more of [{}, { checked: false }]) {
      expect(await split({ ...SPLIT, ...more })).toMatchObject({
        recorded: false,
        split: SPLIT,
        lots: [
          {
            id: HARUTO,
            before: { quantity: 100, cost: 2000 },
            after: { quantity: 500, cost: 400 },
          },
          { id: MIO, before: { quantity: 33, cost: 2500 }, after: { quantity: 165, cost: 500 } },
        ],
        dividends: [{ month: 6, before: 45, after: 9 }],
        message: expect.stringContaining('checked を true') as string,
      });
    }
    expect(await saved()).toEqual(before);
  });

  it('確かめたら 1 回で全部の持ち分が直り、買った額と評価額は変わらず、印が付く', async () => {
    const { split, saved, detail } = await start();
    const before = await detail();
    expect(await split({ ...SPLIT, checked: true })).toMatchObject({
      recorded: true,
      split: { applied: true },
      message: expect.stringContaining('人に伝えて') as string,
    });
    const after = await detail();
    expect(after).toMatchObject({
      lots: [
        { quantity: 500, cost: 400 },
        { quantity: 165, cost: 500 },
      ],
      quote: { price: 600, on: '2026-12-14' },
      dividends: [{ amount: 9 }],
      stockSplits: [{ ...SPLIT, applied: true }],
      total: before.total,
    });
    const { agent: mark, stockSplits = [] } = await saved();
    expect(mark?.unchecked).toEqual([
      `dividend:000000000003`,
      `stockSplit:${stockSplits[0]?.id ?? ''}`,
    ]);
  });

  it('送り直しても増えず、違う比率と近い日付は断る', async () => {
    const { split, saved, refusal } = await start();
    await split({ ...SPLIT, checked: true });
    const before = await saved();
    for (const checked of [true, undefined]) {
      expect(await split({ ...SPLIT, checked })).toMatchObject({
        recorded: false,
        unchanged: true,
      });
    }
    expect(await split({ on: SPLIT.on, from: 2, to: 10 })).toMatchObject({ unchanged: true });
    expect(await refusal({ ...SPLIT, to: 2, checked: true })).toContain('違う中身');
    expect(await refusal({ ...SPLIT, on: '2026-12-22', checked: true })).toContain('31 日以内');
    expect(await saved()).toEqual(before);
  });

  it('端数が出たら知らせ、証券会社の数を受け取る。離れた数は断る', async () => {
    const { split, refusal, detail } = await start();
    const asked = await split(MERGER);
    expect(asked.lots?.map(({ hasFraction }) => hasFraction)).toEqual([undefined, true]);
    expect(asked.message).toContain('hasFraction');
    const counted = (quantity: number) => ({
      ...{ ...MERGER, checked: true },
      counts: [{ lotId: MIO, quantity }],
    });
    expect(await refusal(counted(33))).toContain('1 より離れています');
    expect(await split(counted(4))).toMatchObject({ recorded: true });
    expect(await split(counted(4))).toMatchObject({ unchanged: true });
    expect((await detail()).lots).toMatchObject([{ quantity: 10 }, { quantity: 4 }]);
  });

  it('併合で 0 株になった持ち分は、0 と入れられる', async () => {
    const [first, second] = STOCK.lots;
    const { split, detail } = await start({ ...STOCK, lots: [first, { ...second, quantity: 9 }] });
    const input = { ...MERGER, checked: true, counts: [{ lotId: MIO, quantity: 0 }] };
    expect(await split(input)).toMatchObject({ recorded: true });
    expect((await detail()).lots).toMatchObject([{ quantity: 10 }, { quantity: 0 }]);
  });

  it('もう分割の後の数の持ち分を外せる。ない持ち分は断る', async () => {
    const { split, refusal, detail } = await start();
    expect(await refusal({ ...SPLIT, excludeLotIds: ['00000000000f'] })).toContain(
      '持ち分ではない',
    );
    const result = await split({ ...SPLIT, excludeLotIds: [MIO], checked: true });
    expect(result.lots?.[1]).toMatchObject({ excluded: true, after: { quantity: 33 } });
    expect(await detail()).toMatchObject({
      lots: [{ quantity: 500 }, { quantity: 33, cost: 2500 }],
      stockSplits: [{ excludedLotIds: [MIO] }],
    });
  });

  it('先の日付は予定になり、その日から、どの道具でも反映される', async () => {
    const { server, split, refusal, detail, saved, agent, id } = await start();
    const input = { on: '2027-01-15', from: 1, to: 5 };
    expect(await split(input)).toMatchObject({
      split: { planned: true },
      lots: [{ after: { quantity: 500 } }, {}],
    });
    expect(await refusal({ ...input, excludeLotIds: [MIO] })).toContain('日付が先の分割');
    expect(await split({ ...input, checked: true })).toMatchObject({
      recorded: true,
      split: { applied: false },
      message: expect.stringContaining('予定') as string,
    });
    expect(await detail()).toMatchObject({
      lots: [{ quantity: 100 }, { quantity: 33 }],
      stockSplits: [{ applied: false }],
    });
    // 日本の 1 月 15 日になった
    server.time = Date.UTC(2027, 0, 14, 15);
    const due = await detail();
    expect(due).toMatchObject({
      lots: [{ quantity: 500, cost: 400 }, { quantity: 165 }],
      quote: { price: 600 },
      stockSplits: [{ applied: true }],
    });
    expect((await saved()).stockSplits?.[0]?.done).toBeUndefined();
    // 書く道具は、当てたものを書く。分割は、エージェントが直した項目に数えない
    const trade = { id, kind: 'buy', lotId: HARUTO, on: '2027-01-15', quantity: 100, price: 610 };
    await agent.read('record_trade', trade);
    const written = await saved();
    expect(written.stockSplits?.[0]?.done).toBe(true);
    expect(written.trades?.filter(({ from }) => from === 'stock-split')).toHaveLength(2);
    expect(written.agent?.unchecked).not.toContain('dividend:000000000003');
    expect((await detail()).lots[0]).toMatchObject({ quantity: 600 });
  });

  it('値段の記録だけにある値段から、前の版のための写しを作る', async () => {
    const { split, saved, price, detail } = await start();
    expect(await price(3100, '2026-12-16')).toMatchObject({ written: 1 });
    await split({ ...SPLIT, checked: true });
    expect((await saved()).quotes).toMatchObject([
      { on: '2026-12-14', price: 3000 },
      { on: '2026-12-17', price: 620, carried: { on: '2026-12-16' } },
    ]);
    expect((await detail()).quotes).toEqual([
      { on: '2026-12-16', price: 620 },
      { on: '2026-12-14', price: 600 },
    ]);
  });

  it('取り消しには「削除」の許可が要り、全部が元に戻る', async () => {
    const { split, refusal, detail, deleter, id } = await start();
    const before = await detail();
    await split({ ...SPLIT, checked: true });
    const { version, stockSplits = [] } = await detail();
    const removal = { version, removeStockSplitIds: stockSplits.map((each) => each.id) };
    expect(await refusal(removal, 'update_product')).toContain('「削除」');
    expect(await deleter.read('update_product', { id, ...removal })).toMatchObject({
      updated: true,
    });
    const after = await detail();
    expect(after).toEqual({ ...before, version: after.version, agent: undefined });
  });

  it.each([
    ['金', { ...STOCK, asset: { type: 'gold' }, lots: [], quotes: [], dividends: [] }, '株・ETF'],
    ['手放したもの', { ...STOCK, disposedOn: '2026-12-01' }, '手放した'],
    ['製品', {}, '株・ETF'],
  ])('%sは断る', async (_, fields, reason) => {
    const { refusal } = await start(fields);
    expect(await refusal({ ...SPLIT, checked: true })).toContain(reason);
  });

  it.each([
    [{ ...SPLIT, to: 1 }],
    [{ ...SPLIT, from: 0 }],
    [{ ...SPLIT, to: 1.5 }],
    [{ ...SPLIT, to: 10_001 }],
    [{ ...SPLIT, on: '2026-02-30' }],
    [{ ...SPLIT, counts: [{ lotId: MIO, quantity: -1 }] }],
    [{ ...SPLIT, counts: [{ lotId: MIO, quantity: 1 }], excludeLotIds: [MIO] }],
    [{ ...SPLIT, name: 'ほしぞら自動車' }],
  ])('%j は引数の間違い', async (input) => {
    const { refusal, saved } = await start();
    const before = await saved();
    expect(await refusal({ ...input, checked: true })).toContain('引数が違います');
    expect(await saved()).toEqual(before);
  });

  it('同時に 2 回呼んでも、1 回分になる', async () => {
    const { split, detail } = await start();
    const results = await Promise.all([1, 2].map(() => split({ ...SPLIT, checked: true })));
    expect(results.filter(({ recorded }) => recorded)).toHaveLength(1);
    expect((await detail()).lots).toMatchObject([{ quantity: 500 }, { quantity: 165 }]);
  });

  it('優待の条件は直さず、確かめるように伝える', async () => {
    const steps = [{ quantity: 100, value: 1000 }];
    const benefits = [
      { id: '000000000009', name: '商品券', kind: 'amount', months: [3], steps, checkedAt: NOW },
    ];
    const { split, detail } = await start({ ...STOCK, benefits });
    expect((await split({ ...SPLIT, checked: true })).message).toContain('優待の条件');
    expect(await detail()).toMatchObject({
      benefitsToCheck: true,
      benefits: [{ steps: [{ quantity: 100 }] }],
    });
  });
});

describe('値段で分割に気づく', () => {
  const recent = {
    ...STOCK,
    quotes: [{ on: '2026-12-16', price: 3000, checkedAt: NOW - 10 * DAY }],
  };

  it.each([
    ['1:2 で少し上がった', 1560],
    ['2:3', 2000],
    ['2:1 の併合', 5700],
  ])('%sは、記録するか確かめるまで入らない', async (_, value) => {
    const { price, id, agent } = await start(recent);
    const { written, refused = [] } = await price(value, '2026-12-22');
    expect(written).toBe(0);
    expect(refused).toMatchObject([
      {
        last: { price: 3000, on: '2026-12-16' },
        message: expect.stringContaining('record_stock_split') as string,
      },
    ]);
    const update = { id, price: value, priceOn: '2026-12-22' };
    const { results } = await agent.read<{ results: object[] }>('update_assets', {
      updates: [update],
    });
    expect(results).toMatchObject([{ updated: false, last: { price: 3000 } }]);
    expect(await price(value, '2026-12-22', { priceChecked: true })).toMatchObject({ written: 1 });
  });

  it.each([2250, 2400, 3900, 4200])('ふつうの値動き (3000 → %d) は断らない', async (value) => {
    const { price } = await start(recent);
    expect(await price(value, '2026-12-22')).toMatchObject({ written: 1 });
  });

  it('記録済みの分割で説明がつく値段は、大きな比率でもそのまま入る', async () => {
    const { split, price, detail } = await start(recent);
    expect((await price(610, '2026-12-22')).refused?.[0]?.message).toContain('record_stock_split');
    await split({ ...SPLIT, checked: true });
    expect(await price(610, '2026-12-22')).toMatchObject({ written: 1 });
    expect(await detail()).toMatchObject({
      quote: { price: 610, on: '2026-12-22' },
      quotes: [{ price: 610 }, { price: 600, on: '2026-12-16' }],
    });
    // 分割の前の値段を入れ直そうとすると、断る
    expect(await price(3050, '2026-12-23')).toMatchObject({ written: 0 });
  });

  it('権利落ち日から、数と値段が一緒に替わり、評価額が減って見えない', async () => {
    const { agent, id, split, price, detail } = await start({
      ...recent,
      quotes: [{ on: '2026-12-24', price: 3000, checkedAt: NOW - 2 * DAY }],
    });
    // 12 月 29 日の分割の権利落ち日は、2 営業日前の 25 日
    await split({ on: '2026-12-29', from: 1, to: 5, checked: true });
    expect(await price(620, '2026-12-25')).toMatchObject({ written: 1 });
    expect(await detail()).toMatchObject({
      quote: { price: 620 },
      lots: [{ quantity: 500, value: 310_000 }, {}],
      stockSplits: [{ on: '2026-12-29', changesOn: '2026-12-25' }],
    });
    const trade = { kind: 'buy', lotId: HARUTO, on: '2026-12-25', quantity: 10, price: 620 };
    await agent.read('record_trade', { id, ...trade });
    expect(await detail()).toMatchObject({ lots: [{ quantity: 510 }, {}] });
  });
});

it('読んだ後に人が買い増しを足しても、合う', async () => {
  const made = await start();
  const { split, detail, library, account, id } = made;
  const trades = [
    {
      id: '0000000000aa',
      lotId: HARUTO,
      on: '2026-12-01',
      kind: 'buy',
      quantity: 100,
      price: 3000,
    },
  ];
  beforeWrite(made, async (attempt) => {
    if (attempt > 1) return;
    const theirs = newProduct({ ...STOCK, trades });
    await library.write(id, 1, { record: await sealProduct(account, id, theirs, 2) });
  });
  expect(await split({ ...SPLIT, checked: true })).toMatchObject({ recorded: true });
  expect((await detail()).lots[0]).toMatchObject({ quantity: 1000, cost: 500 });
});

it('書くのは 1 回分だけ', async () => {
  const { DB, written } = meteredD1(env.DB);
  const { split } = await start(STOCK, { DB });
  await split({ on: '2027-03-15', from: 1, to: 2, checked: true });
  const before = written();
  await split({ ...SPLIT, checked: true });
  expect(written() - before).toBe(2 + 7);
  const after = written();
  await split({ ...SPLIT, checked: true });
  await split({ on: '2027-06-15', from: 1, to: 2 });
  // 呼んだ回数だけ
  expect(written() - after).toBeLessThanOrEqual(2 * 2);
});
