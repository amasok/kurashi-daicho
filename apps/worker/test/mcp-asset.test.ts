// 資産の記録が、許可の設定に関係なく、エージェントのどの道具にも出ないこと (docs/assets.md)。値は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addShared, allowVault, noticesOf, setUpShared } from './support/agent-shared.ts';
import { rpc, setUp as setUpAlone, addProduct, type Agent } from './support/mcp.ts';
import { ON } from './support/signals.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

/** 資産には入らないはずの項目も、入った記録にする。どの道具の絞り込みにも当たる */
const ASSET = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  nickname: 'ほしぞら',
  model: 'ZZ-900',
  asset: { type: 'stock-jp', code: '0000', sector: '輸送用機器' },
  lots: [
    { id: '000000000001', holder: 'はると', account: 'ひかり証券', quantity: 100, cost: 2000 },
  ],
  quotes: [{ on: '2026-12-01', price: 2650, checkedAt: 1 }],
  warranties: [{ id: crypto.randomUUID(), type: 'maker', until: '2026-12-31' }],
  standard: { quantity: 1, unit: 'kg' },
  care: [{ id: '000000000002', name: 'オイル交換', every: 1, unit: 'month' }],
  schedule: { repeat: 'daily', time: '07:15', from: '2026-01-01', to: 'all' },
  agent: { name: '架空', at: 1, unchecked: ['name'] },
};
/** 直せる形、新しすぎる形、読めない形、手放したもの */
const SHAPES = [
  ASSET,
  { ...ASSET, format: 2 },
  { ...ASSET, format: 2, warranties: 'later' },
  { ...ASSET, name: '' },
  { ...ASSET, lots: 'later' },
  { ...ASSET, disposedOn: '2026-12-01' },
];
/** 渡した名前のほかに、資産から出てはいけないもの */
const LEAKS = /ZZ-900|0000|輸送|はると|ひかり|unreadable|similar/;

const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;
const toolNames = async (agent: Agent) => {
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  return result.tools.map(({ name }) => name).sort();
};

const FINDS = [
  ['find_products', {}],
  ['find_products', { query: 'ほしぞら' }],
  ['find_products', { query: 'ZZ-900' }],
  ['find_products', { query: '資産' }],
  ['find_products', { expiresWithinDays: 3650 }],
  ['find_products', { buySoon: true }],
  ['find_products', { careSoon: true }],
  ['find_products', { waitingForManual: true }],
  ['find_reminders', {}],
] as const;
/** ID で指す道具 */
const POINTED = [
  ['get_product', {}],
  ['update_product', { version: 1, note: 'メモ' }],
  ['update_product', { version: 9, note: 'メモ' }],
  ['delete_product', { version: 1, name: ASSET.name }],
  ['delete_product', { version: 1, name: '別の名前' }],
  ['record_purchase', { price: 100 }],
  ['record_stock', { quantity: 1 }],
  ['record_care', { taskId: '000000000002' }],
  ['record_fuel', { price: 5000 }],
  ['update_reminder', { version: 1, name: '別の名前' }],
  ['complete_reminder', { round: '2026-12-26T07:15' }],
] as const;
/** 名前で指す道具 */
const NAMED = [
  ['record_purchase', { price: 100 }],
  ['record_stock', { quantity: 1 }],
  ['record_care', { task: 'オイル交換' }],
  ['record_fuel', { price: 5000 }],
] as const;

/** 「人」も、リマインダーも、消すことも許した、共有の保管庫 */
async function setUp() {
  const { owner, vault, agent } = await setUpShared({ canDelete: true }, ON);
  await allowVault(owner, true, 'people');
  return { owner, vault, agent };
}

describe('「人」を許した保管庫でも', () => {
  it('どう探しても、資産がないときと同じ答えになる', async () => {
    const { owner, vault, agent } = await setUp();
    await addShared(owner, { name: '架空の加湿器' });
    const all = () =>
      Promise.all(FINDS.map(([tool, input]) => agent.result(tool, { vault, ...input })));
    const without = await all();
    expect(without.filter(({ isError }) => isError)).toEqual([]);
    for (const shape of SHAPES) await addShared(owner, shape);
    expect(await all()).toEqual(without);
  });

  it('ID で指すどの道具も、ないものと同じに断り、何も書かない。知らせも残さない', async () => {
    const { owner, vault, agent } = await setUp();
    const names = new Set<string>([...FINDS, ...POINTED].map(([tool]) => tool));
    // 道具が増えたら、ここでも確かめる
    const others = ['add_product', 'add_reminder', 'list_vaults'];
    expect(await toolNames(agent)).toEqual([...names, ...others].sort());
    const missing = crypto.randomUUID();
    for (const shape of SHAPES) {
      const id = await addShared(owner, shape);
      const before = await records();
      for (const [tool, input] of POINTED) {
        const result = await agent.result(tool, { vault, id, ...input });
        expect([tool, result.isError]).toEqual([tool, true]);
        expect(result).toEqual(await agent.result(tool, { vault, id: missing, ...input }));
      }
      expect(await records()).toEqual(before);
    }
    expect(await noticesOf(owner, 'agent-edited')).toEqual([]);
    expect(await noticesOf(owner, 'agent-deleted')).toEqual([]);
  });

  it('「消したもの」に移しても、完全には消えていないことが分からない', async () => {
    const { owner, vault, agent } = await setUp();
    const id = await addShared(owner, ASSET);
    await env.DB.prepare('UPDATE products SET deleted_at = 1 WHERE id = ?').bind(id).run();
    const missing = crypto.randomUUID();
    for (const [tool, input] of POINTED) {
      expect(await agent.result(tool, { vault, id, ...input })).toEqual(
        await agent.result(tool, { vault, id: missing, ...input }),
      );
    }
  });

  it('同じ名前で足しても、似たものにも、読めない数にも出ない', async () => {
    const { owner, vault, agent } = await setUp();
    for (const shape of SHAPES) await addShared(owner, shape);
    for (const [tool, input] of [
      ['add_product', { name: '別の名前', model: ASSET.model }],
      ['add_product', { name: `${ASSET.nickname}の車` }],
      ['add_reminder', { name: '水やり', repeat: 'daily', time: '07:15' }],
    ] as const) {
      const { text, isError } = await agent.result(tool, { vault, ...input });
      expect([text, isError]).toEqual([expect.not.stringMatching(/unreadable|similar/), false]);
    }
  });

  it('資産の ID を notDuplicateOf に渡しても、ない ID を渡したときと同じ', async () => {
    const { owner, vault, agent } = await setUp();
    const id = await addShared(owner, ASSET);
    const add = (notDuplicateOf: string) =>
      agent.result('add_product', { vault, name: ASSET.name, notDuplicateOf: [notDuplicateOf] });
    const [given, missing] = [await add(id), await add(crypto.randomUUID())];
    expect(given.isError).toBe(missing.isError);
    expect(given.text).not.toMatch(LEAKS);
  });

  it('名前で指すどの道具も、資産がないときと同じ答えになる', async () => {
    const { owner, vault, agent } = await setUp();
    const all = () =>
      Promise.all(
        NAMED.map(([tool, input]) => agent.result(tool, { vault, name: ASSET.name, ...input })),
      );
    const without = await all();
    for (const shape of SHAPES) await addShared(owner, shape);
    const before = await records();
    expect(await all()).toEqual(without);
    expect(await records()).toEqual(before);
  });

  it('資産を足すことも、資産で絞ることもできない', async () => {
    const { vault, agent } = await setUp();
    const before = await records();
    for (const [tool, input] of [
      ['add_product', { name: '架空の株', kind: 'asset' }],
      ['add_product', { name: '架空の株', lots: ASSET.lots }],
      ['find_products', { kind: 'asset' }],
    ] as const) {
      const { text, isError } = await agent.result(tool, { vault, ...input });
      expect(isError).toBe(true);
      expect(text).not.toContain('asset');
    }
    expect(await records()).toEqual(before);
  });
});

it('自分だけの保管庫でも、出ない', async () => {
  const { account, library, agent } = await setUpAlone();
  const without = await agent.result('find_products');
  const id = await addProduct(library, account, ASSET);
  expect(await agent.result('find_products')).toEqual(without);
  expect(await agent.result('get_product', { id })).toEqual(
    await agent.result('get_product', { id: crypto.randomUUID() }),
  );
});
