// 「確かめてもらうもの」を、道具から壊しにいく (docs/assets.md)。値は架空のもの
import { type CalendarDate, itemsToCheck, paidDividendId } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { addProduct, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const BOUGHT = { id: '000000000001', quantity: 100, cost: 10, boughtOn: '2024-02-03' };
const quote = (price: number, on = '2026-12-24') => ({ on, price, checkedAt: NOW - 2 * DAY });
const made = (asset: object, price: number, more: object = {}) => ({
  ...{ kind: 'asset', name: '架空の銘柄', asset, lots: [BOUGHT], quotes: [quote(price)] },
  ...more,
});
const STOCK = made({ type: 'stock-jp', code: '0000' }, 2650);
const DOLLAR = {
  ...made({ type: 'stock-foreign', typeChosen: true, currency: 'usd' }, 18.5),
  format: 2,
};
const FUND = made({ type: 'fund', per: 10_000 }, 25_000);
const COIN = made({ type: 'crypto', per: 10_000, code: 'KKK' }, 300);

async function start() {
  const all = await setUp();
  const { account, library, agent, server } = all;
  const add = (fields: object) => addProduct(library, account, fields);
  const prices = (id: string, price: number, more: object = {}) =>
    agent.result('update_prices', {
      prices: [{ id, price, priceOn: '2026-12-25', ...more }],
    });
  const update = (id: string, input: object) =>
    agent.result('update_assets', { updates: [{ id, ...input }] });
  const detail = async (id: string) => JSON.stringify(await agent.read('get_product', { id }));
  const saved = (id: string) => openRecord(account, id);
  return { ...all, add, prices, update, detail, saved, server };
}

describe.each([
  ['ドル建て', DOLLAR, 19.25, 45, { currency: 'usd' }],
  ['投資信託', FUND, 26_000, 60_000, {}],
  ['暗号資産', COIN, 320, 700, {}],
])('%s の値段の単位', (_label, fields, usual, far, currency) => {
  const ON = '2026-12-25';

  it.each([
    ['update_assets', 'usual', usual, []],
    ['update_assets', 'far', far, [`ask:quote:${ON}`]],
  ])('%s: %s は、2 倍を超えたときだけ頼む', async (_tool, _name, price, expected) => {
    const { add, update, saved } = await start();
    const id = await add(fields);
    await update(id, { price, priceOn: ON, priceChecked: true, ...currency });
    expect(itemsToCheck(await saved(id))).toEqual(expected);
  });

  it('update_prices でも、ふつうの値段は頼まず、値段の記録にも印がない', async () => {
    const { add, prices, update, saved } = await start();
    const id = await add(fields);
    expect((await prices(id, usual, currency)).text).toContain('"written":1');
    // 値段の記録の値段を、同じ値で銘柄の記録に入れても、頼まない
    await update(id, { price: usual, priceOn: ON, ...currency });
    expect(itemsToCheck(await saved(id))).toEqual([]);
  });

  it('update_prices の 2 倍を超える値段は、頼んだまま残る', async () => {
    const { add, prices, update, saved, server } = await start();
    const id = await add(fields);
    await prices(id, far, { ...currency, priceChecked: true });
    server.time += 2 * HOUR;
    await update(id, { price: far, priceOn: ON, ...currency });
    expect((await saved(id)).agent?.unchecked).toContain(`ask:quote:${ON}`);
  });
});

describe('株式分割の後の値段', () => {
  // 東京の銘柄は、効力の出る日の 2 営業日前 (12-25) から、分割の後の値段
  const SPLIT = {
    stockSplits: [{ id: '000000000009', on: '2026-12-29', from: 1, to: 5, done: true }],
  };

  it('比率どおりの値段は、頼まない', async () => {
    const { add, update, saved } = await start();
    const id = await add({ ...STOCK, ...SPLIT });
    const answer = await update(id, { price: 540, priceOn: '2026-12-25' });
    expect(answer.text).toContain('"updated":true');
    expect(itemsToCheck(await saved(id))).toEqual([]);
  });

  it('分割の前の値段のまま (5 倍) を通すと、頼む', async () => {
    const { add, update, saved } = await start();
    const id = await add({ ...STOCK, ...SPLIT });
    await update(id, { price: 2700, priceOn: '2026-12-25', priceChecked: true });
    expect(itemsToCheck(await saved(id))).toEqual(['ask:quote:2026-12-25']);
  });
});

describe('会社のことと一緒に変わるもの', () => {
  const BOND = {
    ...{ kind: 'asset', name: '架空の変動国債', lots: [BOUGHT] },
    asset: {
      ...{ type: 'bond', per: 100 },
      bond: { rate: 1250, months: [5, 11], maturesOn: '2036-05-15', retail: true, floating: true },
    },
  };

  it('利率が変われば、銘柄のことの印が付く。後のいつもの更新でも外れない', async () => {
    const { add, update, saved, server } = await start();
    const id = await add(BOND);
    const answer = await update(id, { ratePercent: 1.4 });
    expect(answer.text).toContain('"updated":true');
    expect(itemsToCheck(await saved(id))).toEqual(['asset']);
    server.time += 2 * HOUR;
    await update(id, { ratePercent: 1.4 });
    expect((await saved(id)).agent?.unchecked).toEqual(['asset']);
  });

  it('会社のことと配当性向だけなら付けず、前からある印は残す', async () => {
    const { add, update, saved } = await start();
    const plain = await add(STOCK);
    const marked = await add({
      ...STOCK,
      agent: { name: '架空のお手伝いさん', at: NOW - DAY, action: 'edited', unchecked: ['asset'] },
    });
    for (const id of [plain, marked]) {
      await update(id, { profile: '別の文。', payoutRatio: 30 });
    }
    expect((await saved(plain)).agent?.unchecked).toEqual([]);
    expect((await saved(marked)).agent?.unchecked).toEqual(['asset']);
  });
});

describe('「追加」だけのトークンと、いっぱいの配当の記録', () => {
  const log = (last: object = {}) =>
    Array.from({ length: 40 }, (_, index) => {
      const facts = { on: `${String(1980 + index)}-06-05` as CalendarDate, amount: 1 };
      return { id: paidDividendId(facts), ...facts, ...(index === 0 && last) };
    });
  const paid = { paidDividends: [{ on: '2026-12-05', amount: 46 }] };

  it.each([
    ['手取りを足した', { received: 1 }],
    ['額を直した', { amount: 2 }],
    ['日付を直した', { on: '1980-06-04' }],
    ['画面で入れた', { id: '000000000099' }],
  ])('いちばん古いものが、人の%sものなら、押し出さない', async (_name, change) => {
    const { add, update, saved } = await start();
    const dividendLog = log(change);
    const id = await add({ ...STOCK, dividendLog });
    const answer = await update(id, paid);
    expect(answer.text).not.toContain('"updated":true');
    expect((await saved(id)).dividendLog).toEqual(dividendLog);
  });

  it('人が日付を直した後に、同じ日と額が来たら、乱数の ID で入れて、確かめてもらう', async () => {
    const { add, update, saved } = await start();
    const original = { on: '2026-12-05' as CalendarDate, amount: 46 };
    const moved = { id: paidDividendId(original), on: '2026-11-05', amount: 46 };
    const id = await add({ ...STOCK, dividendLog: [moved] });
    await update(id, paid);
    const { dividendLog = [], agent } = await saved(id);
    expect(dividendLog).toHaveLength(2);
    expect(new Set(dividendLog.map((record) => record.id)).size).toBe(2);
    const added = dividendLog.find((record) => record.on === original.on);
    expect(agent?.unchecked).toEqual([`dividendLog:${added?.id ?? ''}`]);
  });
});

describe('人が確かめた後の、同じ日の更新', () => {
  it('人の値段になったものを書き換えたら、また頼む', async () => {
    const { add, update, saved, server } = await start();
    const id = await add({
      ...STOCK,
      quotes: [quote(2650), quote(2700, '2026-12-25')],
      // 画面で保存か「合っています」をして、印がなくなった
      agent: { name: '架空のお手伝いさん', at: NOW - DAY, action: 'edited', unchecked: [] },
    });
    server.time += 2 * HOUR;
    await update(id, { price: 2710, priceOn: '2026-12-25' });
    expect(itemsToCheck(await saved(id))).toEqual(['ask:quote:2026-12-25']);
  });
});

describe('人の値段が 1 つだけのとき、それを書き換えてから次の日付に書く', () => {
  const FIRST = 'ask:quote:2026-12-24';
  const NEXT = 'ask:quote:2026-12-25';

  it.each([
    ['書き換えた値段に近い', 15, [FIRST, NEXT]],
    ['人の値段に近い', 2700, [FIRST]],
  ])('%s値段は、人の値段と比べて決める', async (_label, price, expected) => {
    const { add, update, saved } = await start();
    const id = await add(STOCK);
    await update(id, { price: 10, priceOn: '2026-12-24', priceChecked: true });
    await update(id, { price, priceOn: '2026-12-25', priceChecked: true });
    expect(itemsToCheck(await saved(id)).toSorted()).toEqual(expected);
  });

  it('値段の記録に書いても、頼む', async () => {
    const { add, update, prices, saved, server } = await start();
    const id = await add(STOCK);
    await update(id, { price: 10, priceOn: '2026-12-24', priceChecked: true });
    expect((await prices(id, 15, { priceChecked: true })).text).toContain('"written":1');
    // 値段の記録の印を、同じ値で銘柄の記録に写す
    server.time += 2 * HOUR;
    await update(id, { price: 15, priceOn: '2026-12-25', priceChecked: true });
    expect(itemsToCheck(await saved(id))).toContain(NEXT);
  });

  it('前の内容が残っていなければ、頼む', async () => {
    const { add, update, saved } = await start();
    const unchecked = ['quote:2026-12-24', FIRST];
    const agent = { name: '架空のお手伝いさん', at: NOW - DAY, action: 'edited', unchecked };
    const id = await add({ ...STOCK, quotes: [quote(10)], agent });
    await update(id, { price: 15, priceOn: '2026-12-25' });
    expect(itemsToCheck(await saved(id))).toContain(NEXT);
  });
});
