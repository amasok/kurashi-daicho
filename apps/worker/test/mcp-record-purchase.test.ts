// 買った記録を足す道具 (docs/stage-4.md の「買った記録を足す」)。中身は架空のもの
import type { Purchase } from '@torisetsu/domain/library';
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
interface Recorded {
  readonly recorded: boolean;
  readonly created?: boolean;
  readonly product: { readonly id: string; readonly name: string; readonly outlook?: object };
  readonly purchase: Purchase;
  readonly priceRise?: object;
  readonly candidates: { readonly id: string }[];
  readonly duplicates: Purchase[];
  readonly message: string;
  readonly cursor?: string;
}

async function start(overrides?: Parameters<typeof setUp>[0]) {
  const made = await setUp(overrides);
  const { agent, account, library } = made;
  const add = (name: string, fields: object = {}) =>
    addProduct(library, account, { kind: 'supply', name, ...fields });
  const record = (input: object) => agent.read<Recorded>('record_purchase', input);
  const purchasesOf = async (id: string) => (await openRecord(account, id)).purchases ?? [];
  return { ...made, add, record, purchasesOf };
}
const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('記録する', () => {
  it('同じ名前が 1 つだけなら、今日の日付と標準の量で記録し、印を付ける', async () => {
    const { account, add, record } = await start();
    const id = await add('架空の洗剤', { standard: { quantity: 1.5, unit: 'kg' } });
    await add('架空の洗剤 詰め替え');
    await add('架空の洗剤', { kind: undefined });
    const found = await record({ name: '架空の 洗剤', price: 1280 });
    expect(found).toMatchObject({
      ...{ recorded: true, created: false },
      product: { id, version: 2, outlook: { status: 'too-few', needed: 1 } },
      purchase: { on: TODAY, price: 1280, quantity: 1.5, unit: 'kg' },
    });
    const saved = await openRecord(account, id);
    expect(saved.purchases).toEqual([found.purchase]);
    expect(saved.agent).toMatchObject({
      action: 'edited',
      unchecked: [`purchase:${found.purchase.id}`],
    });
  });

  it('ID でも呼び名でも指せ、量・単位・店・メモを入れられる。目安と値上がりも返す', async () => {
    const { add, record } = await start();
    const id = await add('架空の洗剤', { nickname: '洗濯用' });
    const rest = { quantity: 2, unit: '袋', shop: '架空の店', note: '特売' };
    await record({ id, price: 1000, on: '2026-10-01', ...rest });
    await record({ name: '洗濯用', price: 1000, on: '2026-11-01', ...rest });
    const last = await record({ id, price: 1300, on: '2026-12-01', ...rest });
    expect(last.purchase).toEqual({
      ...{ id: last.purchase.id, on: '2026-12-01', price: 1300 },
      ...rest,
    });
    expect(last.product.outlook).toEqual({ status: 'soon', dueOn: '2027-01-01' });
    expect(last.priceRise).toEqual({ latest: 650, usual: 500, percent: 30 });
  });

  it('日本の今日で決め、先の日付は断る', async () => {
    const { server, add, agent, record } = await start();
    const id = await add('架空の洗剤');
    server.time = Date.UTC(2026, 11, 26, 15, 0, 0);
    const refused = await agent.result('record_purchase', { id, price: 1, on: '2026-12-28' });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('先の日付')]);
    expect((await record({ id, price: 1 })).purchase.on).toBe('2026-12-27');
  });

  it('100 個あれば、いちばん古いものを外し、印も増え続けない。もっと古い日は断る', async () => {
    const { server, browser, account, add } = await start();
    const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
    const purchases = Array.from({ length: 100 }, (_, index) => ({
      ...{ id: crypto.randomUUID(), on: index === 0 ? '2026-01-01' : '2026-02-01', price: 1 },
    }));
    const id = await add('架空の洗剤', { purchases });
    const old = await agent.result('record_purchase', { id, price: 5, on: '2025-12-31' });
    expect([old.isError, old.text]).toEqual([true, expect.stringContaining('古い日')]);
    const { purchase } = await agent.read<Recorded>('record_purchase', { id, price: 5 });
    const saved = await openRecord(account, id);
    expect(saved.purchases).toHaveLength(100);
    expect(saved.purchases?.some(({ on }) => on === '2026-01-01')).toBe(false);
    expect(saved.agent?.unchecked).toEqual([`purchase:${purchase.id}`]);
  });

  it('印を付けて暗号にした後の大きさで断り、いまの記録を変えない', async () => {
    const { add, agent, purchasesOf } = await start();
    // 記録の計算だけなら収まり、印の分で超える大きさにする
    const note = 'x'.repeat(2000);
    const fill = (length: number) => ({ note, future: 'y'.repeat(length) });
    let refusedAt: string | undefined;
    for (const length of [29_250, 29_300, 29_350, 29_400]) {
      const id = await add(`架空の洗剤 ${String(length)}`, fill(length));
      const { text, isError } = await agent.result('record_purchase', { id, price: 1 });
      if (!isError) continue;
      refusedAt = text;
      expect(await purchasesOf(id)).toEqual([]);
    }
    expect(refusedAt).toContain('内容が多すぎます');
  });
});

describe('書かずに返す', () => {
  it('似たものだけか、同じ名前が複数なら、候補を返す', async () => {
    const { add, record } = await start();
    const similar = await add('架空の洗剤 詰め替え');
    const before = await dump();
    const found = await record({ name: '架空の洗剤', price: 1, createIfMissing: true });
    expect([found.recorded, found.candidates.map(({ id }) => id)]).toEqual([false, [similar]]);
    expect(await dump()).toBe(before);
    const same = [await add('架空の洗剤'), await add('架空の別名', { nickname: '架空の洗剤' })];
    const both = await record({ name: '架空の洗剤', price: 1, createIfMissing: true });
    expect([both.recorded, both.candidates.map(({ id }) => id)]).toEqual([false, same]);
  });

  it('なければ「ない」と返し、印を付けると、登録と 1 回目の記録を 1 回で書く', async () => {
    const { account, record } = await start();
    const input = { name: '架空の電池', price: 800, quantity: 20, unit: '本' };
    const missing = await record(input);
    expect([missing.recorded, missing.message]).toEqual([
      false,
      expect.stringContaining('createIfMissing'),
    ]);
    expect(await dump()).toBe('[]');
    const made = await record({ ...input, createIfMissing: true });
    expect(made).toMatchObject({ recorded: true, created: true, product: { version: 1 } });
    const saved = await openRecord(account, made.product.id);
    expect(saved).toMatchObject({
      ...{ kind: 'supply', name: '架空の電池', standard: { quantity: 20, unit: '本' } },
      purchases: [{ on: TODAY, price: 800, quantity: 20, unit: '本' }],
    });
    expect(saved.agent?.unchecked).toEqual(['name', 'standard', `purchase:${made.purchase.id}`]);
    // 応答が届かずに送り直しても、増えない
    const again = await record({ ...input, createIfMissing: true });
    expect([again.recorded, again.duplicates]).toEqual([false, [made.purchase]]);
    expect(await openRecord(account, made.product.id)).toEqual(saved);
  });

  it('同じ日・同じ金額なら返し、確かめた印を付けた送り直しでも、2 つは増えない', async () => {
    const { add, record, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    const first = await record({ id, price: 1280 });
    const again = await record({ id, price: 1280 });
    expect([again.recorded, again.duplicates]).toEqual([false, [first.purchase]]);
    const confirmed = { id, price: 1280, notDuplicateOf: [first.purchase.id] };
    expect((await record(confirmed)).recorded).toBe(true);
    expect((await record(confirmed)).recorded).toBe(false);
    expect(await purchasesOf(id)).toHaveLength(2);
    expect((await record({ id, price: 1281 })).recorded).toBe(true);
    expect((await record({ id, price: 1280, on: '2026-12-25' })).recorded).toBe(true);
  });

  it('日付を省いた呼び出しは、日付が変わってすぐに送り直しても増えない', async () => {
    const { server, add, record } = await start();
    const id = await add('架空の洗剤');
    server.time = Date.UTC(2026, 11, 26, 14, 59, 0);
    await record({ id, price: 1280 });
    server.time += 2 * 60_000;
    expect((await record({ id, price: 1280 })).recorded).toBe(false);
    server.time += HOUR;
    expect((await record({ id, price: 1280 })).recorded).toBe(true);
  });

  it('読めない記録があれば、記録できたときも、その数を伝える', async () => {
    const { account, library, add, record } = await start();
    const broken = crypto.randomUUID();
    await library.write(broken, 0, { record: await sealProduct(account, broken, 'x') });
    await add('架空の洗剤');
    const found = await record({ name: '架空の洗剤', price: 1 });
    expect(found).toMatchObject({ recorded: true, unreadable: 1 });
  });

  it('消耗品でないもの・ないもの・引数の間違いは、直し方を返す', async () => {
    const { add, agent } = await start();
    const id = await add('架空の加湿器', { kind: undefined });
    for (const [input, message] of [
      [{ id, price: 1 }, '消耗品 (kind が supply) ではない'],
      [{ id: crypto.randomUUID(), price: 1 }, 'この ID の製品はありません'],
      [{ price: 1 }, 'id か name の、どちらか片方'],
      [{ id, name: 'a', price: 1 }, 'id か name の、どちらか片方'],
      [{ id, price: 1, createIfMissing: true }, 'name と一緒に'],
      [{ id, price: 1, unit: 'kg' }, 'unit は quantity と一緒に'],
      [{ id }, 'price は'],
      [{ id, price: 1, shop: 'あ'.repeat(41) }, 'shop は 1 文字以上 40 文字まで'],
    ] as const) {
      const { text, isError } = await agent.result('record_purchase', input);
      expect([text, isError]).toEqual([expect.stringContaining(message), true]);
    }
  });
});

describe('重なり', () => {
  it('同時に同じ記録を足しても、1 つだけ残る', async () => {
    const { add, record, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    const both = await Promise.all([record({ id, price: 1 }), record({ id, price: 1 })]);
    expect(both.map(({ recorded }) => recorded).sort()).toEqual([false, true]);
    expect(await purchasesOf(id)).toHaveLength(1);
  });

  it('同時に同じものを登録しても、1 つだけ残る', async () => {
    const { record } = await start();
    const input = { name: '架空の電池', price: 1, createIfMissing: true };
    const both = await Promise.all([record(input), record(input)]);
    expect(both.map(({ recorded }) => recorded).sort()).toEqual([false, true]);
    expect(await env.DB.prepare('SELECT count(*) AS n FROM products').first('n')).toBe(1);
  });

  it('読んだ後に、ほかの記録が足されていれば、読み直して両方を残す', async () => {
    const { server, account, library, add, record, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    const other = { id: crypto.randomUUID(), on: '2026-12-01', price: 5 };
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const fields = { kind: 'supply', name: '架空の洗剤', purchases: [other] };
      await library.write(id, 1, { record: await sealProduct(account, id, newProduct(fields), 2) });
    });
    const { purchase } = await record({ name: '架空の洗剤', price: 1 });
    expect(await purchasesOf(id)).toEqual([other, purchase]);
  });
});

describe('1 回で読めない保管庫', () => {
  it('最後まで探してから決め、前の回で見つけたものに記録する', async () => {
    const { add, record, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    await add('架空の洗剤 詰め替え');
    for (let count = 1; count < AGENT_PAGE.products; count += 1)
      await add(`別のもの ${String(count)}`);
    const input = { name: '架空の洗剤', price: 1 };
    const first = await record(input);
    expect([first.recorded, first.candidates.map((each) => each.id)[0]]).toEqual([false, id]);
    expect(await purchasesOf(id)).toEqual([]);
    expect((await record({ ...input, cursor: first.cursor })).recorded).toBe(true);
    expect(await purchasesOf(id)).toHaveLength(1);
  });

  it('前の回にだけ似たものがあっても、登録しない。引数を変えた cursor は断る', async () => {
    const { add, agent, record } = await start();
    await add('架空の洗剤 詰め替え');
    for (let count = 0; count < AGENT_PAGE.products; count += 1)
      await add(`別のもの ${String(count)}`);
    const input = { name: '架空の洗剤', price: 1, createIfMissing: true };
    const { cursor } = await record(input);
    const { recorded, message } = await record({ ...input, cursor });
    expect([recorded, message]).toEqual([false, expect.stringContaining('1 つに決まりません')]);
    const changed = await agent.result('record_purchase', { ...input, price: 2, cursor });
    expect(changed.text).toContain('この cursor は使えません');
  });
});

describe('権限と回数', () => {
  it('共有の保管庫に記録すると、全員に知らせる。ほかの保管庫の候補は出ない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { kind: 'supply', name: '架空の洗剤' });
    const input = { name: '架空の洗剤', price: 1 };
    const alone = await agent.read<Recorded>('record_purchase', input);
    expect([alone.recorded, JSON.stringify(alone).includes(id)]).toEqual([false, false]);
    const found = await agent.read<Recorded>('record_purchase', { vault, ...input });
    expect(found.recorded).toBe(true);
    expect(await openShared(owner, id)).toMatchObject({ purchases: [{ price: 1 }] });
    expect((await noticesOf(owner)).filter(({ kind }) => kind === 'agent-edited')).toMatchObject([
      { name: '架空の洗剤' },
    ]);
  });

  it('「見るだけ」の人のトークンでは、書けない', async () => {
    const { owner, vault, agent } = await setUpShared({ role: 'view' });
    const id = await addShared(owner, { kind: 'supply', name: '架空の洗剤' });
    const refused = await agent.result('record_purchase', { vault, id, price: 1 });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('view_only')]);
  });

  it('「足す・直す」の 1 日の回数で数え、行の数も update_product と同じ', async () => {
    const { server, agent, add, record } = await start({ AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '3' });
    const id = await add('架空の洗剤');
    const metered = meteredD1(server.env.DB);
    (server.env as { DB: D1Database }).DB = metered.DB;
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = metered.written();
      await action();
      return metered.written() - before;
    };
    // その日の 1 行目を書く分をそろえる
    await record({ id, price: 1 });
    const updating = await rowsOf(() =>
      agent.read('update_product', { id, version: 2, note: 'a' }),
    );
    expect(await rowsOf(() => record({ id, price: 2 }))).toBe(updating);
    const { text } = await agent.result('record_purchase', { id, price: 3 });
    expect(text).toContain('足したり直したりできる回数');
    // 断るときは、道具を呼んだ 1 行だけ
    expect(await rowsOf(() => record({ id, price: 2 }))).toBe(1);
    expect(await rowsOf(() => agent.result('record_purchase', { id }))).toBe(0);
  });
});
