// 値段の道具に、更新の相手でない記録を渡したときの答えを、範囲ごとに確かめる (docs/stage-4.md の「資産を見せる範囲」)。
// 「値段の更新だけ」では、中身を読めない資産と、`list_stale_assets` が返さない資産は、ない ID と同じ。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, sealProduct, setUp } from './support/mcp.ts';
import { ON } from './support/signals.ts';

const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp', code: '0000' } },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 137, cost: 2003 }],
  quotes: [{ on: '2026-12-01', price: 2650, checkedAt: 1 }],
};

const MISSING = 'この ID の製品はありません';
const PLAIN = 'これは資産ではありません';
const BROKEN = 'この製品は、ここでは読めません';
const SOLD = 'これは手放したもの';
const WRITTEN = 'written';

/** 記録と、「すべて」と「値段の更新だけ」での答え */
const CASES: readonly (readonly [label: string, fields: object, all: string, prices: string])[] = [
  ['製品', {}, PLAIN, PLAIN],
  ['車', { kind: 'car' }, PLAIN, PLAIN],
  ['新しい形の車', { kind: 'car', format: 99 }, BROKEN, BROKEN],
  ['形の合わない製品', { name: '' }, BROKEN, BROKEN],
  ['新しい形の資産', { ...STOCK, format: 99 }, BROKEN, MISSING],
  ['形の合わない資産', { ...STOCK, name: '' }, BROKEN, MISSING],
  ['手放した資産', { ...STOCK, disposedOn: '2026-12-01' }, SOLD, MISSING],
  ['持ち分のない資産', { ...STOCK, lots: [] }, WRITTEN, MISSING],
  ['人', { kind: 'person' }, MISSING, MISSING],
  ['リマインダー', { kind: 'todo' }, MISSING, MISSING],
  ['値段を更新する資産', STOCK, WRITTEN, WRITTEN],
];

const UPDATE = { price: 2700, priceOn: '2026-12-25' };

async function ready(assetScope: 'all' | 'prices') {
  const { server, browser, account, library } = await setUp(ON);
  const { text } = await connect(browser, account, { assetScope });
  return { agent: new Agent(server, text), account, library };
}

const stored = async (id: string) =>
  env.DB.prepare('SELECT version, record FROM products WHERE id = ?').bind(id).first();

/** 答えが、`expected` のとおりか */
const answered = (text: string, expected: string, done: string) =>
  text.includes(expected === WRITTEN ? done : expected);

describe.each(['all', 'prices'] as const)('%s の範囲で', (scope) => {
  const expectedOf = ([, , all, prices]: (typeof CASES)[number]) =>
    scope === 'all' ? all : prices;

  it.each(CASES)('%s: update_prices と update_assets が、同じ理由で答える', async (...row) => {
    const [label, fields] = row;
    const expected = expectedOf(row);
    const { agent, account, library } = await ready(scope);
    for (const [tool, input, done] of [
      ['update_prices', (id: string) => ({ prices: [{ id, ...UPDATE }] }), '"written":1'],
      ['update_assets', (id: string) => ({ updates: [{ id, ...UPDATE }] }), '"updated":true'],
    ] as const) {
      const id = await addProduct(library, account, fields);
      const before = await stored(id);
      const { text } = await agent.result(tool, input(id));
      expect([label, tool, text, answered(text, expected, done)]).toEqual([
        ...[label, tool, text],
        true,
      ]);
      if (expected !== WRITTEN) expect(await stored(id)).toEqual(before);
    }
  });

  it('list_stale_assets は、更新する資産だけを返し、読めない数は範囲のとおり', async () => {
    const { agent, account, library } = await ready(scope);
    const ids = new Map<string, string>();
    for (const [label, fields] of CASES) {
      ids.set(label, await addProduct(library, account, fields));
    }
    const garbage = crypto.randomUUID();
    const other = await sealProduct(account, crypto.randomUUID(), STOCK);
    await library.write(garbage, 0, { record: other });
    const found = await agent.read<{ assets: { id: string }[]; unreadable: number }>(
      'list_stale_assets',
    );
    expect(found.assets.map(({ id }) => id)).toEqual([ids.get('値段を更新する資産')]);
    // 開けない記録と、中身を読めない資産は、「値段の更新だけ」では数にも入れない
    const unreadable = CASES.filter((row) => expectedOf(row) === BROKEN).length;
    expect(found.unreadable).toBe(unreadable + (scope === 'all' ? 1 : 0));
    const { text } = await agent.result('update_prices', {
      prices: [{ id: garbage, ...UPDATE }],
    });
    expect(text).toContain(scope === 'all' ? BROKEN : MISSING);
  });
});
