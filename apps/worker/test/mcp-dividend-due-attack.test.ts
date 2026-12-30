// 入った配当の記録と、配当を頼む条件を、壊しにいく。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const NOW = Date.UTC(2026, 11, 26, 3);
const RECENT = NOW - 2 * 60 * 60_000;
const DIVIDENDS = [
  { id: '000000000003', month: 6, amount: 40, holdUntil: '03-29', checkedAt: RECENT },
  { id: '000000000004', month: 12, amount: 45, holdUntil: '09-28', checkedAt: RECENT },
];
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車' },
  asset: {
    ...{ type: 'stock-jp', benefitsCheckedAt: Date.UTC(2026, 11, 20) },
    profile: { text: '車を作る。', on: '2026-12-20' },
  },
  lots: [{ id: '000000000001', quantity: 7139, cost: 2003, boughtOn: '2024-02-03' }],
  quotes: [
    { on: '2026-08-31', price: 2600, checkedAt: Date.UTC(2026, 7, 31, 9) },
    { on: '2026-12-25', price: 2650, checkedAt: RECENT },
  ],
  dividends: DIVIDENDS,
};
/** 40 件。どれも 2023〜2026 年のはじめで、頼んでいる月には当たらない */
const FULL_LOG = Array.from({ length: 40 }, (_, index) => ({
  id: String(index + 100).padStart(12, '0'),
  on: `${String(2023 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}-01`,
  amount: 1,
}));

interface Listed {
  readonly assets: { readonly stale: string[]; readonly [key: string]: unknown }[];
}
async function start(fields: object = STOCK) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const priced = new Agent(
    server,
    (await connect(browser, account, { assetScope: 'prices' })).text,
  );
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (more: object) => addProduct(library, account, more);
  const list = (by = agent) => by.read<Listed>('list_stale_assets');
  const update = async (input: object, by = agent, target = id) =>
    (await by.result('update_assets', { updates: [{ id: target, ...input }] })).text;
  return { ...made, id, add, priced, deleter, list, update, saved: () => openRecord(account, id) };
}
const paid = (on = '2026-12-05', amount = 46) => ({ paidDividends: [{ on, amount }] });

describe('同時に送る', () => {
  it('同じ paidDividends を同時に送っても、記録は 1 件', async () => {
    const { update, saved } = await start();
    const answers = await Promise.all([update(paid()), update(paid()), update(paid())]);
    expect(answers.filter((text) => text.includes('"updated":true'))).toHaveLength(1);
    expect((await saved()).dividendLog).toHaveLength(1);
  });

  it('同じ月の違う日を同時に送っても、1 件だけが入る', async () => {
    const { update, saved } = await start();
    const answers = await Promise.all([update(paid('2026-12-05')), update(paid('2026-12-07'))]);
    expect(answers.filter((text) => text.includes('"updated":true'))).toHaveLength(1);
    expect((await saved()).dividendLog).toHaveLength(1);
  });
});

describe('記録が 40 件でいっぱい', () => {
  it('人の記録は、「削除」の許可がなければ押し出さない。許可があれば、いちばん古いものが外れる', async () => {
    const { update, deleter, saved } = await start({ ...STOCK, dividendLog: FULL_LOG });
    expect(await update({ ...paid(), profile: '別の文。' })).toContain('「削除」の許可がない');
    expect(await saved()).toMatchObject({ dividendLog: FULL_LOG, asset: STOCK.asset });
    expect(await update(paid(), deleter)).toContain('"updated":true');
    const { dividendLog = [] } = await saved();
    expect(dividendLog).toHaveLength(40);
    expect(dividendLog.map(({ on }) => on)).not.toContain('2023-01-01');
    expect(dividendLog.map(({ on }) => on)).toContain('2026-12-05');
  });

  it('どれより古い日は、入ったことにせずに断る', async () => {
    const { update, deleter, saved } = await start({ ...STOCK, dividendLog: FULL_LOG });
    expect(await update(paid('2022-12-01'), deleter)).toContain('古い日のものは足せません');
    expect((await saved()).dividendLog).toEqual(FULL_LOG);
  });
});

describe('「値段の更新だけ」のトークンの、答えの差', () => {
  const record = { id: '000000000008', on: '2026-12-05', amount: 46 };
  const variants = [
    STOCK,
    { ...STOCK, dividendLog: [record] },
    { ...STOCK, dividendLog: FULL_LOG },
    { ...STOCK, lots: [{ ...STOCK.lots[0], boughtOn: '2026-12-01' }] },
    { ...STOCK, lots: [{ id: '000000000001', quantity: 1, cost: 1 }] },
  ];
  const dividends = DIVIDENDS.map(({ month, amount }) => ({ month, amount }));

  it('値段と予定の更新は、どれも同じ答え。一覧も同じ', async () => {
    const old = (fields: object) => ({ ...fields, asset: { type: 'stock-jp' } });
    const { add, priced, list, update } = await start(old(STOCK));
    const ids: string[] = [];
    for (const each of variants.slice(1)) ids.push(await add(old(each)));
    const listed = (await list(priced)).assets.map((asset) => ({ ...asset, id: '' }));
    expect(listed).toHaveLength(variants.length);
    expect(listed).toEqual(listed.map(() => listed[0]));
    for (const input of [{ price: 2710, priceOn: '2026-12-26' }, { dividends }, { dividends }]) {
      const texts: string[] = [];
      for (const target of ids) {
        texts.push((await update(input, priced, target)).replaceAll(target, ''));
      }
      expect(texts).toEqual(texts.map(() => texts[0]));
    }
  });
});

describe('入った配当を、繰り返し送る・範囲の外から送る', () => {
  const record = { id: '000000000008', on: '2026-12-05', amount: 46, received: 261_679 };

  it('人が手取りを足した記録と同じ日と額は、何度送っても書かない', async () => {
    const { update, saved } = await start({ ...STOCK, dividendLog: [record] });
    for (let times = 0; times < 2; times += 1) {
      expect(await update(paid())).toContain('"unchanged":true');
    }
    expect((await saved()).dividendLog).toEqual([record]);
  });

  it('「値段の更新だけ」は、同じ記録があってもなくても、同じ断り方', async () => {
    const { add, priced, update, id } = await start();
    const recorded = await add({ ...STOCK, dividendLog: [record] });
    const texts: string[] = [];
    for (const target of [id, recorded]) {
      texts.push(await update(paid(), priced, target));
    }
    expect(texts[0]).toContain('何も書いていません');
    expect(texts[1]).toBe(texts[0]);
  });
});

describe('日本の日付の境目', () => {
  const monthly = [{ id: '000000000003', month: 10, amount: 40, checkedAt: Date.UTC(2026, 11, 1) }];

  it('次の次の月の終わりの 0 時 (日本) で、頼まなくなる', async () => {
    const { server, list } = await start({ ...STOCK, dividends: monthly });
    server.time = Date.UTC(2026, 11, 31, 14, 59);
    expect((await list()).assets[0]?.stale).toContain('dividendPaid');
    server.time = Date.UTC(2026, 11, 31, 15, 0);
    expect((await list()).assets[0]?.stale ?? []).not.toContain('dividendPaid');
  });
});
