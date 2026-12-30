// 株式分割の道具を壊しにいくテスト (docs/assets.md の「株式分割・併合」)。名前と値は架空のもの
import { describe, expect, it } from 'vitest';
import { addShared, openShared, setUpShared } from './support/agent-shared.ts';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const LOT = '000000000001';
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp', code: '0000' } },
  lots: [{ id: LOT, holder: 'はると', quantity: 1234, cost: 9876 }],
  quotes: [{ on: '2026-12-16', price: 3000, checkedAt: NOW - 10 * DAY }],
};
const SPLIT = { on: '2026-12-21', from: 1, to: 5, checked: true };
/** 数と買値と、分割の後の数 */
const SECRETS = /1234|9876|6170/;

async function start(fields: object = STOCK) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const agentWith = async (options: Parameters<typeof connect>[2]) =>
    new Agent(server, (await connect(browser, account, options)).text);
  return { ...made, id, agentWith, saved: () => openRecord(account, id), agent };
}

describe('許可と範囲', () => {
  it.each([
    ['値段の更新だけ', { assetScope: 'prices' }],
    ['見せない', { assetScope: 'none' }],
    ['追加できない', { canAdd: false }],
  ] as const)('%sトークンは、確かめる前でも、何も返さず書かない', async (_, options) => {
    const { id, agentWith, saved } = await start();
    const limited = await agentWith(options);
    const before = await saved();
    for (const checked of [true, false]) {
      // 道具そのものを出さないトークンでは、結果ではなく、呼び出しの失敗になる
      const response = await limited.call('record_stock_split', { id, ...SPLIT, checked });
      const body = await response.json<{ result?: { isError?: true } }>();
      expect(body.result === undefined || body.result.isError === true).toBe(true);
      expect(JSON.stringify(body)).not.toMatch(SECRETS);
    }
    expect(await saved()).toEqual(before);
  });

  it('値段の更新だけのトークンには、分割を当てた後も、数と買値が出ない', async () => {
    const { server, id, agent, agentWith } = await start();
    await agent.read('record_stock_split', { id, ...SPLIT, on: '2027-01-15' });
    server.time = Date.UTC(2027, 0, 15, 3);
    const prices = await agentWith({ assetScope: 'prices' });
    const calls = [
      prices.result('list_stale_assets', {}),
      prices.result('update_prices', {
        prices: [{ id, price: 3000, priceOn: '2027-01-15' }],
      }),
      prices.result('update_assets', {
        updates: [{ id, price: 3000, priceOn: '2027-01-15' }],
      }),
      prices.result('update_prices', { prices: [{ id, price: 610, priceOn: '2027-01-15' }] }),
    ];
    for (const { text } of await Promise.all(calls)) expect(text).not.toMatch(SECRETS);
  });

  it('見るだけの保管庫には書かない', async () => {
    const { owner, vault, agent } = await setUpShared({ role: 'view' });
    const id = await addShared(owner, STOCK);
    const before = await openShared(owner, id);
    const { isError, text } = await agent.result('record_stock_split', { vault, id, ...SPLIT });
    expect(isError).toBe(true);
    expect(text).toContain('view_only');
    expect(await openShared(owner, id)).toEqual(before);
  });
});

describe('同時の呼び出し', () => {
  it.each([
    ['違う比率', { ...SPLIT, to: 2 }],
    ['近い日付', { ...SPLIT, on: '2026-12-22' }],
  ])('%sを同時に呼んでも、入るのは 1 つだけ', async (_, other) => {
    const { id, agent, saved } = await start();
    await Promise.all(
      [SPLIT, other].map((input) => agent.result('record_stock_split', { id, ...input })),
    );
    expect((await saved()).stockSplits).toHaveLength(1);
  });
});

describe('おかしな引数', () => {
  it.each([
    [{ counts: Array.from({ length: 50 }, () => ({ lotId: LOT, quantity: 1 })) }],
    [{ excludeLotIds: Array.from({ length: 50 }, () => LOT) }],
    [{ counts: [{ lotId: LOT, quantity: 1e300 }] }],
    [
      {
        counts: [
          { lotId: LOT, quantity: 6170 },
          { lotId: LOT, quantity: 6169 },
        ],
      },
    ],
    [{ on: '2026-12-21T00:00:00Z' }],
    [{ on: '+010000-01-01' }],
    [{ from: -1 }],
    [{ to: Number.MAX_SAFE_INTEGER }],
    [{ cursor: 'xxxx' }],
  ])('%j では、壊れた記録を書かない', async (more) => {
    const { id, agent, saved } = await start();
    await agent.result('record_stock_split', { id, ...SPLIT, ...more });
    // 読めない形なら openRecord が投げる
    const { stockSplits = [] } = await saved();
    expect(stockSplits.length).toBeLessThanOrEqual(1);
  });

  it('ない ID の取り消しは何もせず、同じ ID を 2 回並べても 1 回分だけ戻る', async () => {
    const { id, saved, agentWith, agent } = await start();
    await agent.read('record_stock_split', { id, ...SPLIT });
    const deleter = await agentWith({ canDelete: true });
    const { version } = await deleter.read<{ version: number }>('get_product', { id });
    const splitId = (await saved()).stockSplits?.[0]?.id ?? '';
    await deleter.result('update_product', {
      ...{ id, version },
      removeStockSplitIds: ['00000000000f'],
    });
    expect((await saved()).stockSplits).toHaveLength(1);
    const current = await deleter.read<{ version: number }>('get_product', { id });
    await deleter.result('update_product', {
      ...{ id, version: current.version },
      removeStockSplitIds: [splitId, splitId],
    });
    const after = await saved();
    expect([after.stockSplits, after.trades]).toEqual([undefined, undefined]);
  });
});
