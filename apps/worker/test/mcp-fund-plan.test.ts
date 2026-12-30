// 積立と再投資の設定を決める道具 (docs/assets.md の「積立と再投資」)。値は架空のもの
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
const [HARUTO, MIO] = ['000000000001', '000000000002'];
const NOW = Date.UTC(2026, 11, 26, 3);
const FUND = {
  ...{ kind: 'asset', name: 'ほしぞら全世界株式' },
  asset: { type: 'fund', per: 10_000 },
  lots: [
    { id: HARUTO, holder: 'はると', account: 'ひかり証券', quantity: 100_000, cost: 20_000 },
    { id: MIO, holder: 'みお', account: 'みどり証券', quantity: 200_000, cost: 20_000 },
  ],
  quotes: [{ on: '2026-12-25', price: 25_000, checkedAt: NOW }],
};
const [first, second] = FUND.lots;
/** はるとの持ち分を直した FUND */
const withLot = (lot: object, others: object = {}) => ({
  ...FUND,
  ...others,
  lots: [{ ...first, ...lot }, second],
});
const SAVING = { plans: [{ amount: 30_000, day: 10, from: '2027-01' }] };
const MONTHLY = { amount: 30_000, day: 1 };

interface Answer {
  readonly set: boolean;
  readonly unchanged?: true;
  readonly monthly?: object | null;
  readonly nextPurchase?: object;
  readonly reinvest?: object | null;
  readonly pastRounds?: object[];
  readonly months?: { readonly month: string }[];
  readonly lots?: { readonly id: string }[];
  readonly pastDates?: object[];
  readonly message: string;
}

async function start(fields: object = FUND, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const set = (input: object, by = agent) =>
    by.read<Answer>('set_fund_plan', { id, lotId: HARUTO, ...input });
  const refusal = async (input: object, by = agent) => {
    const { isError, text } = await by.result('set_fund_plan', { id, lotId: HARUTO, ...input });
    expect(isError).toBe(true);
    return text;
  };
  const saved = () => openRecord(account, id);
  const lot = async () => (await saved()).lots?.find((each) => each.id === HARUTO);
  return { ...made, deleter, id, set, refusal, saved, lot };
}

describe('set_fund_plan', () => {
  it('積立を、次に来る月から足し、金額と、計算した次の約定日を返す', async () => {
    const { set, saved, id, agent } = await start();
    const result = await set({ monthly: { ...MONTHLY, settlesNextDay: true } });
    expect(result).toMatchObject({
      set: true,
      monthly: { amount: 30_000, day: 1, from: '2027-01', settlesNextDay: true },
      // 元日と三が日の後の、次の営業日
      nextPurchase: { on: '2027-01-05', amount: 30_000 },
      reinvest: null,
      message: expect.stringContaining('人に伝えて') as string,
    });
    expect(result).not.toHaveProperty('pastDates');
    const { lots, asset, trades, agent: mark } = await saved();
    expect(lots?.map(({ plans }) => plans)).toEqual([
      [{ amount: 30_000, day: 1, from: '2027-01' }],
      undefined,
    ]);
    expect(asset).toMatchObject({ settlesNextDay: true });
    expect(trades).toBeUndefined();
    expect(mark?.unchecked).toEqual(
      expect.arrayContaining(['asset', `lot:${HARUTO}`, `plan:${HARUTO}`]),
    );
    expect(await agent.read('get_product', { id })).toMatchObject({
      asset: { settlesNextDay: true },
      lots: [{ monthlyPlan: { amount: 30_000, day: 1, from: '2027-01' } }, {}],
    });
  });

  it('送り直しても、日付が変わっても、設定が増えず、書かない', async () => {
    const { server, set, saved } = await start();
    const input = { monthly: MONTHLY, reinvest: { day: 20, months: [6, 12] } };
    expect(await set(input)).toMatchObject({ set: true, nextDistributionOn: '2027-06-21' });
    const before = await saved();
    server.time += 40 * 24 * 60 * 60_000;
    for (const again of [input, { ...input, monthly: { ...MONTHLY, from: '2027-01' } }]) {
      expect(await set(again)).toMatchObject({ set: false, unchanged: true });
    }
    expect(await saved()).toEqual(before);
  });

  it('額を変えると、待っている月は、前の額のまま残る', async () => {
    const plans = [{ amount: 10_000, day: 10, from: '2026-12' }];
    const { set, lot } = await start(withLot({ plans }));
    // 12 月 10 日の分は待っている。日を月末に替えても、12 月の分は置き換えない
    expect(await set({ monthly: { amount: 20_000, day: 31 } })).toMatchObject({
      ...{ set: true, monthly: { amount: 20_000, from: '2027-01' } },
      pastDates: [{ on: '2026-12-10' }],
    });
    expect((await lot())?.plans).toEqual([
      { amount: 10_000, day: 10, from: '2026-12', until: '2026-12' },
      { amount: 20_000, day: 31, from: '2027-01' },
    ]);
  });

  it('過ぎた月からは、いまの口数に入っていないと確かめるまで、書かない', async () => {
    const { agent, id, set, saved } = await start();
    const before = await saved();
    const input = { monthly: { amount: 30_000, day: 10, from: '2026-11' } };
    for (const pastChecked of [undefined, false]) {
      expect(await set({ ...input, pastChecked })).toMatchObject({
        set: false,
        pastRounds: [
          { kind: 'monthly', lotId: HARUTO, month: '2026-11', on: '2026-11-10', amount: 30_000 },
          { kind: 'monthly', month: '2026-12', on: '2026-12-10' },
        ],
      });
    }
    expect(await saved()).toEqual(before);
    expect(await set({ ...input, pastChecked: true })).toMatchObject({
      set: true,
      nextPurchase: { on: '2027-01-12' },
      pastDates: [{ on: '2026-11-10' }, { on: '2026-12-10' }],
      message: expect.stringContaining('update_assets') as string,
    });
    // 値段を入れると、買い増しになる
    const dates = ['2026-11-10', '2026-12-10'].map((on) => ({ on, price: 25_000 }));
    await agent.read('update_assets', { updates: [{ id, dates }] });
    expect((await saved()).trades).toMatchObject([
      { lotId: HARUTO, on: '2026-11-10', quantity: 12_000, from: 'plan' },
      { on: '2026-12-10' },
    ]);
    // 入れた後の送り直しでも、済んだ月を頼み直さない
    expect(await set({ ...input, pastChecked: true })).toMatchObject({ unchanged: true });
  });

  it('待っている月の額を変えるか、日を替えて過ぎた回をなくすときも、確かめる', async () => {
    const plans = [{ amount: 10_000, day: 10, from: '2026-12' }];
    const { set } = await start(withLot({ plans }));
    for (const day of [10, 31]) {
      expect(await set({ monthly: { amount: 20_000, day, from: '2026-12' } })).toMatchObject({
        ...{ set: false, pastRounds: [{ month: '2026-12', on: '2026-12-10' }] },
      });
    }
  });

  it('約定の日を先に替えて待っている月も、渡されなければ置き換えない', async () => {
    const plans = [{ amount: 10_000, day: 10, from: '2026-12' }];
    const moved = [{ month: '2026-12', on: '2026-12-28', tries: 12 }];
    const rounds = [{ id: HARUTO, plan: { moved } }];
    const { set, saved } = await start(withLot({ plans }, { rounds }));
    const change = { amount: 20_000, day: 31 };
    expect(await set({ monthly: { ...change, from: '2026-12' } })).toMatchObject({
      ...{ set: false, pastRounds: [{ month: '2026-12', on: '2026-12-28', amount: 10_000 }] },
    });
    expect(await set({ monthly: change })).toMatchObject({
      ...{ set: true, monthly: { from: '2027-01' }, nextPurchase: { on: '2026-12-28' } },
    });
    expect((await saved()).rounds).toMatchObject(rounds);
  });

  it('今日が約定の日の月も、渡されなければ置き換えない', async () => {
    const plans = [{ amount: 10_000, day: 10, from: '2026-12' }];
    const { server, set } = await start(withLot({ plans }));
    server.time = Date.UTC(2026, 11, 10, 3);
    const change = { amount: 20_000, day: 31 };
    expect(await set({ monthly: { ...change, from: '2026-12' } })).toMatchObject({ set: false });
    expect(await set({ monthly: change })).toMatchObject({ monthly: { from: '2027-01' } });
  });

  /** 1 年を超えて待っている積立 */
  const longPlans = (day: number) => ({ plans: [{ amount: 30_000, day, from: '2025-12' }] });

  it('待っている月が 12 を超えていても、渡されなければ置き換えない', async () => {
    const { set } = await start(withLot(longPlans(10)));
    expect(await set({ monthly: { amount: 30_000, day: 31 } })).toMatchObject({
      monthly: { from: '2027-01' },
    });
  });

  it.each([HARUTO, MIO])(
    '待っている月が 12 を超えていても、過ぎた回がなくなるなら確かめる (%s から)',
    async (lotId) => {
      const { set } = await start(withLot(longPlans(25)));
      // 12 月 25 日の分が、12 月 28 日に動いて、過ぎた回でなくなる
      const next = { lotId, monthly: { amount: 30_000, day: 25, settlesNextDay: true } };
      const pastRounds = expect.arrayContaining([
        expect.objectContaining({ lotId: HARUTO, month: '2026-12', on: '2026-12-25' }),
      ]) as object[];
      expect(await set(next)).toMatchObject({ set: false, pastRounds });
      expect(await set({ ...next, pastChecked: true })).toMatchObject({ set: true, pastRounds });
    },
  );

  it('決算の月だけを変えても、設定の印が付く', async () => {
    const asset = { ...FUND.asset, distribution: { day: 20, months: [6, 12] } };
    const { set, saved } = await start(withLot({ reinvests: [{ from: '2027-06' }] }, { asset }));
    await set({ reinvest: { day: 20, months: [3, 6, 9, 12] } });
    expect((await saved()).agent?.unchecked).toEqual(
      expect.arrayContaining(['asset', `plan:${HARUTO}`]),
    );
  });

  it('決めてあるやめる月を、前の月に早められる', async () => {
    const asset = { ...FUND.asset, distribution: { day: 20, months: [6, 12] } };
    const reinvests = [{ from: '2026-12', until: '2027-12' }];
    const { set, deleter, lot } = await start(withLot({ ...SAVING, reinvests }, { asset }));
    const stop = (from: string) => ({ monthly: { stop: true, from } });
    await set(stop('2027-06'), deleter);
    expect(await set(stop('2027-02'), deleter)).toMatchObject({
      ...{ set: true, monthly: { until: '2027-01' } },
    });
    for (const from of ['2027-02', '2027-08']) {
      expect(await set(stop(from), deleter)).toMatchObject({ unchanged: true });
    }
    await set({ reinvest: { stop: true, from: '2027-06' } }, deleter);
    expect((await lot())?.reinvests).toMatchObject([{ until: '2027-05' }]);
  });

  it('決算の月を足して、ほかの持ち分の過ぎた回が増えるときも、確かめる', async () => {
    const fund = {
      ...FUND,
      asset: { ...FUND.asset, distribution: { day: 20, months: [6] } },
      lots: [first, { ...second, reinvests: [{ from: '2026-07' }] }],
    };
    const { set } = await start(fund);
    expect(await set({ reinvest: { day: 20, months: [6, 9] } })).toMatchObject({
      ...{ set: false, pastRounds: [{ kind: 'reinvest', lotId: MIO, on: '2026-09-24' }] },
    });
  });

  it('済んだ月・買った日より前の月・遠すぎる月は断り、選べる月を返す', async () => {
    const rounds = [{ id: HARUTO, plan: { until: '2026-10' } }];
    const { set, saved } = await start(withLot({ boughtOn: '2026-08-15' }, { rounds }));
    const before = await saved();
    for (const from of ['2026-10', '2026-08', '2025-01', '2029-01']) {
      const answer = await set({ monthly: { ...MONTHLY, from }, pastChecked: true });
      expect(answer).toMatchObject({ set: false, kind: 'monthly' });
      expect(answer.months?.[0]?.month).toBe('2026-11');
    }
    const other = await set({ reinvest: { day: 20, months: [6], from: '2027-01' } });
    expect(other).toMatchObject({ kind: 'reinvest', months: [{ month: '2027-06' }] });
    expect(await saved()).toEqual(before);
  });

  it('持ち分が 1 つに決まらなければ、書かずに候補を返す', async () => {
    const { agent, id, saved } = await start();
    const before = await saved();
    const ask = (input: object) =>
      agent.read<Answer>('set_fund_plan', { monthly: MONTHLY, ...input });
    expect((await ask({ id })).lots?.map((each) => each.id)).toEqual([HARUTO, MIO]);
    expect((await ask({ id, holder: 'ひなた' })).lots).toHaveLength(2);
    expect((await ask({ name: 'ほしぞら' })).set).toBe(false);
    expect(await saved()).toEqual(before);
    expect(await ask({ name: FUND.name, holder: 'みお' })).toMatchObject({
      ...{ set: true, lot: { id: MIO } },
    });
  });

  it('やめるには「削除」の許可が要る。送り直しても変わらない', async () => {
    const lot = { ...SAVING, reinvests: [{ from: '2027-06' }] };
    const asset = { ...FUND.asset, distribution: { day: 20, months: [6, 12] } };
    const { set, refusal, deleter, saved, lot: held } = await start(withLot(lot, { asset }));
    const before = await saved();
    const stop = { stop: true };
    expect(await refusal({ monthly: stop })).toContain('「削除」の許可');
    expect(await refusal({ reinvest: stop })).toContain('「削除」の許可');
    // 決算の月を減らすことも
    expect(await refusal({ reinvest: { day: 20, months: [6] } })).toContain('「削除」の許可');
    expect(await saved()).toEqual(before);

    expect(await set({ monthly: { stop: true, from: '2027-03' } }, deleter)).toMatchObject({
      ...{ set: true, monthly: { until: '2027-02' }, nextPurchase: { on: '2027-01-12' } },
    });
    expect(await set({ monthly: stop, reinvest: stop }, deleter)).toMatchObject({
      ...{ set: true, reinvest: null },
    });
    expect(await set({ monthly: stop, reinvest: stop }, deleter)).toMatchObject({
      unchanged: true,
    });
    expect(await held()).not.toHaveProperty('reinvests');
  });

  it('再投資だけを始められ、決算日がなければ聞かせる', async () => {
    const { set, refusal } = await start();
    expect(await refusal({ reinvest: {} })).toContain('決算日');
    const result = await set({ reinvest: { day: 20, months: [12, 6] } });
    expect(result).toMatchObject({
      set: true,
      monthly: null,
      reinvest: { from: '2027-06', day: 20, months: [6, 12] },
      nextDistributionOn: '2027-06-21',
    });
    expect(await set({ lotId: MIO, reinvest: {} })).toMatchObject({ set: true });
  });

  it('投資信託でないもの・手放したもの・知らない形のものは断る', async () => {
    const { library, account, refusal } = await start();
    const add = (fields: object) => addProduct(library, account, fields);
    const input = { monthly: MONTHLY, lotId: undefined };
    const stock = { ...FUND, asset: { type: 'stock-jp' } };
    expect(await refusal({ ...input, id: await add(stock) })).toContain('投資信託ではない');
    expect(await refusal({ ...input, id: await add({ name: 'ケトル' }) })).toContain(
      '投資信託ではない',
    );
    const gone = { ...FUND, disposedOn: '2026-12-01' };
    expect(await refusal({ ...input, id: await add(gone), holder: 'みお' })).toContain('手放した');
    const newer = { ...FUND, format: 99 };
    expect(await refusal({ ...input, id: await add(newer) })).not.toContain('はると');
  });

  it('引数の間違いは、書かずに断る', async () => {
    const { refusal } = await start();
    for (const input of [
      {},
      { monthly: { amount: 30_000 } },
      { monthly: { ...MONTHLY, amount: 0 } },
      { monthly: { ...MONTHLY, amount: 1.5 } },
      { monthly: { ...MONTHLY, day: 32 } },
      { monthly: { ...MONTHLY, from: '2027-13' } },
      { monthly: { ...MONTHLY, stop: true } },
      { reinvest: { day: 20 } },
      { reinvest: { day: 20, months: [] } },
      { reinvest: { day: 20, months: [6, 6] } },
      { reinvest: { stop: true, day: 20, months: [6] } },
      { monthly: MONTHLY, holder: 'はると' },
      { monthly: MONTHLY, name: FUND.name },
    ]) {
      expect(await refusal(input)).toContain('引数が違います');
    }
  });

  it('書く間に人が同じ設定にしていたら、増やさない', async () => {
    const made = await start();
    const { account, library, id, set, saved } = made;
    const theirs = newProduct(withLot({ plans: [{ ...MONTHLY, from: '2027-01' }] }));
    beforeWrite(made, async () => {
      await library.write(id, 1, { record: await sealProduct(account, id, theirs, 2) });
    });
    expect(await set({ monthly: MONTHLY })).toMatchObject({ unchanged: true });
    expect((await saved()).lots?.[0]?.plans).toHaveLength(1);
  });

  it('人が付けた前の印は、残る', async () => {
    const agent = { name: '架空', at: 1, action: 'edited', unchecked: ['name', `lot:${HARUTO}`] };
    const { set, saved } = await start({ ...FUND, agent });
    await set({ monthly: MONTHLY });
    expect((await saved()).agent?.unchecked).toEqual(
      expect.arrayContaining(['name', `lot:${HARUTO}`, `plan:${HARUTO}`]),
    );
  });

  it('書く行は、update_assets と同じく 1 件 7 行と、呼ぶ 2 行', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { set } = await start(FUND, { DB });
    // はじめの 1 回で、日ごとの行を作っておく
    await set({ monthly: MONTHLY });
    const before = written();
    await set({
      monthly: { ...MONTHLY, amount: 1000 },
      reinvest: { day: 20, months: [6, 12] },
    });
    expect(written() - before).toBe(2 + 7);
  });
});
