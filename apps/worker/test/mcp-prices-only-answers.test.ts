// 「値段の更新だけ」のトークンへの答えに、だれが・どこに・いくつ・いくらで持っているかが、どの道具でも出ないこと
// (docs/stage-4.md の「資産を見せる範囲」)。道具を足すと、ここに呼び方を足すまで失敗する。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { ToolName } from '../src/contexts/agent/http/tool-table.ts';
import { addProduct, Agent, connect, rpc, setUp } from './support/mcp.ts';
import { ON } from './support/signals.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const NOW = Date.UTC(2026, 11, 26, 3);
const OLD = Date.UTC(2026, 10, 1);
const LOT = '000000000001';
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', note: 'ひみつのメモ' },
  asset: { type: 'stock-jp', code: '0000', sector: '輸送用機器' },
  lots: [
    {
      ...{ id: LOT, holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 7139, cost: 2003, boughtOn: '2024-02-03', shop: 'こもれび支店' },
    },
  ],
  trades: [
    { id: '000000000002', lotId: LOT, kind: 'buy', on: '2025-03-04', quantity: 8461, price: 1907 },
  ],
  dividendLog: [{ id: '000000000003', on: '2026-06-07', amount: 53_617, received: 42_729 }],
  benefits: [
    {
      ...{ id: '000000000004', name: '架空の食事券', kind: 'yearly', months: [3] },
      ...{ steps: [{ quantity: 100, value: 6323 }], note: 'ゆうたいのメモ' },
    },
  ],
  quotes: [{ on: '2026-12-01', price: 2650, checkedAt: OLD }],
};
/** 積立と再投資で、前の日の値段を頼まれる */
const FUND = {
  ...{ kind: 'asset', name: 'ほしぞら全世界株式' },
  asset: {
    ...{ type: 'fund', per: 10_000, dividendsCheckedAt: NOW },
    distribution: { day: 20, months: [12] },
  },
  lots: [
    {
      ...{ id: LOT, holder: 'みお', account: 'みどり証券', wrapper: 'nisa-tsumitate' },
      ...{ quantity: 103_867, cost: 20_411 },
      plans: [{ amount: 54_323, day: 10, from: '2026-10' }],
      reinvests: [{ from: '2026-12' }],
    },
  ],
  quotes: [{ on: '2026-12-25', price: 25_000, checkedAt: NOW }],
};
/** エージェントが書き換える前の内容。資産をすべて見せるトークンにも出さない */
const PAST = ['まえのひみつ', 'まえのかぞく', '918273', '645546'];
const PAST_LOT = { id: LOT, holder: PAST[1], quantity: 918_273, cost: 645_546 };
const WRITTEN = {
  ...{ name: '架空の前の係', at: OLD, action: 'edited' },
  unchecked: ['note', `lot:${LOT}`],
  before: {
    at: OLD,
    items: [
      { key: 'note', value: PAST[0] },
      { key: `lot:${LOT}`, value: PAST_LOT, unit: 'stock-jp' },
    ],
  },
};
const SECRETS = [
  ...['はると', 'ひかり証券', 'specific', '7139', '2003', '2024-02-03', 'こもれび支店'],
  ...['8461', '1907', '2025-03-04', '53617', '42729', '2026-06-07', 'ひみつのメモ'],
  ...['架空の食事券', '6323', 'ゆうたいのメモ'],
  ...['みお', 'みどり証券', 'nisa-tsumitate', '103867', '20411', '54323'],
];

type Call = readonly [input: object, expected?: string];
interface Ids {
  readonly stock: string;
  readonly fund: string;
}
/** 道具ごとの呼び方。`expected` は、狙った答えになったことを確かめる文 */
const CALLS: Readonly<Record<Exclude<ToolName, 'list_vaults'>, (ids: Ids) => readonly Call[]>> = {
  find_products: () => [
    [{}],
    [{ query: 'はると' }],
    [{ query: STOCK.name }],
    [{ kind: 'asset' }],
    [{ expiresWithinDays: 365 }],
  ],
  get_product: ({ stock, fund }) => [[{ id: stock }], [{ id: fund }]],
  add_product: () => [
    [{ name: STOCK.name }],
    [{ kind: 'asset', name: STOCK.name, asset: { type: 'stock-jp', code: '0000' } }],
  ],
  record_purchase: ({ stock }) => [[{ id: stock, price: 100 }], [{ name: STOCK.name, price: 100 }]],
  record_stock: ({ stock }) => [[{ id: stock, quantity: 1 }], [{ name: STOCK.name, quantity: 1 }]],
  record_care: ({ stock }) => [
    [{ id: stock, task: '架空の点検' }],
    [{ name: STOCK.name, task: '架空の点検' }],
  ],
  record_fuel: ({ stock }) => [
    [{ id: stock, price: 5000, quantity: 30 }],
    [{ name: STOCK.name, price: 5000, quantity: 30 }],
  ],
  record_trade: ({ stock }) => [
    [{ id: stock, kind: 'sell', quantity: 1, price: 100 }],
    [{ name: STOCK.name, kind: 'buy', quantity: 1, price: 100 }],
  ],
  record_stock_split: ({ stock }) => [
    [{ id: stock, on: '2026-12-01', from: 1, to: 2 }],
    [{ name: STOCK.name, on: '2026-12-01', from: 1, to: 2 }],
  ],
  set_fund_plan: ({ fund }) => [
    [{ id: fund, monthly: { amount: 1000, day: 1 } }],
    [{ name: FUND.name, monthly: { stop: true } }],
  ],
  update_product: ({ stock }) => [
    [{ id: stock, version: 1, name: '別の名前' }],
    [{ id: stock, version: 9, name: '別の名前' }],
    [{ id: stock, version: 1, removeLotIds: [LOT] }],
  ],
  delete_product: ({ stock }) => [
    [{ id: stock, version: 1, name: STOCK.name }],
    [{ id: stock, version: 9, name: STOCK.name }],
  ],
  list_stale_assets: () => [[{}, '"pastDates"']],
  update_assets: ({ stock, fund }) =>
    [
      [{ id: stock, price: 9000, priceOn: '2026-12-25' }, 'priceJump: '],
      [{ id: stock, price: 2100, priceOn: '2026-11-25' }, '"updated":false'],
      [{ id: stock, price: 2700, priceOn: '2026-12-25' }, '"updated":true'],
      [{ id: stock, paidDividends: [{ on: '2026-12-10', amount: 5 }] }, 'paidDividends を外せば'],
      [{ id: stock, benefitsChecked: true }, 'benefitsChecked) は更新できません'],
      [{ id: stock, payoutRatio: 30, profile: '架空の車を作る。' }, '"updated":true'],
      [{ id: fund, dates: [{ on: '2026-10-13', price: 100 }] }, '"updated":false'],
      [{ id: fund, dates: [{ on: '2026-10-13', price: 24_000 }] }, '"pastDates"'],
    ].map(([update, expected]) => [{ updates: [update] }, expected] as Call),
  update_prices: ({ stock, fund }) => [
    [{ prices: [{ id: stock, price: 9000, priceOn: '2026-12-25' }] }, '"refused"'],
    [
      {
        prices: [
          { id: stock, price: 2710, priceOn: '2026-12-26' },
          { id: fund, price: 25_100, priceOn: '2026-12-26' },
        ],
      },
      '"written"',
    ],
  ],
  find_reminders: () => [[{}]],
  add_reminder: () => [[{ name: STOCK.name, repeat: 'daily', time: '07:15' }]],
  update_reminder: ({ stock }) => [[{ id: stock, version: 1, name: '別の名前' }]],
  complete_reminder: ({ stock }) => [[{ id: stock, round: '2026-12-26T07:15' }]],
};

/** ID に、たまたま同じ数字が並ぶことがある */
const withoutIds = (text: string) =>
  text.replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');

async function ready(assetScope: 'prices' | 'all') {
  const { server, browser, account, library } = await setUp(ON);
  const { text } = await connect(browser, account, { canDelete: true, assetScope });
  const agent = new Agent(server, text);
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  const [stock, fund] = [
    await addProduct(library, account, { ...STOCK, agent: WRITTEN }),
    await addProduct(library, account, { ...FUND, agent: WRITTEN }),
  ];
  return { agent, tools: result.tools.map(({ name }) => name), ids: { stock, fund } };
}

describe('「値段の更新だけ」のトークンで', () => {
  it('呼べる道具は、どれもここで確かめている', async () => {
    const { tools } = await ready('prices');
    expect(tools.toSorted()).toEqual(Object.keys(CALLS).toSorted());
  });

  it.each(Object.entries(CALLS))('%s の答えに、持ち分も買値も口座も出ない', async (tool, calls) => {
    const { agent, ids } = await ready('prices');
    for (const [input, expected = ''] of calls(ids)) {
      const { text } = await agent.result(tool, input);
      expect(text).not.toContain('引数が違います');
      expect(text).toContain(expected);
      const shown = withoutIds(text);
      expect([input, [...SECRETS, ...PAST].filter((secret) => shown.includes(secret))]).toEqual([
        input,
        [],
      ]);
    }
  });

  it.each(Object.entries(CALLS))(
    '%s は、「すべて」のトークンにも、書き換える前の内容を出さない',
    async (tool, calls) => {
      const { agent, ids } = await ready('all');
      for (const [input] of calls(ids)) {
        const { text } = await agent.result(tool, input);
        expect(PAST.filter((secret) => withoutIds(text).includes(secret))).toEqual([]);
      }
    },
  );

  it('「すべて」のトークンには、同じものが出る', async () => {
    const { agent, ids } = await ready('all');
    const texts = [
      (await agent.result('get_product', { id: ids.stock })).text,
      (await agent.result('get_product', { id: ids.fund })).text,
    ];
    expect(SECRETS.filter((secret) => !withoutIds(texts.join('')).includes(secret))).toEqual([]);
  });
});
