// 消耗品を、登録・探す・読む・直す道具 (docs/supplies.md の S-3)。中身は架空のもの
import type { Purchase } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26
const bought = (on: string, price = 1000, more: object = {}) => ({
  ...{ id: crypto.randomUUID(), on, price, quantity: 2, unit: 'kg' },
  ...more,
});
const supply = (fields: object = {}) => ({
  ...{ kind: 'supply', name: '架空の洗剤', standard: { quantity: 2, unit: 'kg' } },
  ...fields,
});
interface Detail {
  readonly version: number;
  readonly purchases: Purchase[];
  readonly outlook: object;
  readonly priceRise?: object;
  readonly standard?: object;
}

async function start(fields: object = {}, permissions = { canDelete: true }) {
  const { server, browser, account, library } = await setUp();
  const agent = new Agent(server, (await connect(browser, account, permissions)).text);
  const add = (more: object) => addProduct(library, account, supply(more));
  const id = await add(fields);
  const get = () => agent.read<Detail>('get_product', { id });
  const update = (version: number, input: object) =>
    agent.result('update_product', { id, version, ...input });
  return { agent, account, id, add, get, update };
}

it('標準の量を入れて登録でき、項目ごとに印が付き、説明書を待つものにならない', async () => {
  const { agent, account } = await setUp();
  const { product } = await agent.read<{ product: { id: string } }>('add_product', {
    ...{ name: '架空の電池', kind: 'supply', standard: { quantity: 20, unit: '本' } },
  });
  expect(product).toMatchObject({
    ...{ kind: 'supply', standard: { quantity: 20, unit: '本' }, purchases: [] },
    outlook: { status: 'too-few', needed: 2 },
  });
  const record = await openRecord(account, product.id);
  expect(record).toMatchObject({ kind: 'supply', standard: { quantity: 20, unit: '本' } });
  expect(record.agent?.unchecked).toEqual(['name', 'standard']);
  expect(record.manual).toBeUndefined();
  expect((await agent.read('find_products', { waitingForManual: true })).products).toEqual([]);
});

it.each([
  [{ kind: 'product', standard: { quantity: 1 } }, 'standard は supply'],
  [{ kind: 'supply', maker: '架空社' }, 'maker は product・car'],
  [{ kind: 'supply', payments: [{ name: '定期便', amount: 1, every: 1 }] }, 'payments は'],
  [{ kind: 'supply', standard: { quantity: 0 } }, '0.001 から 999999'],
  [{ kind: 'supply', standard: { unit: 'kg' } }, 'standard の quantity'],
  [{ kind: 'supply', standard: { quantity: 1, unit: 'あ'.repeat(11) } }, '10 文字まで'],
])('種類に合わない項目と、範囲を外れた標準の量は断る: %j', async (input, message) => {
  const { agent } = await setUp();
  const { text, isError } = await agent.result('add_product', { name: '架空の電池', ...input });
  expect([text, isError]).toEqual([expect.stringContaining(message), true]);
});

it('get_product は、新しい 20 個と、目安・値上がりを返す', async () => {
  const purchases = Array.from({ length: 25 }, (_, index) =>
    bought(`2026-11-${String(index + 1).padStart(2, '0')}`, index === 24 ? 1500 : 1000, {
      ...{ shop: '架空の店', note: 'まとめ買い', later: 'secret' },
    }),
  );
  const { get } = await start({ purchases });
  const found = await get();
  expect(found.purchases.map(({ on }) => on)).toEqual(
    purchases
      .map(({ on }) => on)
      .reverse()
      .slice(0, 20),
  );
  expect(found.purchases[0]).toEqual({
    ...{ id: purchases[24]?.id, on: '2026-11-25', price: 1500, quantity: 2, unit: 'kg' },
    ...{ shop: '架空の店', note: 'まとめ買い' },
  });
  expect(found.outlook).toMatchObject({ status: 'lapsed', dueOn: '2026-11-26' });
  expect(found.priceRise).toEqual({ latest: 750, usual: 500, percent: 50 });
});

it('記録が足りなければ、足りない回数を返す', async () => {
  const { get } = await start({ purchases: [bought('2026-12-01')] });
  expect((await get()).outlook).toEqual({ status: 'too-few', needed: 1 });
});

it('そろそろ買うものだけに絞れ、目安の日も返す', async () => {
  const soon = [bought('2026-11-01'), bought('2026-12-01')];
  const { agent, id, add } = await start({ purchases: soon });
  await add({ name: 'まだのもの', purchases: [bought('2026-11-20'), bought('2026-12-20')] });
  await add({ name: '足りないもの', purchases: [bought('2026-12-20')] });
  await add({
    name: '買わなくなったもの',
    purchases: [bought('2026-01-01'), bought('2026-02-01')],
  });
  await add({ name: 'もう買わないもの', purchases: soon, disposedOn: '2026-12-20' });
  await add({ name: '架空の製品', kind: undefined, purchases: soon });
  const { products } = await agent.read('find_products', { buySoon: true });
  expect(products).toEqual([
    expect.objectContaining({ id, outlook: { status: 'soon', dueOn: '2026-12-31' } }),
  ]);
  expect((await agent.read('find_products', { kind: 'supply' })).products).toHaveLength(5);
  expect((await agent.read('find_products', { buySoon: false })).products).toHaveLength(6);
});

it('買った記録と標準の量を直すと、渡した所だけが変わり、印が付く。同じ値なら書かない', async () => {
  const [first, second] = [
    bought('2026-11-01', 1000, { later: 1, shop: '架空の店' }),
    bought('2026-12-01'),
  ];
  const { account, id, update } = await start({ purchases: [first, second] });
  const change = {
    standard: { quantity: 3 },
    purchases: [{ id: first.id, price: 1200, on: '2026-11-02' }],
  };
  expect((await update(1, change)).text).toContain('"updated":true');
  const record = await openRecord(account, id);
  expect(record.purchases).toEqual([{ ...first, price: 1200, on: '2026-11-02' }, second]);
  expect(record.standard).toEqual({ quantity: 3, unit: 'kg' });
  expect(record.agent?.unchecked).toEqual(['standard', `purchase:${first.id}`]);
  // 送り直し
  expect((await update(1, change)).text).toContain('変わりなし');
  expect(await openRecord(account, id)).toEqual(record);
});

it('記録を消すか空にするには「削除」が要る', async () => {
  const purchase = bought('2026-12-01', 1000, { shop: '架空の店' });
  const { account, id, update } = await start({ purchases: [purchase] });
  const emptied = { purchases: [{ id: purchase.id, quantity: null, shop: null }], standard: null };
  expect((await update(1, emptied)).text).toContain('"updated":true');
  const record = await openRecord(account, id);
  expect(record.purchases).toEqual([{ id: purchase.id, on: '2026-12-01', price: 1000 }]);
  expect(record.standard).toBeUndefined();
  expect((await update(2, { removePurchaseIds: [purchase.id] })).text).toContain('"updated":true');
  expect((await openRecord(account, id)).purchases).toBeUndefined();
});

it.each([
  { removePurchaseIds: ['ID'] },
  { standard: null },
  { standard: { quantity: 2, unit: null } },
  { purchases: [{ id: 'ID', quantity: null }] },
  { purchases: [{ id: 'ID', note: null }] },
])('「追加」だけのトークンでは、消すことも空にすることもできない: %j', async (change) => {
  const purchase = bought('2026-12-01');
  const { account, id, update } = await start({ purchases: [purchase] }, { canDelete: false });
  const input = JSON.parse(JSON.stringify(change).replaceAll('ID', purchase.id)) as object;
  const { text, isError } = await update(1, input);
  expect([text, isError]).toEqual([expect.stringContaining('「削除」の許可'), true]);
  expect((await openRecord(account, id)).purchases).toEqual([purchase]);
});

it.each([
  [{ purchases: [{ id: 'ID', on: '2026-12-27' }] }, '先の日付'],
  [{ purchases: [{ id: crypto.randomUUID(), price: 1 }] }, 'この製品にない id'],
  [{ purchases: [{ on: '2026-12-01', price: 1 }] }, 'record_purchase を使って'],
  [{ purchases: [{ id: 'ID', quantity: null, unit: 'kg' }] }, '単位には、量が要ります'],
  [
    { purchases: Array.from({ length: 6 }, () => ({ id: crypto.randomUUID(), price: 1 })) },
    '5 個までの並びにして、多ければ分けて',
  ],
  [{ purchases: [{ id: 'ID', price: 1 }], removePurchaseIds: ['ID'] }, '同じ id の'],
])('直せない記録は、書かずに理由を返す: %j', async (change, message) => {
  const purchase = bought('2026-12-01');
  const { account, id, update } = await start({ purchases: [purchase] });
  const input = JSON.parse(JSON.stringify(change).replaceAll('ID', purchase.id)) as object;
  const { text, isError } = await update(1, input);
  expect([text, isError]).toEqual([expect.stringContaining(message), true]);
  expect((await openRecord(account, id)).purchases).toEqual([purchase]);
});
