// 家にある量と、金額のない記録の道具 (docs/supplies.md の「S-4c で足すもの」)。中身は架空のもの
import type { Purchase, Stock } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { addShared, noticesOf, openShared, setUpShared } from './support/agent-shared.ts';
import { meteredD1 } from './support/metered.ts';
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

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const HOUR = 60 * 60_000;
const NAME = '架空の電池';
const STANDARD = { quantity: 4, unit: '本' };
interface Answer {
  readonly recorded: boolean;
  readonly message: string;
  readonly stock: Stock;
  readonly stockGap?: object;
  readonly sameDayStock?: Stock;
  readonly purchase: Purchase;
  readonly duplicates: Purchase[];
  readonly candidates: { readonly id: string }[];
  readonly cursor?: string;
  readonly product: { readonly id: string; readonly outlook?: object };
}
interface Detail {
  readonly stocks?: Stock[];
  readonly stockGap?: object;
  readonly outlook: object;
}

async function start(overrides?: Parameters<typeof setUp>[0], permissions = { canDelete: true }) {
  const made = await setUp(overrides);
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, permissions)).text);
  const add = (fields: object = {}) =>
    addProduct(library, account, { kind: 'supply', name: NAME, standard: STANDARD, ...fields });
  const count = (input: object) => agent.read<Answer>('record_stock', input);
  const buy = (input: object) => agent.read<Answer>('record_purchase', input);
  const get = (id: string) => agent.read<Detail>('get_product', { id });
  const saved = (id: string) => openRecord(account, id);
  return { ...made, agent, add, count, buy, get, saved };
}
const left = (on: string, quantity: number, more: object = {}) => ({
  ...{ id: crypto.randomUUID().slice(-12), on, quantity, unit: '本' },
  ...more,
});
const bought = (on: string, more: object = {}) => ({ id: crypto.randomUUID(), on, ...more });
const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('家にある量を記録する', () => {
  it('名前で探し、今日の日付と標準の単位で足し、印を付ける。0 も入る', async () => {
    const { add, count, get, saved } = await start();
    const id = await add({ stocks: [left('2026-12-06', 4)] });
    const found = await count({ name: NAME, quantity: 2 });
    expect(found).toMatchObject({ recorded: true, product: { id, version: 2 } });
    expect(found.stock).toEqual({
      ...{ id: expect.stringMatching(/^[0-9a-f]{12}$/) as string },
      ...{ on: TODAY, quantity: 2, unit: '本' },
    });
    // 20 日で 2 本
    expect(found.product.outlook).toEqual({ status: 'later', dueOn: '2027-01-15' });
    expect((await saved(id)).agent?.unchecked).toEqual([`stock:${found.stock.id}`]);
    expect(await count({ id, quantity: 0 })).toMatchObject({ stock: { quantity: 0 } });
    expect((await get(id)).stocks?.map(({ on, quantity }) => [on, quantity])).toEqual([
      ...[
        [TODAY, 0],
        [TODAY, 2],
        ['2026-12-06', 4],
      ],
    ]);
  });

  it('同じ量と単位を送り直しても書かない。量が違えば足し、数え直して戻っても足す', async () => {
    const { add, count, saved } = await start();
    const id = await add();
    const first = await count({ id, quantity: 3 });
    const before = await dump();
    for (const input of [
      { id, quantity: 3 },
      { name: NAME, quantity: 3, unit: '本', on: TODAY },
    ]) {
      expect(await count(input)).toMatchObject({
        ...{ recorded: true, stock: first.stock },
        message: expect.stringContaining('もう記録できています') as string,
      });
    }
    expect(await dump()).toBe(before);
    await count({ id, quantity: 3, unit: '箱' });
    await count({ id, quantity: 2 });
    await count({ id, quantity: 3 });
    const quantities = (await saved(id)).stocks?.map(({ quantity, unit }) => [quantity, unit]);
    expect(quantities).toEqual([
      ...[
        [3, '本'],
        [3, '箱'],
        [2, '本'],
        [3, '本'],
      ],
    ]);
  });

  it('日付を省いた呼び出しは、日付が変わってすぐに送り直しても増えない', async () => {
    const { server, add, count, saved } = await start();
    const id = await add();
    server.time = Date.UTC(2026, 11, 26, 14, 59, 0);
    await count({ id, quantity: 3 });
    server.time += 2 * 60_000;
    await count({ id, quantity: 3 });
    expect((await saved(id)).stocks).toHaveLength(1);
    server.time += HOUR;
    await count({ id, quantity: 3 });
    expect((await saved(id)).stocks?.map(({ on }) => on)).toEqual([TODAY, '2026-12-27']);
  });

  it('同時に同じ量を足しても、1 つだけ残る', async () => {
    const { add, count, saved } = await start();
    const id = await add();
    await Promise.all([count({ id, quantity: 3 }), count({ id, quantity: 3 })]);
    expect((await saved(id)).stocks).toHaveLength(1);
  });

  it('読んだ後に、ほかの記録が足されていれば、読み直して両方を残す', async () => {
    const { server, account, library, add, count, saved } = await start();
    const id = await add();
    const other = bought('2026-12-01');
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const fields = { kind: 'supply', name: NAME, purchases: [other] };
      await library.write(id, 1, { record: await sealProduct(account, id, newProduct(fields), 2) });
    });
    const { stock } = await count({ name: NAME, quantity: 3 });
    expect(await saved(id)).toMatchObject({ purchases: [other], stocks: [stock] });
  });

  it('なければ作らず、似たものがあれば候補を返す。大きい保管庫では、続きを読んでから書く', async () => {
    const { agent, add, count, saved } = await start();
    const missing = await count({ name: NAME, quantity: 1 });
    expect([missing.recorded, missing.message]).toEqual([
      false,
      expect.stringContaining('add_product'),
    ]);
    const id = await add();
    const similar = await count({ name: '架空の電', quantity: 1 });
    expect([similar.recorded, similar.candidates.map((each) => each.id)]).toEqual([false, [id]]);
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add({ name: `別のもの ${String(index)}` });
    }
    const { recorded, cursor } = await count({ name: NAME, quantity: 1 });
    expect([recorded, (await saved(id)).stocks]).toEqual([false, undefined]);
    const changed = await agent.result('record_stock', { name: NAME, quantity: 2, cursor });
    expect(changed.text).toContain('この cursor は使えません');
    expect(await count({ name: NAME, quantity: 1, cursor })).toMatchObject({ recorded: true });
  });

  it('断るときは、直し方を返し、書かない', async () => {
    const { agent, add } = await start();
    const id = await add({
      stocks: Array.from({ length: 12 }, (_, day) => left(`2026-11-${String(day + 10)}`, 3)),
    });
    const other = await add({ kind: undefined, name: '架空の加湿器', standard: undefined });
    const before = await dump();
    for (const [input, message] of [
      [{ id, quantity: 1, on: '2026-12-27' }, '先の日付'],
      [{ id, quantity: 1, on: '2026-11-01' }, '古い日'],
      [{ id: other, quantity: 1 }, '家にある量を入れられません'],
      [{ id }, 'quantity は 0 (なくなった) か'],
      [{ id, quantity: 0.0001 }, 'quantity は 0 (なくなった) か'],
      [{ id, quantity: -1 }, 'quantity は 0 (なくなった) か'],
      [{ id, quantity: 1_000_000 }, 'quantity は 0 (なくなった) か'],
      [{ quantity: 1 }, 'id か name の、どちらか片方'],
      [{ id, quantity: 1, price: 1 }, '使える引数は'],
    ] as const) {
      const { text, isError } = await agent.result('record_stock', input);
      expect([text, isError]).toEqual([expect.stringContaining(message), true]);
    }
    expect(await dump()).toBe(before);
  });

  it('大きさがいっぱいなら断る。同じ量の送り直しは、いっぱいでも「記録できている」', async () => {
    const { agent, add, count } = await start();
    const last = left(TODAY, 3);
    const id = await add({ stocks: [last], future: 'x'.repeat(31_330) });
    const before = await dump();
    const { text, isError } = await agent.result('record_stock', { id, quantity: 2 });
    expect([isError, text]).toEqual([true, expect.stringContaining('内容が多すぎます')]);
    expect(await count({ id, quantity: 3 })).toMatchObject({ recorded: true, stock: last });
    expect(await dump()).toBe(before);
  });
});

describe('買った記録の抜け', () => {
  it('多く残っていれば、足りない量と期間を返し、人に聞かせる。買った記録を足すと出ない', async () => {
    const { add, count, buy, get } = await start();
    const id = await add({ stocks: [left('2026-12-06', 2)] });
    const found = await count({ id, quantity: 5 });
    const gap = {
      ...{ stockId: found.stock.id, after: '2026-12-06', until: TODAY },
      ...{ quantity: 3, unit: '本' },
    };
    expect(found.stockGap).toEqual(gap);
    expect(found.message).toContain('人に聞いてください');
    expect(found.message).toContain('stockGap の quantity と unit を付けて');
    expect((await get(id)).stockGap).toEqual(gap);
    // 送り直しでも、また返す
    expect((await count({ id, quantity: 5 })).stockGap).toEqual(gap);
    await buy({ id, priceUnknown: true, quantity: 3, on: '2026-12-20' });
    expect(await get(id)).not.toHaveProperty('stockGap');
  });

  it('人が「このままにする」を選んだ量も、知らない項目も、返さない', async () => {
    const { add, get } = await start();
    const id = await add({
      stocks: [left('2026-12-06', 2), left(TODAY, 5, { extra: 3, later: 'x' })],
    });
    const found = await get(id);
    expect(found.stocks?.[0]).toEqual({
      ...{ id: expect.any(String) as string },
      ...{ on: TODAY, quantity: 5, unit: '本' },
    });
    expect(found).not.toHaveProperty('stockGap');
  });
});

describe('金額のない買った記録', () => {
  it('金額も priceUnknown もなければ、人に聞くように返し、書かず、回数にも数えない', async () => {
    const { server, agent, add, buy, saved } = await start();
    const id = await add();
    const before = await dump();
    const metered = meteredD1(server.env.DB);
    (server.env as { DB: D1Database }).DB = metered.DB;
    for (const [input, message] of [
      [{ id }, '人に 1 度聞いてください'],
      [{ id, priceUnknown: false }, '人に 1 度聞いてください'],
      [{ id, price: null }, 'price は 0 から'],
      [{ id, price: 1, priceUnknown: true }, 'どちらか片方だけ'],
      [{ name: '新しい電池', createIfMissing: true }, '人に 1 度聞いてください'],
    ] as const) {
      const { text, isError } = await agent.result('record_purchase', input);
      expect([text, isError]).toEqual([expect.stringContaining(message), true]);
    }
    expect([metered.written(), await dump()]).toEqual([0, before]);
    const found = await buy({ id, priceUnknown: true });
    expect(found.purchase).toEqual({ id: found.purchase.id, on: TODAY, ...STANDARD });
    expect((await saved(id)).purchases).toEqual([found.purchase]);
  });

  it('送り直しで増えない。登録も一緒でも、別の買い物だと確かめた後でも', async () => {
    const { buy, saved } = await start();
    const input = { name: NAME, priceUnknown: true, createIfMissing: true };
    const { purchase, product } = await buy(input);
    const again = await buy(input);
    expect([again.recorded, again.duplicates]).toEqual([false, [purchase]]);
    const confirmed = { ...input, notDuplicateOf: [purchase.id] };
    expect((await buy(confirmed)).recorded).toBe(true);
    expect((await buy(confirmed)).recorded).toBe(false);
    expect((await saved(product.id)).purchases).toHaveLength(2);
  });

  it('どちらかの金額が分からなければ、確かめさせる。今回だけ分かるなら、直すように案内する', async () => {
    const { add, buy } = await start();
    const [blank, priced] = [bought(TODAY), bought('2026-12-25', { price: 500 })];
    const id = await add({ purchases: [blank, priced] });
    const known = await buy({ id, price: 800 });
    expect([known.recorded, known.duplicates]).toEqual([false, [blank]]);
    expect(known.message).toContain('その記録に price を入れてください');
    const unknown = await buy({ id, priceUnknown: true, on: '2026-12-25' });
    expect([unknown.recorded, unknown.duplicates]).toEqual([false, [priced]]);
    expect(unknown.message).not.toContain('price を入れて');
    // 確かめた後に記録したものを送り直したら、直すようには案内しない
    const confirmed = { id, price: 800, notDuplicateOf: [blank.id] };
    expect((await buy(confirmed)).recorded).toBe(true);
    const resent = await buy(confirmed);
    expect([resent.recorded, resent.message.includes('price を入れて')]).toEqual([false, false]);
    // 金額が違うと分かっていれば、別の買い物
    expect((await buy({ id, price: 501, on: '2026-12-25' })).recorded).toBe(true);
  });

  it('買った日に数えてあれば、その日に使う量を添える。違う日なら添えない', async () => {
    const { add, buy } = await start();
    const [old, used] = [left('2026-12-20', 1), left('2026-12-20', 3)];
    const id = await add({ stocks: [old, used] });
    const found = await buy({ id, price: 1, on: '2026-12-20' });
    expect(found.sameDayStock).toEqual(used);
    expect(found.message).toContain('record_stock');
    for (const on of ['2026-12-19', '2026-12-21']) {
      const other = await buy({ id, price: 1, on });
      expect([other.recorded, other.sameDayStock]).toEqual([true, undefined]);
      expect(other.message).not.toContain('record_stock');
    }
  });

  it('金額を後から入れることも、空にすることもできる。空にするには「削除」が要る', async () => {
    const purchase = bought('2026-12-01', { price: 500 });
    const { server, browser, account, agent, add, saved } = await start();
    const id = await add({ purchases: [purchase] });
    const adding = new Agent(server, (await connect(browser, account)).text);
    const emptied = { id, version: 1, purchases: [{ id: purchase.id, price: null }] };
    const refused = await adding.result('update_product', emptied);
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('「削除」')]);
    expect((await agent.result('update_product', emptied)).text).toContain('"updated":true');
    expect((await saved(id)).purchases).toEqual([{ id: purchase.id, on: '2026-12-01' }]);
    const filled = { id, version: 2, purchases: [{ id: purchase.id, price: 600 }] };
    expect((await adding.result('update_product', filled)).text).toContain('"updated":true');
    expect((await saved(id)).purchases).toEqual([{ ...purchase, price: 600 }]);
  });
});

describe('登録と直し', () => {
  it('add_product で、はじめの量を入れられる。単位と日付を省ける', async () => {
    const { agent, saved } = await start();
    const { product } = await agent.read<{ product: { id: string } }>('add_product', {
      ...{ name: NAME, kind: 'supply', standard: STANDARD, stock: { quantity: 3 } },
    });
    const record = await saved(product.id);
    const id = record.stocks?.[0]?.id ?? '';
    expect(record.stocks).toEqual([{ id, on: TODAY, quantity: 3, unit: '本' }]);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(record.agent?.unchecked).toContain(`stock:${id}`);
    expect(product).toMatchObject({ stocks: record.stocks });
    for (const [input, message] of [
      [{ kind: 'supply', stock: { quantity: 1, on: '2026-12-27' } }, '先の日付'],
      [{ kind: 'product', stock: { quantity: 0 } }, 'stock は supply'],
      [{ kind: 'supply', stock: { unit: '本' } }, 'stock の quantity'],
    ] as const) {
      const { text, isError } = await agent.result('add_product', { name: '別の電池', ...input });
      expect([text, isError]).toEqual([expect.stringContaining(message), true]);
    }
  });

  it('大きすぎる登録は、量が付いていても、理由を返して断る', async () => {
    const { agent } = await start();
    // 日本語の URL は、決まった形にすると 3 倍になる。要求の本文は上限に収まる
    const url = `https://example.com/${'あ'.repeat(220)}`;
    const links = Array.from({ length: 16 }, () => ({ type: 'other', name: '控え', url }));
    const input = { name: NAME, kind: 'supply', links, stock: { quantity: 1 } };
    const { text, isError } = await agent.result('add_product', input);
    expect([isError, text]).toEqual([true, expect.stringContaining('内容が多すぎます')]);
  });

  it('直すと渡した所だけが変わり、同じ値なら書かない。消すと、買った記録は残る', async () => {
    const { agent, add, saved } = await start();
    const [first, second] = [left('2026-12-01', 4, { later: 1 }), left('2026-12-10', 3)];
    const purchase = bought('2026-12-05');
    const id = await add({ stocks: [first, second], purchases: [purchase] });
    const update = async (version: number, change: object) =>
      (await agent.result('update_product', { id, version, ...change })).text;
    const change = { stocks: [{ id: first.id, quantity: 0, on: '2026-12-02' }] };
    expect(await update(1, change)).toContain('"updated":true');
    const edited = await saved(id);
    expect(edited.stocks).toEqual([{ ...first, quantity: 0, on: '2026-12-02' }, second]);
    expect(edited.agent?.unchecked).toEqual([`stock:${first.id}`]);
    expect(await update(1, change)).toContain('変わりなし');
    expect(await update(2, { stocks: [{ id: second.id, unit: null }] })).toContain(
      '"updated":true',
    );
    expect((await saved(id)).stocks?.[1]).not.toHaveProperty('unit');
    const removal = { removeStockIds: [first.id, second.id] };
    expect(await update(3, removal)).toContain('"updated":true');
    const removed = await saved(id);
    expect([removed.stocks, removed.purchases]).toEqual([undefined, [purchase]]);
    expect(await update(3, removal)).toContain('変わりなし');
  });

  it.each([
    [{ removeStockIds: ['ID'] }, '「削除」の許可'],
    [{ stocks: [{ id: 'ID', unit: null }] }, '「削除」の許可'],
    [{ stocks: [{ id: 'ID', on: '2026-12-27' }] }, '先の日付'],
    [{ stocks: [{ id: '0123456789ab', quantity: 1 }] }, 'この製品にない id'],
    [{ stocks: [{ quantity: 1 }] }, 'record_stock を使って'],
    [{ stocks: [{ id: 'ID', extra: 1 }] }, 'record_stock を使って'],
    [{ stocks: Array.from({ length: 6 }, () => ({ id: '0123456789ab' })) }, '5 個までの並び'],
    [{ stocks: [{ id: 'ID' }, { id: 'ID' }] }, '同じ id の'],
  ])('「追加」だけのトークンで、直せないものは断る: %j', async (change, message) => {
    const { agent, add } = await start({}, { canDelete: false });
    const stock = left('2026-12-10', 3);
    const id = await add({ stocks: [stock] });
    const before = await dump();
    const input = JSON.parse(JSON.stringify(change).replaceAll('ID', stock.id)) as object;
    const { text, isError } = await agent.result('update_product', { id, version: 1, ...input });
    expect([text, isError]).toEqual([expect.stringContaining(message), true]);
    expect(await dump()).toBe(before);
  });
});

describe('許可・保管庫・回数', () => {
  it('共有の保管庫に書くと、全員に知らせる。自分だけの保管庫からは見えない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { kind: 'supply', name: NAME });
    for (const target of [{ id }, { name: NAME }]) {
      const { text } = await agent.result('record_stock', { ...target, quantity: 2 });
      expect(text).toMatch(/この ID の製品はありません|この名前の消耗品は/);
    }
    const input = { vault, name: NAME, quantity: 2 };
    expect((await agent.read<Answer>('record_stock', input)).recorded).toBe(true);
    // 送り直しでは、知らせない
    await agent.read<Answer>('record_stock', input);
    expect(await openShared(owner, id)).toMatchObject({ stocks: [{ on: TODAY, quantity: 2 }] });
    expect((await noticesOf(owner)).filter(({ kind }) => kind === 'agent-edited')).toMatchObject([
      { name: NAME },
    ]);
  });

  it('「見るだけ」の人のトークンでは、書けない', async () => {
    const { owner, vault, agent } = await setUpShared({ role: 'view' });
    const id = await addShared(owner, { kind: 'supply', name: NAME });
    const { text } = await agent.result('record_stock', { vault, id, quantity: 1 });
    expect(text).toContain('view_only');
    expect((await openShared(owner, id)).stocks).toBeUndefined();
  });

  it('「足す・直す」の回数で数え、書く行は update_product と同じ。同じ量なら、呼んだ 1 行だけ', async () => {
    const { server, agent, add, count } = await start({ AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '3' });
    const id = await add();
    const metered = meteredD1(server.env.DB);
    (server.env as { DB: D1Database }).DB = metered.DB;
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = metered.written();
      await action();
      return metered.written() - before;
    };
    await count({ id, quantity: 9 });
    const updating = await rowsOf(() =>
      agent.read('update_product', { id, version: 2, note: 'a' }),
    );
    expect(await rowsOf(() => count({ id, quantity: 8 }))).toBe(updating);
    expect(await rowsOf(() => count({ id, quantity: 8 }))).toBe(1);
    const { text } = await agent.result('record_stock', { id, quantity: 7 });
    expect(text).toContain('足したり直したりできる回数');
  });
});
