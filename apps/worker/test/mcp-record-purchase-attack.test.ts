// 買った記録を足す道具を、壊しにいくテスト (docs/stage-4.md の「買った記録を足す」)。中身は架空のもの
import type { Purchase } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { addShared, openShared, setUpShared } from './support/agent-shared.ts';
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

interface Recorded {
  readonly recorded: boolean;
  readonly created?: boolean;
  readonly product: { readonly id: string; readonly name: string };
  readonly purchase: Purchase;
  readonly candidates: { readonly id: string }[];
  readonly duplicates: Purchase[];
  readonly unreadable?: number;
  readonly message: string;
  readonly cursor?: string;
}

/** 「削除」の許可もあるトークン */
async function deleter({ server, browser, account }: Awaited<ReturnType<typeof setUp>>) {
  const made = await connect(browser, account, { canAdd: true, canDelete: true });
  return new Agent(server, made.text);
}

async function start(overrides?: Parameters<typeof setUp>[0]) {
  const made = await setUp(overrides);
  const { agent, account, library } = made;
  const add = (name: string, fields: object = {}) =>
    addProduct(library, account, { kind: 'supply', name, ...fields });
  const record = (input: object) => agent.read<Recorded>('record_purchase', input);
  const purchasesOf = async (id: string) => (await openRecord(account, id)).purchases ?? [];
  const rewrite = async (id: string, version: number, fields: object) =>
    library.write(id, version, {
      record: await sealProduct(account, id, newProduct(fields), version + 1),
    });
  return { ...made, add, record, purchasesOf, rewrite };
}

const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);
const productCount = () => env.DB.prepare('SELECT count(*) AS n FROM products').first('n');

/** 断られても、そのまま中身を見る */
async function attempt(agent: Agent, input: object) {
  const { text, isError } = await agent.result('record_purchase', input);
  return isError
    ? { recorded: false, text }
    : { ...(JSON.parse(text.slice(text.indexOf('\n') + 1)) as Recorded), text };
}

const fillVault = async (add: (name: string) => Promise<string>, count: number) => {
  for (let index = 0; index < count; index += 1) await add(`別のもの ${String(index)}`);
};

afterEach(() => vi.restoreAllMocks());

describe('二重の記録', () => {
  it('同時に何度呼んでも、登録は 1 つ、記録も 1 つ', async () => {
    const { agent, account } = await start();
    const input = { name: '架空の電池', price: 800, createIfMissing: true };
    const all = await Promise.all(Array.from({ length: 6 }, () => attempt(agent, input)));
    expect(all.filter(({ recorded }) => recorded)).toHaveLength(1);
    expect(await productCount()).toBe(1);
    const id = await env.DB.prepare('SELECT id FROM products').first<string>('id');
    expect((await openRecord(account, id ?? '')).purchases).toHaveLength(1);
  });

  it('同時に違う金額を足すと、記録できたと答えた分だけが残る', async () => {
    const { agent, add, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    const prices = [1, 2, 3, 4, 5];
    const all = await Promise.all(prices.map((price) => attempt(agent, { id, price })));
    const done = prices.filter((_, index) => all[index]?.recorded);
    expect((await purchasesOf(id)).map(({ price }) => price).sort()).toEqual(done);
    for (const each of all.filter(({ recorded }) => !recorded)) {
      expect(each.text).toContain('まだ記録していません');
    }
  });

  it('notDuplicateOf が一部だけなら、書かずに、すべてを返す', async () => {
    const { add, record, purchasesOf } = await start();
    const id = await add('架空の洗剤');
    const first = await record({ id, price: 1 });
    const second = await record({ id, price: 1, notDuplicateOf: [first.purchase.id] });
    for (const known of [[first.purchase.id], [second.purchase.id], [crypto.randomUUID()]]) {
      const found = await record({ id, price: 1, notDuplicateOf: known });
      expect([found.recorded, found.duplicates]).toEqual([
        false,
        [first.purchase, second.purchase],
      ]);
    }
    expect(await purchasesOf(id)).toHaveLength(2);
  });

  it('月末と年の境目: 日本の 0 時をまたぐ送り直しでは、登録も記録も増えない', async () => {
    const { server, record, account } = await start();
    const input = { name: '架空の電池', price: 800, createIfMissing: true };
    server.time = Date.UTC(2026, 11, 31, 14, 59, 59);
    const made = await record(input);
    expect(made.purchase.on).toBe('2026-12-31');
    server.time = Date.UTC(2026, 11, 31, 15, 0, 0);
    const again = await record(input);
    expect([again.recorded, again.duplicates]).toEqual([false, [made.purchase]]);
    // 日付を言った送り直しも、同じ日なら増えない
    expect((await record({ ...input, on: '2026-12-31' })).recorded).toBe(false);
    expect((await openRecord(account, made.product.id)).purchases).toHaveLength(1);
    // 次の日の買い物は、そのまま入る
    expect((await record({ ...input, on: '2027-01-01' })).recorded).toBe(true);
  });

  it('先の日付は、日本の 0 時の前だけ断る。暦にない日も断る', async () => {
    const { server, agent, add } = await start();
    const id = await add('架空の洗剤');
    const input = { id, price: 1, on: '2027-01-01' };
    server.time = Date.UTC(2026, 11, 31, 14, 59, 59);
    expect((await attempt(agent, input)).recorded).toBe(false);
    server.time += 1000;
    expect((await attempt(agent, input)).recorded).toBe(true);
    for (const on of ['2026-02-29', '2026-13-01', '2026-1-1', ' 2026-01-01', '']) {
      expect((await attempt(agent, { id, price: 1, on })).text).toContain('暦にある日');
    }
  });

  it('続きのある保管庫で、最後の呼び出しを送り直しても、増えない', async () => {
    const { add, record, purchasesOf, account } = await start();
    const id = await add('架空の洗剤');
    await fillVault(add, AGENT_PAGE.products);
    const input = { name: '架空の洗剤', price: 1 };
    const { cursor } = await record(input);
    expect((await record({ ...input, cursor })).recorded).toBe(true);
    expect((await record({ ...input, cursor })).recorded).toBe(false);
    expect(await purchasesOf(id)).toHaveLength(1);

    const fresh = { name: '架空の電池', price: 2, createIfMissing: true };
    const first = await record(fresh);
    const made = await record({ ...fresh, cursor: first.cursor });
    expect(made.created).toBe(true);
    const again = await record({ ...fresh, cursor: first.cursor });
    expect([again.recorded, again.duplicates]).toEqual([false, [made.purchase]]);
    expect((await openRecord(account, made.product.id)).purchases).toHaveLength(1);
  });
});

describe('書く直前の割り込み', () => {
  async function interrupted(fields: object) {
    const made = await start();
    const { server, add, rewrite } = made;
    const id = await add('架空の洗剤');
    beforeWrite({ server }, async (count) => {
      if (count === 1) await rewrite(id, 1, { kind: 'supply', name: '架空の洗剤', ...fields });
    });
    return { ...made, id };
  }

  it('同じ日・同じ金額が足されたら、確かめ直して書かない', async () => {
    const other = { id: crypto.randomUUID(), on: TODAY, price: 1 };
    const { record, purchasesOf, id } = await interrupted({ purchases: [other] });
    const found = await record({ id, price: 1 });
    expect([found.recorded, found.duplicates]).toEqual([false, [other]]);
    expect(await purchasesOf(id)).toEqual([other]);
  });

  it('名前で指したものの名前が変わったら、書かない', async () => {
    const { agent, purchasesOf, id } = await interrupted({ name: '架空の柔軟剤' });
    expect((await attempt(agent, { name: '架空の洗剤', price: 1 })).recorded).toBe(false);
    expect(await purchasesOf(id)).toEqual([]);
  });
});

describe('保管庫と「人」', () => {
  it('「人」は、名前・ID・候補・件数のどこからも分からない', async () => {
    const { agent, add, record, account } = await start();
    const person = await add('架空の洗剤', { kind: 'person', purchases: [] });
    const like = await add('架空の洗剤の人', { kind: 'person' });
    const broken = await add('壊れた人', { kind: 'person', warranties: 1 });
    const before = await dump();
    const missing = await record({ name: '架空の洗剤', price: 1 });
    expect(missing).toMatchObject({ recorded: false });
    expect(missing.unreadable).toBeUndefined();
    const text = JSON.stringify(missing);
    expect([person, like, broken].some((id) => text.includes(id))).toBe(false);
    const absent = await attempt(agent, { id: crypto.randomUUID(), price: 1 });
    for (const id of [person, like, broken]) {
      expect((await attempt(agent, { id, price: 1 })).text).toBe(absent.text);
    }
    expect(await dump()).toBe(before);
    const made = await record({ name: '架空の洗剤', price: 1, createIfMissing: true });
    expect(made.created).toBe(true);
    expect((await openRecord(account, person)).purchases ?? []).toEqual([]);
  });

  it('消したものには記録せず、同じ名前で新しく登録できる', async () => {
    const made = await start();
    const { agent, add, record } = made;
    const id = await add('架空の洗剤');
    await (await deleter(made)).read('delete_product', { id, version: 1, name: '架空の洗剤' });
    expect((await attempt(agent, { id, price: 1 })).text).toContain('この ID の製品はありません');
    expect((await record({ name: '架空の洗剤', price: 1 })).recorded).toBe(false);
    const added = await record({ name: '架空の洗剤', price: 1, createIfMissing: true });
    expect([added.created, added.product.id === id]).toEqual([true, false]);
  });

  it('新しい形の記録と壊れた記録には、書かない', async () => {
    const { agent, add, record } = await start();
    const newer = await add('架空の洗剤', { format: 2 });
    const broken = await add('架空の電池', { warranties: 1 });
    const before = await dump();
    for (const input of [
      { id: newer, price: 1 },
      { id: broken, price: 1 },
      { name: '架空の洗剤', price: 1, createIfMissing: true },
    ]) {
      expect((await attempt(agent, input)).text).toContain('ここでは読めません');
    }
    expect((await record({ name: '架空の電池', price: 1 })).unreadable).toBe(1);
    expect(await dump()).toBe(before);
  });

  it('共有と自分だけの保管庫をまたいで、ID も cursor も使えない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const shared = await addShared(owner, { kind: 'supply', name: '架空の洗剤' });
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await addShared(owner, { kind: 'supply', name: `別のもの ${String(index)}` });
    }
    const input = { name: '架空の洗剤', price: 1 };
    const first = await agent.read<Recorded>('record_purchase', { vault, ...input });
    expect(first.cursor).toBeDefined();
    const elsewhere = await attempt(agent, { ...input, cursor: first.cursor });
    expect(elsewhere.text).toContain('この cursor は使えません');
    expect(elsewhere.text).not.toContain(shared);
    const byId = await attempt(agent, { id: shared, price: 1 });
    expect(byId.text).toContain('この ID の製品はありません');
    const unknown = await attempt(agent, { vault: crypto.randomUUID(), ...input });
    expect(unknown.recorded).toBe(false);
    expect((await openShared(owner, shared)).purchases).toBeUndefined();
  });

  it('ほかのトークン・ほかの道具の cursor は使えない', async () => {
    const { server, browser, account, agent, add, record } = await start();
    await add('架空の洗剤');
    await fillVault(add, AGENT_PAGE.products);
    const input = { name: '架空の洗剤', price: 1 };
    const { cursor } = await record(input);
    const other = new Agent(server, (await connect(browser, account, { canAdd: true })).text);
    expect((await attempt(other, { ...input, cursor })).text).toContain('この cursor は使えません');
    const found = await agent.read<{ cursor: string }>('find_products', {});
    for (const wrong of [found.cursor, 'x', `${cursor ?? ''}A`, '__proto__']) {
      expect((await attempt(agent, { ...input, cursor: wrong })).text).toContain(
        'この cursor は使えません',
      );
    }
    expect((await attempt(agent, { ...input, cursor: 'x'.repeat(401) })).recorded).toBe(false);
  });
});

describe('信用できない文字列', () => {
  it('見えない文字・制御文字・向きを変える文字は、残さない', async () => {
    const { record, account } = await start();
    const dirty = (text: string) => `${text}\u200b\u202e\u0000\n\u{e0041}末`;
    const made = await record({
      ...{ price: 1, quantity: 1, createIfMissing: true },
      ...{ name: dirty('架空の洗剤'), unit: dirty('本'), shop: dirty('店'), note: dirty('メモ') },
    });
    const saved = await openRecord(account, made.product.id);
    const { unit, shop, note } = saved.purchases?.[0] ?? {};
    const text = [saved.name, saved.standard?.unit, unit, shop, note];
    expect(text.join('|')).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(saved.purchases?.[0]?.shop).toMatch(/^店.*末$/);
  });

  it('画面から入った見えない文字は、重なりと候補の答えに出さない', async () => {
    const { agent, add } = await start();
    const hidden = '\u{e0041}\u200b\u202e';
    const purchase = { id: crypto.randomUUID(), on: TODAY, price: 1 };
    const id = await add(`架空の洗剤${hidden}`, {
      purchases: [{ ...purchase, shop: `店${hidden}`, note: `メモ${hidden}\u0007` }],
    });
    for (const input of [
      { id, price: 1 },
      { name: '架空の洗', price: 1 },
    ]) {
      const { text } = await agent.result('record_purchase', input);
      expect(text).not.toMatch(/[\u{e0041}\u200b\u202e]|\\u0007/u);
    }
  });

  it('片割れのサロゲート・空・見えない文字だけは断り、値を返さない', async () => {
    const { agent, add } = await start();
    const id = await add('架空の洗剤');
    const before = await dump();
    for (const bad of ['\ud800', 'a\udc00', '', '  ', '\u200b\u2800', 'あ'.repeat(101)]) {
      for (const field of ['name', 'shop', 'note', 'unit'] as const) {
        const target = field === 'name' ? {} : { id };
        const { text, recorded } = await attempt(agent, {
          ...target,
          ...{ price: 1, quantity: 1, createIfMissing: field === 'name' },
          [field]: bad,
        });
        expect([field, bad, recorded]).toEqual([field, bad, false]);
        expect(text).toContain('引数が違います');
        if (bad.trim().length > 1) expect(text).not.toContain(bad);
      }
    }
    expect(await dump()).toBe(before);
  });

  it('数の境目: 外の値は断り、端の値は通す', async () => {
    const { agent, add } = await start();
    const id = await add('架空の洗剤');
    for (const bad of [
      ...[{ price: -1 }, { price: 1.5 }, { price: '1' }, { price: null }, { price: 1e308 }],
      ...[
        { price: 1, quantity: 0 },
        { price: 1, quantity: 0.0009 },
      ],
      ...[{ price: 1, quantity: 1_000_000 }],
      { price: 1, notDuplicateOf: Array.from({ length: 101 }, () => crypto.randomUUID()) },
    ]) {
      expect((await attempt(agent, { id, ...bad })).recorded).toBe(false);
    }
    expect((await attempt(agent, { id, price: 0, quantity: 0.001 })).recorded).toBe(true);
    expect((await attempt(agent, { id, price: 1, quantity: 999_999 })).recorded).toBe(true);
  });

  it('`__proto__` は、名前でも引数の名前でも、ただの文字として扱う', async () => {
    const { server, made, agent, record, account } = await start();
    const found = await record({
      ...{ name: '__proto__', price: 1, shop: 'constructor', createIfMissing: true },
    });
    expect((await openRecord(account, found.product.id)).name).toBe('__proto__');
    expect((await record({ name: 'constructor', price: 1 })).recorded).toBe(false);
    const response = await new Agent(server, made.text).send(
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"record_purchase","arguments":{"__proto__":{"createIfMissing":true},"name":"架空の電池","price":1}}}`,
    );
    expect(response.status).toBe(200);
    expect((await record({ name: '架空の電池', price: 1 })).recorded).toBe(false);
    expect(({} as Record<string, unknown>).createIfMissing).toBeUndefined();
    expect((await attempt(agent, { name: '架空の電池', price: 1 })).recorded).toBe(false);
  });

  it('断る答えとログに、金額・店・名前・メモを出さない', async () => {
    const { agent, add } = await start();
    const secrets = ['架空の秘密の名前', '架空の秘密の店', '架空の秘密のメモ', '7654321'];
    const [name = '', shop = '', note = ''] = secrets;
    const other = await add('架空の加湿器', { kind: undefined });
    const big = await add(name, { future: 'y'.repeat(31_700) });
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const rest = { price: 7_654_321, shop, note };
    const answers = [];
    for (const input of [
      { id: other, ...rest },
      { id: big, ...rest },
      { id: crypto.randomUUID(), ...rest },
      { name, ...rest, on: '2999-01-01' },
      { name, ...rest, unit: shop },
      { name, ...rest, [name]: note },
      { name: '架空のないもの', ...rest },
      { name, ...rest, cursor: 'x' },
    ]) {
      answers.push((await attempt(agent, input)).text);
    }
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    for (const secret of secrets) {
      expect(answers.join('\n')).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
  });
});

describe('続きのある保管庫', () => {
  const input = { name: '架空の洗剤', price: 1 };

  async function paged() {
    const made = await start();
    const id = await made.add('架空の洗剤');
    await fillVault(made.add, AGENT_PAGE.products);
    const { cursor } = await made.record(input);
    return { ...made, id, cursor };
  }

  it('間にメモが変われば、いまの中身を残して記録する', async () => {
    const { id, cursor, rewrite, record, account } = await paged();
    await rewrite(id, 1, { kind: 'supply', name: '架空の洗剤', note: '後から' });
    expect((await record({ ...input, cursor })).recorded).toBe(true);
    const saved = await openRecord(account, id);
    expect([saved.note, saved.purchases?.length]).toEqual(['後から', 1]);
  });

  it('間に同じ名前が増えれば、書かずに選ばせる', async () => {
    const { cursor, add, record } = await paged();
    const added = await add('架空の洗剤');
    const before = await dump();
    const found = await record({ ...input, cursor });
    expect([found.recorded, found.candidates.map(({ id }) => id)]).toEqual([false, [added]]);
    expect(await dump()).toBe(before);
  });

  it('間に名前が変われば、cursor を外して呼び直すように返す', async () => {
    const { id, cursor, rewrite, agent } = await paged();
    await rewrite(id, 1, { kind: 'supply', name: '架空の柔軟剤' });
    const before = await dump();
    const { text } = await attempt(agent, { ...input, cursor });
    expect(text).toContain('cursor を外して、はじめから');
    expect(await dump()).toBe(before);
  });

  it('間に消えれば、書かない', async () => {
    const made = await paged();
    const { id, cursor, agent } = made;
    await (await deleter(made)).read('delete_product', { id, version: 1, name: '架空の洗剤' });
    const before = await dump();
    expect((await attempt(agent, { ...input, cursor })).recorded).toBe(false);
    expect(await dump()).toBe(before);
  });

  it('前の回にだけ似たものがあれば、最後の回でも登録しない', async () => {
    const { add, record } = await start();
    await add('架空の洗剤 詰め替え');
    await fillVault(add, AGENT_PAGE.products);
    const made = { ...input, createIfMissing: true };
    const { cursor } = await record(made);
    const before = await dump();
    expect((await record({ ...made, cursor })).recorded).toBe(false);
    expect(await dump()).toBe(before);
  });

  it('cursor は、引数を 1 つでも変えると使えない', async () => {
    const { cursor, agent } = await paged();
    for (const change of [
      ...[{ name: '架空の電池' }, { price: 2 }, { on: TODAY }, { quantity: 1 }],
      ...[{ shop: '店' }, { note: 'メモ' }, { createIfMissing: true }],
      { notDuplicateOf: [crypto.randomUUID()] },
    ]) {
      const { text } = await attempt(agent, { ...input, ...change, cursor });
      expect(text).toContain('この cursor は使えません');
    }
  });

  it('大きさで区切れる保管庫でも、最後まで見てから登録する', async () => {
    const { add, record } = await start();
    for (let index = 0; index < 5; index += 1) {
      await add(`別のもの ${String(index)}`, { future: 'y'.repeat(29_000) });
    }
    const id = await add('架空の洗剤');
    const made = { ...input, createIfMissing: true };
    let found = await record(made);
    expect(found.cursor).toBeDefined();
    while (found.cursor !== undefined) found = await record({ ...made, cursor: found.cursor });
    expect([found.recorded, found.created, found.product.id]).toEqual([true, false, id]);
    expect(await productCount()).toBe(6);
  });
});

describe('大きさと 100 個', () => {
  const full = (extra: object = {}) =>
    Array.from({ length: 100 }, (_, index) => ({
      ...{ id: crypto.randomUUID(), on: index === 0 ? '2026-01-01' : '2026-02-01', price: 1 },
      ...extra,
    }));

  it('いっぱいで大きすぎるときは、古いものも外さない', async () => {
    const made = await start();
    const [{ add }, agent] = [made, await deleter(made)];
    const fields = { purchases: full({ shop: 'あ'.repeat(40) }) };
    // 上限まで、あと少しにする
    const json = JSON.stringify(newProduct({ kind: 'supply', name: '架空の洗剤', ...fields }));
    const spare = 31 * 1024 - 29 - new TextEncoder().encode(json).length - 100;
    const id = await add('架空の洗剤', { ...fields, future: 'y'.repeat(spare) });
    const before = await dump();
    const found = await attempt(agent, {
      ...{ id, price: 10 },
      note: 'あ'.repeat(100),
      shop: 'あ'.repeat(40),
    });
    expect(found.text).toContain('内容が多すぎます');
    expect(await dump()).toBe(before);
  });

  it('どの大きさから足しても、書いた暗号文は上限を超えない', async () => {
    const { add, agent } = await start();
    const results = new Set<boolean>();
    for (let spare = 500; spare >= 0; spare -= 50) {
      const fields = { future: 'y'.repeat(31 * 1024 - 200 - spare) };
      const id = await add(`架空の洗剤 ${String(spare)}`, fields);
      results.add((await attempt(agent, { id, price: 1 })).recorded);
      const length = await env.DB.prepare('SELECT length(record) AS n FROM products WHERE id = ?')
        .bind(id)
        .first<number>('n');
      expect(length).toBeLessThanOrEqual(Math.ceil((31 * 1024 * 4) / 3));
    }
    expect(results.size).toBe(2);
  });

  it('何度足しても 100 個のままで、印が指すのは残っている記録だけ', async () => {
    const started = await start();
    const [{ add, account }, agent] = [started, await deleter(started)];
    const id = await add('架空の洗剤', { purchases: full() });
    const made = [];
    for (const price of [2, 3, 4]) {
      made.push((await agent.read<Recorded>('record_purchase', { id, price })).purchase.id);
    }
    const saved = await openRecord(account, id);
    expect(saved.purchases).toHaveLength(100);
    expect(saved.agent?.unchecked).toEqual(made.map((each) => `purchase:${each}`));
  });
});

describe('update_product の買った記録', () => {
  const purchase = () => ({
    ...{ id: crypto.randomUUID(), on: '2026-12-01', price: 100, quantity: 1, unit: '本' },
    ...{ shop: '架空の店', note: 'メモ', future: 'のこる' },
  });
  const fields = (one: object) => ({
    standard: { quantity: 1, unit: '本', future: 'のこる' },
    purchases: [one],
    future: 'のこる',
  });

  it('「削除」の許可がなければ、空にも消しもできない', async () => {
    const { server, browser, account, add } = await start();
    const one = purchase();
    const id = await add('架空の洗剤', fields(one));
    const made = await connect(browser, account, { canAdd: true, canDelete: false });
    const agent = new Agent(server, made.text);
    const before = await dump();
    for (const change of [
      { removePurchaseIds: [one.id] },
      { standard: null },
      { standard: { quantity: 1, unit: null } },
      ...['quantity', 'unit', 'shop', 'note'].map((name) => ({
        purchases: [{ id: one.id, [name]: null }],
      })),
    ]) {
      const { text, isError } = await agent.result('update_product', { id, version: 1, ...change });
      expect([text, isError]).toEqual([expect.stringContaining('「削除」の許可'), true]);
    }
    expect(await dump()).toBe(before);
  });

  it('直しても足しても、知らない項目は残る', async () => {
    const made = await start();
    const { add, record, account } = made;
    const one = purchase();
    const id = await add('架空の洗剤', fields(one));
    await (
      await deleter(made)
    ).read('update_product', {
      ...{ id, version: 1, standard: { quantity: 2 } },
      purchases: [{ id: one.id, price: 200, shop: null }],
    });
    await record({ id, price: 5 });
    const saved = await openRecord(account, id);
    const { shop, ...rest } = one;
    expect(shop).toBeDefined();
    expect(saved).toMatchObject({
      future: 'のこる',
      standard: { quantity: 2, unit: '本', future: 'のこる' },
    });
    expect(saved.purchases?.[0]).toEqual({ ...rest, price: 200 });
  });

  it('ない ID・量のない単位・先の日付・消耗品でないものは、まとめて書かない', async () => {
    const { agent, add } = await start();
    const one = { id: crypto.randomUUID(), on: '2026-12-01', price: 100 };
    const id = await add('架空の洗剤', { purchases: [one] });
    const other = await add('架空の加湿器', { kind: undefined });
    const before = await dump();
    const changes = [
      {
        id,
        purchases: [
          { id: one.id, price: 1 },
          { id: crypto.randomUUID(), price: 1 },
        ],
      },
      { id, purchases: [{ id: one.id, unit: '本' }] },
      { id, purchases: [{ id: one.id, on: '2026-12-27' }] },
      { id, purchases: [{ id: one.id, price: 1 }], removePurchaseIds: [one.id] },
      { id: other, removePurchaseIds: [one.id] },
      { id: other, standard: { quantity: 1 } },
    ];
    for (const change of changes) {
      const { isError } = await agent.result('update_product', { version: 1, ...change });
      expect(isError).toBe(true);
    }
    expect(await dump()).toBe(before);
  });
});

describe('書く行の数', () => {
  async function metered() {
    const made = await start();
    const { server } = made;
    const meter = meteredD1(server.env.DB);
    (server.env as { DB: D1Database }).DB = meter.DB;
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = meter.written();
      await action();
      return meter.written() - before;
    };
    return { ...made, rowsOf };
  }

  it('登録と記録を一緒に行うのは、add_product と同じ', async () => {
    const { agent, record, rowsOf } = await metered();
    // その日の 1 行目を書く分をそろえる
    await agent.read('add_product', { kind: 'supply', name: '架空の石けん' });
    const adding = await rowsOf(() =>
      agent.read('add_product', { kind: 'supply', name: '架空の電池' }),
    );
    const creating = await rowsOf(() =>
      record({ name: '架空の洗剤', price: 1, createIfMissing: true }),
    );
    expect(creating).toBe(adding);
  });

  it('書かずに返すときは、道具を呼んだ 1 行だけ', async () => {
    const { agent, add, record, rowsOf } = await metered();
    const id = await add('架空の洗剤');
    const newer = await add('架空の電池', { format: 2 });
    const other = await add('架空の加湿器', { kind: undefined });
    await add('架空の石けん 詰め替え');
    await record({ id, price: 1 });
    for (const input of [
      { id, price: 1 },
      { name: '架空の洗剤', price: 1 },
      { name: '架空のないもの', price: 1 },
      { name: '架空の石けん', price: 1, createIfMissing: true },
      { id: newer, price: 1 },
      { id: other, price: 1 },
      { id: crypto.randomUUID(), price: 1 },
      { name: '架空の洗剤', price: 1, cursor: 'x' },
    ]) {
      expect([input, await rowsOf(() => agent.result('record_purchase', input))]).toEqual([
        input,
        1,
      ]);
    }
  });
});
