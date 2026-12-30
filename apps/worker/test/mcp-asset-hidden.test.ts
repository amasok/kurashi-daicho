// 資産の記録が、資産を扱わない道具には出ないこと (docs/assets.md の「エージェント」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addShared, allowVault, noticesOf, setUpShared } from './support/agent-shared.ts';
import { type Agent, rpc } from './support/mcp.ts';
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
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;
const toolNames = async (agent: Agent) => {
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  return result.tools.map(({ name }) => name).sort();
};

/** 資産を開く道具。`mcp-assets.test.ts` で確かめる */
const OPENING = [
  ...['list_vaults', 'find_products', 'get_product', 'add_product', 'update_product'],
  ...['delete_product', 'list_stale_assets', 'update_assets', 'update_prices', 'record_trade'],
  ...['record_stock_split', 'set_fund_plan'],
];
const FINDS = [
  ['find_products', { kind: 'product' }],
  ['find_products', { kind: 'supply' }],
  ['find_products', { buySoon: true }],
  ['find_products', { waitingForManual: true }],
  ['find_reminders', {}],
] as const;
/** ID で指す道具 */
const POINTED = [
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
  it('ほかの種類を探すと、資産がないときと同じ答えになる', async () => {
    const { owner, vault, agent } = await setUp();
    await addShared(owner, { name: '架空の加湿器' });
    const all = () =>
      Promise.all(FINDS.map(([tool, input]) => agent.result(tool, { vault, ...input })));
    const without = await all();
    expect(without.filter(({ isError }) => isError)).toEqual([]);
    for (const shape of SHAPES) await addShared(owner, shape);
    const after = await all();
    // 読めない形は、これまでどおり数だけを伝える
    expect(after.map(({ text }) => text.replace(/,"unreadable":\d+/, ''))).toEqual(
      without.map(({ text }) => text),
    );
  });

  it('ID で指す、資産を扱わない道具は、ないものと同じに断り、何も書かない。知らせも残さない', async () => {
    const { owner, vault, agent } = await setUp();
    // 道具が増えたら、どちらかで確かめる
    const closed = new Set<string>([
      'find_reminders',
      'add_reminder',
      ...POINTED.map(([tool]) => tool),
    ]);
    expect(await toolNames(agent)).toEqual([...closed, ...OPENING].sort());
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

  it('リマインダーを足しても、似たものにも、読めない数にも出ない', async () => {
    const { owner, vault, agent } = await setUp();
    for (const shape of SHAPES) await addShared(owner, shape);
    const input = { vault, name: ASSET.name, repeat: 'daily', time: '07:15' };
    const { text, isError } = await agent.result('add_reminder', input);
    expect([text, isError]).toEqual([expect.not.stringMatching(/unreadable|similar/), false]);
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
});
