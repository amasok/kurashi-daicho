// 売買を足す道具と、いまの数・売買を見る・直す道具 (docs/assets.md の「売買の記録」)。値は架空のもの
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
const LOT = '000000000001';
const OTHER = '000000000002';
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [
    {
      ...{ id: LOT, holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 100, cost: 1000, boughtOn: '2024-02-03' },
    },
    { id: OTHER, holder: 'みお', account: 'ひかり証券', quantity: 10, cost: 900 },
  ],
  quotes: [{ on: '2026-12-24', price: 2000, checkedAt: 1 }],
};
const BUY = { kind: 'buy', holder: 'はると', on: '2026-12-01', quantity: 100, price: 2000 };

interface Trade {
  readonly id: string;
  readonly [key: string]: unknown;
}
interface Recorded {
  readonly recorded: boolean;
  readonly trade?: Trade;
  readonly lot?: object;
  readonly lots?: { readonly id: string }[];
  readonly duplicates?: Trade[];
  readonly candidates?: { readonly id: string }[];
  readonly cursor?: string;
  readonly message: string;
}
interface Detail {
  readonly version: number;
  readonly trades?: Trade[];
  readonly lots?: { readonly id: string; readonly [key: string]: unknown }[];
  readonly [key: string]: unknown;
}

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const record = (input: object, by = agent) => by.read<Recorded>('record_trade', { id, ...input });
  const refusal = async (input: object, by = agent) => {
    const result = await by.result('record_trade', { id, ...input });
    expect(result.isError).toBe(true);
    return result.text;
  };
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object, by = deleter) =>
    by.result('update_product', { id, version: (await detail()).version, ...input });
  const saved = () => openRecord(account, id);
  return { ...made, deleter, id, record, refusal, detail, edit, saved };
}

describe('record_trade', () => {
  it('買い増しと、一部を売ったことを足すと、いまの数と平均の買値が返る', async () => {
    const { record, detail, saved } = await start();
    const bought = await record(BUY);
    expect(bought).toMatchObject({
      recorded: true,
      trade: { lotId: LOT, on: '2026-12-01', kind: 'buy', quantity: 100, price: 2000 },
      lot: { id: LOT, quantity: 200, cost: 1500, startedWith: { quantity: 100, cost: 1000 } },
      message: expect.stringContaining('平均の買値') as string,
    });
    const sold = await record({ ...BUY, kind: 'sell', on: undefined, quantity: 50, price: 2100 });
    expect(sold).toMatchObject({
      ...{ recorded: true, trade: { on: TODAY, gain: 30_000 }, lot: { quantity: 150, cost: 1500 } },
      product: { total: { value: 320_000, cost: 234_000 } },
    });
    const seen = await detail();
    expect(seen.trades?.map(({ id }) => id)).toEqual([sold.trade?.id, bought.trade?.id]);
    expect(seen.lots).toMatchObject([
      { quantity: 150, cost: 1500, value: 300_000, paid: 225_000 },
      { quantity: 10, cost: 900 },
    ]);
    expect(seen.lots?.[1]).not.toHaveProperty('startedWith');
    // 始まりの数は、書き換えない。足したものには、印が付く
    expect(await saved()).toMatchObject({
      lots: [{ quantity: 100, cost: 1000 }, {}],
      agent: { unchecked: expect.arrayContaining([`trade:${bought.trade?.id ?? ''}`]) as string[] },
    });
  });

  it('送り直しても、増えない。別の売買だと確かめたときだけ足す', async () => {
    const { record, saved } = await start();
    const { trade } = await record(BUY);
    for (const input of [BUY, { ...BUY, price: undefined, priceUnknown: true }]) {
      expect(await record(input)).toMatchObject({
        recorded: false,
        duplicates: [{ id: trade?.id }],
      });
    }
    expect((await saved()).trades).toHaveLength(1);
    expect(await record({ ...BUY, notDuplicateOf: [trade?.id] })).toMatchObject({ recorded: true });
    // 数か値段か持ち分が違えば、別のもの
    expect(await record({ ...BUY, quantity: 1 })).toMatchObject({ recorded: true });
    expect(await record({ ...BUY, price: 2001 })).toMatchObject({ recorded: true });
    expect(await record({ ...BUY, holder: 'みお' })).toMatchObject({ recorded: true });
    // 値段のない記録に、値段の分かる同じものが来た
    await record({ ...BUY, quantity: 3, price: undefined, priceUnknown: true });
    expect(await record({ ...BUY, quantity: 3 })).toMatchObject({
      ...{ recorded: false, message: expect.stringContaining('price を入れて') as string },
    });
  });

  it('日付を省いた呼び出しが、日付が変わってから送り直されても、増えない', async () => {
    const { server, record } = await start();
    server.time = Date.UTC(2026, 11, 26, 14, 59);
    await record({ ...BUY, on: undefined });
    server.time += 5 * 60_000;
    expect(await record({ ...BUY, on: undefined })).toMatchObject({ recorded: false });
  });

  it('足すとすぐに合計へまとめられた古いものも、送り直しで増えない', async () => {
    const trades = Array.from({ length: 60 }, (_, index) => ({
      ...{ id: String(1000 + index).padStart(12, '0'), lotId: LOT, kind: 'buy' },
      ...{ on: '2026-11-01', quantity: 1, price: 1000 },
    }));
    const { record, saved, detail } = await start({ ...STOCK, trades });
    const old = { ...BUY, on: '2026-01-05', quantity: 7 };
    expect(await record(old)).toMatchObject({ recorded: true, lot: { quantity: 167 } });
    expect(await saved()).toMatchObject({ tradeSums: [{ count: 1 }] });
    expect(await record(old)).toMatchObject({ recorded: false, duplicates: [{ quantity: 7 }] });
    const seen = await detail();
    expect(seen.trades).toHaveLength(20);
    expect(seen).toMatchObject({ foldedTrades: [{ lotId: LOT, kind: 'buy', count: 1 }] });
  });

  it('持ち分が 1 つに決まらなければ、書かずに、いまある持ち分を返す', async () => {
    const { record, saved } = await start();
    const anyone = { ...BUY, holder: undefined };
    const both = [{ id: LOT }, { id: OTHER }];
    expect(await record(anyone)).toMatchObject({ recorded: false, lots: both });
    expect(await record({ ...anyone, holder: 'そら' })).toMatchObject({
      recorded: false,
      lots: both,
    });
    expect(await record({ ...anyone, wrapper: 'nisa-growth' })).toMatchObject({ lots: both });
    expect((await saved()).trades).toBeUndefined();
    expect(await record({ ...anyone, lotId: OTHER })).toMatchObject({
      ...{ recorded: true, trade: { lotId: OTHER } },
    });
    expect(await record({ ...anyone, wrapper: 'specific' })).toMatchObject({
      trade: { lotId: LOT },
    });
  });

  it('名前でも指せる。決まらなければ候補を返し、ほかの種類には入れられない', async () => {
    const { agent, library, account } = await start();
    const car = await addProduct(library, account, { kind: 'car', name: 'ほしぞら自動車' });
    const named = (name: string) => agent.read<Recorded>('record_trade', { ...BUY, name });
    expect(await named('ほしぞら自動車')).toMatchObject({ recorded: true });
    expect(await named('ほしぞら自動')).toMatchObject({ recorded: false, candidates: [{}] });
    expect((await named('みどり食品')).message).toContain('add_product');
    expect((await agent.result('record_trade', { ...BUY, id: car })).text).toContain('資産');
  });

  it('多すぎる売り・始まりより前・先の日付は、書かずに断る', async () => {
    const { refusal, saved, record } = await start();
    expect(await refusal({ ...BUY, kind: 'sell', quantity: 101 })).toContain('多く売る');
    expect(await refusal({ ...BUY, on: '2024-02-02' })).toContain('boughtOn');
    expect(await refusal({ ...BUY, on: '2026-12-27' })).toContain('先の日付');
    expect(await refusal({ ...BUY, weight: 100 })).toContain('組み合わせ');
    expect((await saved()).trades).toBeUndefined();
    // 後の日に買った分は、前の日には売れない
    await record(BUY);
    expect(await refusal({ ...BUY, kind: 'sell', on: '2026-11-30', quantity: 101 })).toContain(
      '多く売る',
    );
  });

  it('金には重さが要り、違う重さは足せない。精錬分割したものには買い足せない', async () => {
    const bar = { id: LOT, quantity: 2, weight: 1000, cost: 10_000 };
    const split = { on: '2024-09-03', weight: 1000, quantity: 1 };
    const { record, refusal } = await start({
      ...{ kind: 'asset', name: '金のバー', asset: { type: 'gold' } },
      lots: [bar, { ...bar, id: OTHER, quantity: 10, weight: 100, split }],
    });
    const buy = { kind: 'buy', quantity: 1, price: 20_000 };
    expect(await refusal(buy)).toContain('weight');
    expect(await refusal({ ...buy, weight: 500, lotId: LOT })).toContain('重さ');
    expect(await refusal({ ...buy, weight: 100 })).toContain('別の持ち分');
    expect(await refusal({ ...buy, weight: 1000, quantity: 1.5 })).toContain('整数');
    expect(await record({ ...buy, weight: 1000 })).toMatchObject({
      lot: { quantity: 3, cost: 13_333.3333 },
    });
    expect(await record({ ...buy, kind: 'sell', weight: 100, quantity: 4 })).toMatchObject({
      ...{ trade: { gain: 4_000_000 }, lot: { quantity: 6 } },
    });
  });

  it('手放したものには足さない。引数の間違いは、渡された値を入れずに断り、回数に数えない', async () => {
    const { refusal } = await start({ ...STOCK, disposedOn: '2026-12-01' });
    expect(await refusal(BUY)).toContain('手放した');
    const calls = async () =>
      (await env.DB.prepare('SELECT sum(calls) AS n FROM agent_tokens').first<{ n: number }>())?.n;
    const before = await calls();
    expect(before).toBeGreaterThan(0);
    for (const [input, message] of [
      [{ ...BUY, price: undefined }, 'priceUnknown'],
      [{ ...BUY, priceUnknown: true }, 'どちらか片方'],
      [{ ...BUY, quantity: 0 }, 'quantity'],
      [{ ...BUY, quantity: 0.000000001 }, 'quantity'],
      [{ ...BUY, kind: 'adjust' }, 'kind'],
      [{ ...BUY, lotId: LOT }, 'lotId'],
      [{ ...BUY, holder: undefined, lotId: '<img>' }, 'lotId'],
      [{ ...BUY, account: '1234-5678' }, '口座番号'],
      [{ ...BUY, name: 'ほしぞら' }, 'id か name'],
      [{ ...BUY, cursor: 'x' }, 'cursor'],
      [{ ...BUY, gain: 1 }, '使える引数'],
    ] as const) {
      const text = await refusal(input);
      expect(text).toContain(message);
      expect(text).not.toMatch(/<img>|1234/);
    }
    expect(await calls()).toBe(before);
  });

  it('読んでから書くまでに人が買い増していても、どちらも残る', async () => {
    const { server, library, account, id, record, saved } = await start();
    const theirs = {
      ...newProduct(STOCK),
      trades: [{ id: '0000000000aa', lotId: LOT, on: '2026-12-02', kind: 'buy', quantity: 5 }],
    };
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      await library.write(id, 1, { record: await sealProduct(account, id, theirs, 2) });
    });
    expect(await record(BUY)).toMatchObject({ recorded: true, lot: { quantity: 205 } });
    expect((await saved()).trades).toHaveLength(2);
  });

  it('同じものを同時に何度送っても、1 つだけ残る', async () => {
    const { agent, id, saved } = await start();
    await Promise.all([1, 2, 3, 4].map(() => agent.call('record_trade', { id, ...BUY })));
    expect((await saved()).trades).toHaveLength(1);
  });
});

describe('売買を直す・消す', () => {
  it('直すのは「追加」でできる。空にすることと消すことには「削除」が要る', async () => {
    const { agent, record, edit, detail } = await start();
    const { trade } = await record(BUY);
    const id = trade?.id;
    expect((await edit({ trades: [{ id, quantity: 300, price: 1400 }] }, agent)).isError).toBe(
      false,
    );
    expect(await detail()).toMatchObject({ lots: [{ quantity: 400, cost: 1300 }, {}] });
    for (const input of [{ trades: [{ id, price: null }] }, { removeTradeIds: [id] }]) {
      expect((await edit(input, agent)).text).toContain('「削除」');
      expect((await edit(input)).isError).toBe(false);
    }
    const left = await detail();
    expect(left.trades).toBeUndefined();
    expect(left.lots).toMatchObject([{ quantity: 100, cost: 1000 }, {}]);
    // 送り直しでは、断らない
    expect((await edit({ removeTradeIds: [id] })).text).toContain('変わりなし');
  });

  it('合わない直しは断り、何も変えない', async () => {
    const { record, edit, saved } = await start();
    const { trade } = await record({ ...BUY, kind: 'sell' });
    const before = await saved();
    const id = trade?.id;
    for (const [input, message] of [
      [{ trades: [{ id, quantity: 101 }] }, '多く売る'],
      [{ trades: [{ id, on: '2026-12-27' }] }, '先の日付'],
      [{ trades: [{ id, cost: 5 }] }, '組み合わせ'],
      [{ trades: [{ id: 'ffffffffffff', quantity: 1 }] }, 'record_trade'],
      [{ trades: [{ id, kind: 'buy' }] }, 'trades の 1 つずつは'],
      [{ trades: [{ id, quantity: 1 }], removeTradeIds: [id] }, 'id'],
      [{ trades: [{ id, quantity: 1 }], removeLotIds: [LOT] }, '分けて'],
      [{ lots: [{ id: LOT, boughtOn: '2026-12-02' }] }, 'boughtOn'],
    ] as const) {
      const result = await edit(input);
      expect([result.isError, result.text]).toEqual([true, expect.stringContaining(message)]);
    }
    expect(await saved()).toEqual(before);
  });

  it('売買のある持ち分の、いまの数と買値は直せない。見せた値をそのまま返されたら、ほかの項目だけを直す', async () => {
    const { record, edit, saved } = await start();
    await record(BUY);
    for (const lot of [{ quantity: 150 }, { cost: 1000 }, { cost: null }, { quantity: 100 }]) {
      expect((await edit({ lots: [{ id: LOT, ...lot }] })).text).toContain('record_trade');
    }
    const same = { id: LOT, quantity: 200, cost: 1500, account: 'あおば証券' };
    expect((await edit({ lots: [same] })).isError).toBe(false);
    expect(await saved()).toMatchObject({
      lots: [{ quantity: 100, cost: 1000, account: 'あおば証券' }, {}],
    });
    // いまの数で、もう 1 つ足そうとした
    expect((await edit({ lots: [{ ...same, id: undefined, holder: 'はると' }] })).text).toContain(
      '同じ持ち分',
    );
  });

  it('売買のあるバーも、精錬分割できる。買った額は変わらない', async () => {
    const { record, edit, detail } = await start({
      ...{ kind: 'asset', name: '金のバー', asset: { type: 'gold' } },
      lots: [{ id: LOT, quantity: 1, weight: 1000, cost: 10_000 }],
    });
    await record({ kind: 'buy', quantity: 2, price: 13_000, weight: 1000 });
    const split = { on: TODAY, weight: 1000, quantity: 3 };
    const done = await edit({ lots: [{ id: LOT, weight: 100, quantity: 30, split }] });
    expect(done.isError, done.text).toBe(false);
    expect(await detail()).toMatchObject({
      lots: [
        { id: LOT, quantity: 0 },
        { quantity: 30, weight: 100, paid: 36_000_000 },
      ],
      total: { cost: 36_000_000 },
      trades: [{ kind: 'sell', from: 'split', quantity: 3 }, { kind: 'buy' }],
    });
  });

  it('数が合わなくなった持ち分は、合計に入れず、そのことを返す', async () => {
    const trades = [
      { id: '0000000000aa', lotId: LOT, on: '2026-12-01', kind: 'sell', quantity: 101 },
    ];
    const { detail } = await start({ ...STOCK, trades });
    const seen = await detail();
    expect(seen).toMatchObject({ lots: [{ mismatched: true }, {}], total: { unvalued: 1 } });
    expect(seen.lots?.[0]).not.toHaveProperty('quantity');
  });
});

describe('許可と費用', () => {
  it('「見るだけ」の人は足せない。共有の保管庫に書くと知らせる', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    const id = await addShared(owner, STOCK);
    const input = { vault, id, ...BUY };
    expect(await agent.read('record_trade', input)).toMatchObject({ recorded: true });
    expect(await noticesOf(owner, 'agent-edited')).toHaveLength(1);
    expect(await openShared(owner, id)).toMatchObject({ agent: { by: guest.id } });
    // 指定しなければ、自分だけの保管庫を見る
    expect((await agent.result('record_trade', { id, ...BUY })).isError).toBe(true);
    await owner.setRole(guest, 'view');
    expect((await agent.result('record_trade', input)).text).toContain('view_only');
    expect((await openShared(owner, id)).trades).toHaveLength(1);
  });

  it('1 件 7 行と、呼んだ 2 行。書かずに返せば、呼んだ 2 行だけ', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { record } = await start(STOCK, { DB });
    const measure = async (work: () => Promise<unknown>) => {
      const before = written();
      await work();
      return written() - before;
    };
    // はじめの 1 回で、日ごとの行を作っておく
    await record(BUY);
    expect(await measure(() => record({ ...BUY, on: '2026-12-02' }))).toBe(2 + 7);
    expect(await measure(() => record(BUY))).toBe(2);
  });

  it('1 日に書ける回数は、ほかの道具と合わせて数える', async () => {
    const { record, refusal } = await start(STOCK, { AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1' });
    expect(await record(BUY)).toMatchObject({ recorded: true });
    expect(await refusal({ ...BUY, quantity: 1 })).toContain('回数に達しました');
  });
});

it('失敗の記録に、値を残さない', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { refusal } = await start();
  await refusal({ ...BUY, kind: 'sell', quantity: 101 });
  expect(JSON.stringify(logged.mock.calls)).not.toMatch(/ほしぞら|101/);
});
