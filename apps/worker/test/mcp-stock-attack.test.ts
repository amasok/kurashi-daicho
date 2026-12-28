// 家にある量と、金額のない記録の道具を壊しにいくテスト (docs/supplies.md の「S-4c で足すもの」)。中身は架空のもの
import type { Purchase, Stock } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { addShared, openShared, setUpShared } from './support/agent-shared.ts';
import { meteredD1 } from './support/metered.ts';
import { addProduct, Agent, connect, openRecord, rpc, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const NAME = '架空の電池';
const STANDARD = { quantity: 4, unit: '本' };
const SECRET = 'ひみつの目印';

interface Answer {
  readonly recorded: boolean;
  readonly message: string;
  readonly stock: Stock;
  readonly purchase: Purchase;
  readonly duplicates: Purchase[];
  readonly candidates: { readonly id: string }[];
  readonly cursor?: string;
  readonly product: { readonly id: string };
}

async function start(permissions: { canAdd?: boolean; canDelete?: boolean } = { canDelete: true }) {
  const made = await setUp();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, permissions)).text);
  const add = (fields: object = {}) =>
    addProduct(library, account, { kind: 'supply', name: NAME, standard: STANDARD, ...fields });
  const saved = (id: string) => openRecord(account, id);
  return { ...made, agent, add, saved };
}

const left = (on: string, quantity: number, more: object = {}) => ({
  ...{ id: crypto.randomUUID().slice(-12), on, quantity, unit: '本' },
  ...more,
});
const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

/** 断られても、そのまま中身を見る */
async function attempt(agent: Agent, name: string, input: unknown) {
  const { text, isError } = await agent.result(name, input);
  const data = isError ? {} : (JSON.parse(text.slice(text.indexOf('\n') + 1)) as Partial<Answer>);
  return { ...data, recorded: data.recorded === true, isError, text };
}

/** JSON の文字列のまま送る。`__proto__` や大きな数は、オブジェクトからは作れない */
async function raw(agent: Agent, name: string, args: string) {
  const body = JSON.stringify(rpc('tools/call', { name, arguments: 0 })).replace(
    '"arguments":0',
    `"arguments":${args}`,
  );
  const response = await agent.send(body);
  return response.text();
}

afterEach(() => vi.restoreAllMocks());

describe('金額を聞かずに、空で記録する道はない', () => {
  it('形を変えて渡しても断り、D1 に 1 行も書かない', async () => {
    const { server, agent, add } = await start();
    const id = await add();
    const before = await dump();
    const metered = meteredD1(server.env.DB);
    (server.env as { DB: D1Database }).DB = metered.DB;
    const target = `"id":"${id}"`;
    for (const extra of [
      '',
      ',"price":null',
      ',"price":""',
      ',"price":"0"',
      ',"price":1e999',
      ',"price":-1',
      ',"price":0.5',
      ',"priceUnknown":"true"',
      ',"priceUnknown":1',
      ',"priceUnknown":null',
      ',"Price":1',
      ',"__proto__":{"priceUnknown":true}',
      ',"__proto__":{"price":1}',
      ',"constructor":{"prototype":{"priceUnknown":true}}',
      ',"priceUnknown":true,"priceUnknown":false',
    ]) {
      const text = await raw(agent, 'record_purchase', `{${target}${extra}}`);
      expect(text, extra).toContain('"isError":true');
    }
    expect([metered.written(), await dump()]).toEqual([0, before]);
    expect(Object.prototype).not.toHaveProperty('priceUnknown');
  });

  it('金額が 0 円なら、空ではなく 0 で残る', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    expect(await raw(agent, 'record_purchase', `{"id":"${id}","price":-0}`)).toContain(
      '記録しました',
    );
    expect((await saved(id)).purchases?.[0]?.price).toBe(0);
  });
});

describe('増えない', () => {
  it('金額のない同じ呼び出しを同時に送っても、1 つだけ', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    const input = { id, priceUnknown: true };
    const all = await Promise.all(
      Array.from({ length: 5 }, () => attempt(agent, 'record_purchase', input)),
    );
    expect(all.filter(({ recorded }) => recorded)).toHaveLength(1);
    expect((await saved(id)).purchases).toHaveLength(1);
  });

  it('同じ量を 5 つ同時に数えても 1 つ。違う量なら、記録できたと答えた分だけが残る', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    await Promise.all(
      Array.from({ length: 5 }, () => attempt(agent, 'record_stock', { id, quantity: 2 })),
    );
    expect((await saved(id)).stocks).toHaveLength(1);
    const quantities = [3, 4, 5, 6];
    const all = await Promise.all(
      quantities.map((quantity) => attempt(agent, 'record_stock', { id, quantity })),
    );
    const done = quantities.filter((_, index) => all[index]?.recorded);
    const kept = (await saved(id)).stocks?.map(({ quantity }) => quantity).sort();
    expect(kept).toEqual([2, ...done]);
  });

  it('続きのある保管庫で、最後の呼び出しを送り直しても増えない', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add({ name: `別のもの ${String(index)}` });
    }
    for (const [tool, input, key] of [
      ['record_stock', { name: NAME, quantity: 2 }, 'stocks'],
      ['record_purchase', { name: NAME, priceUnknown: true }, 'purchases'],
    ] as const) {
      const { cursor } = await agent.read<Answer>(tool, input);
      await agent.read(tool, { ...input, cursor });
      await agent.read(tool, { ...input, cursor });
      expect((await saved(id))[key], tool).toHaveLength(1);
    }
  });

  it('ほかの道具や、ほかの引数の cursor は使えない', async () => {
    const { agent, add } = await start();
    const id = await add();
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add({ name: `別のもの ${String(index)}` });
    }
    const counting = { name: NAME, quantity: 2 };
    const buying = { name: NAME, priceUnknown: true };
    const stockCursor = (await agent.read<Answer>('record_stock', counting)).cursor;
    const buyCursor = (await agent.read<Answer>('record_purchase', buying)).cursor;
    const listCursor = (await agent.read<{ cursor: string }>('find_products', {})).cursor;
    const before = await dump();
    for (const input of [
      { ...counting, cursor: buyCursor },
      { ...counting, cursor: listCursor },
      { ...counting, cursor: stockCursor, unit: '本' },
      { ...counting, cursor: stockCursor, on: TODAY },
      { ...counting, cursor: `${stockCursor ?? ''}A` },
      { id, quantity: 2, cursor: stockCursor },
    ]) {
      expect((await attempt(agent, 'record_stock', input)).isError, JSON.stringify(input)).toBe(
        true,
      );
    }
    expect(
      (await attempt(agent, 'record_purchase', { ...buying, cursor: stockCursor })).isError,
    ).toBe(true);
    expect(await dump()).toBe(before);
  });

  it('日本の 0 時の 1 秒前と後で送り直しても、量も金額のない記録も増えない', async () => {
    const { server, agent, add, saved } = await start();
    const id = await add();
    server.time = Date.UTC(2026, 11, 31, 14, 59, 59);
    await agent.read('record_stock', { id, quantity: 2 });
    await agent.read('record_purchase', { id, priceUnknown: true });
    server.time += 1000;
    await agent.read('record_stock', { id, quantity: 2 });
    await agent.read('record_purchase', { id, priceUnknown: true });
    const record = await saved(id);
    expect([record.stocks?.length, record.purchases?.length]).toEqual([1, 1]);
  });

  it('前後に空白や見えない文字を付けた単位で送り直しても、増えない', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    await agent.read('record_stock', { id, quantity: 2 });
    for (const unit of [' 本 ', '本\u200B', '\n本', '\u202E本']) {
      await agent.read('record_stock', { id, quantity: 2, unit });
    }
    expect((await saved(id)).stocks).toHaveLength(1);
  });
});

describe('許可・種類・状態', () => {
  it('「追加」のないトークンは、足すのも、家にある量を消すのもできない', async () => {
    const { agent, add } = await start({ canAdd: false, canDelete: false });
    const stock = left(TODAY, 3);
    const id = await add({ stocks: [stock] });
    const before = await dump();
    for (const [tool, input] of [
      ['record_stock', { id, quantity: 1 }],
      ['record_purchase', { id, priceUnknown: true }],
      ['update_product', { id, version: 1, removeStockIds: [stock.id] }],
      ['add_product', { name: '別の電池', kind: 'supply', stock: { quantity: 1 } }],
    ] as const) {
      // 道具の一覧にない道具は、道具の結果ではなく、要求の失敗になる
      const text = await raw(agent, tool, JSON.stringify(input));
      expect(text, tool).toMatch(/"isError":true|"error":/);
    }
    expect(await dump()).toBe(before);
  });

  it('消したもの・「人」・消耗品でないもの・読めないものには書かず、「人」は、ないのと同じに答える', async () => {
    const { agent, add } = await start();
    const person = await add({ kind: 'person', name: SECRET, standard: undefined });
    const home = await add({ kind: 'home', name: '架空の家', standard: undefined });
    const broken = await add({ name: '架空の壊れた記録', format: 'x' });
    const deleted = await add({ name: '架空の消した電池' });
    await agent.read('delete_product', { id: deleted, version: 1, name: '架空の消した電池' });
    const before = await dump();
    const unknown = await attempt(agent, 'record_stock', {
      ...{ id: crypto.randomUUID(), quantity: 1 },
    });
    for (const id of [person, deleted]) {
      const found = await attempt(agent, 'record_stock', { id, quantity: 1 });
      expect([found.isError, found.text]).toEqual([true, unknown.text]);
    }
    for (const id of [home, broken]) {
      expect((await attempt(agent, 'record_stock', { id, quantity: 1 })).isError).toBe(true);
    }
    for (const name of [SECRET, '架空の家', '架空の消した電池', '架空の壊れた記録']) {
      const found = await attempt(agent, 'record_stock', { name, quantity: 1 });
      expect(found.recorded, name).toBe(false);
      if (name !== SECRET) continue;
      expect(found.candidates).toBeUndefined();
      expect(found.text).not.toContain(person);
    }
    expect(await dump()).toBe(before);
  });

  it('「もう買わない」ものにも数えた量は残せて、印のことを伝える', async () => {
    const { agent, add } = await start();
    const id = await add({ disposedOn: '2026-12-01' });
    const found = await agent.read<Answer>('record_stock', { id, quantity: 0 });
    expect([found.recorded, found.message]).toEqual([
      true,
      expect.stringContaining('もう買わない'),
    ]);
    expect(found).not.toHaveProperty('stockGap');
  });

  it('共有の保管庫の cursor は、自分の保管庫では使えず、共有の ID は自分の保管庫にない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const shared = await addShared(owner, { kind: 'supply', name: NAME });
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await addShared(owner, { kind: 'supply', name: `別のもの ${String(index)}` });
    }
    const input = { name: NAME, quantity: 2 };
    const { cursor } = await agent.read<Answer>('record_stock', { ...input, vault });
    expect(cursor).toBeDefined();
    for (const wrong of [
      { ...input, cursor },
      { id: shared, quantity: 2 },
    ]) {
      expect((await attempt(agent, 'record_stock', wrong)).isError).toBe(true);
    }
    expect((await openShared(owner, shared)).stocks).toBeUndefined();
  });
});

describe('大きさと数の上限', () => {
  it('上限の近くで直すと断り、いまの記録は変わらない', async () => {
    const { agent, add } = await start();
    const stock = left(TODAY, 3, { unit: undefined });
    const id = await add({ stocks: [stock], future: 'x'.repeat(31_360) });
    const before = await dump();
    const change = { id, version: 1, stocks: [{ id: stock.id, unit: '十文字の単位の名前だ' }] };
    const found = await attempt(agent, 'update_product', change);
    expect([found.isError, found.text]).toEqual([
      true,
      expect.stringContaining('内容が多すぎます'),
    ]);
    expect(await dump()).toBe(before);
  });

  it('足しても、前からの範囲外の値と知らない項目は残り、数え続けても 12 個と、その印まで', async () => {
    const { agent, add, saved } = await start();
    const odd = left(TODAY, -5, {
      unit: '十文字より長い、前からの単位',
      later: { a: 1 },
      extra: 2,
    });
    const id = await add({ stocks: [odd], later: 'x' });
    const count = async (from: number, to: number) => {
      for (let quantity = from; quantity <= to; quantity += 1) {
        await agent.read('record_stock', { id, quantity });
      }
    };
    await count(1, 5);
    expect((await saved(id)).stocks?.[0]).toEqual(odd);
    await count(6, 20);
    const record = await saved(id);
    expect(record.stocks).toHaveLength(12);
    expect(record.stocks?.at(-1)?.quantity).toBe(20);
    const marks = (record.stocks ?? [])
      .filter((stock) => stock.id !== odd.id)
      .map((stock) => `stock:${stock.id}`);
    expect([...(record.agent?.unchecked ?? [])].sort()).toEqual(marks.sort());
    expect(record).toMatchObject({ later: 'x' });
  });

  it('範囲外の量の記録は、日付だけ直せて、量と知らない項目が残る', async () => {
    const { agent, add, saved } = await start();
    const odd = left(TODAY, -5, {
      unit: '十文字より長い、前からの単位',
      later: { a: 1 },
      extra: 2,
    });
    const id = await add({ stocks: [odd] });
    const change = { id, version: 1, stocks: [{ id: odd.id, on: '2026-12-20' }] };
    expect((await attempt(agent, 'update_product', change)).text).toContain('"updated":true');
    const { extra, ...rest } = odd as typeof odd & { extra: number };
    expect(extra).toBe(2);
    // 日が変われば「そのまま」の量だけが外れる
    expect((await saved(id)).stocks).toEqual([{ ...rest, on: '2026-12-20' }]);
  });
});

describe('変な値', () => {
  it('変な数と余分な引数を断り、答えにもログにも中身を出さない', async () => {
    const logged: unknown[] = [];
    for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(
        (...values: unknown[]) => void logged.push(...values),
      );
    }
    const { agent, add } = await start();
    const id = await add();
    const before = await dump();
    const target = `"id":"${id}"`;
    for (const args of [
      `{${target},"quantity":1e999}`,
      `{${target},"quantity":-1e-9}`,
      `{${target},"quantity":0.0009}`,
      `{${target},"quantity":999999.5}`,
      `{${target},"quantity":"1"}`,
      `{${target},"quantity":null}`,
      `{${target},"quantity":1,"unit":""}`,
      `{${target},"quantity":1,"unit":"\\u200b\\u202e"}`,
      `{${target},"quantity":1,"unit":"${SECRET}${SECRET}"}`,
      `{${target},"quantity":1,"on":"${SECRET}"}`,
      `{${target},"quantity":1,"${SECRET}":1}`,
      `{${target},"quantity":1,"__proto__":{"on":"2030-01-01"},"extra":9}`,
      `{"name":"${SECRET}","quantity":1,"cursor":"${SECRET}"}`,
    ]) {
      const text = await raw(agent, 'record_stock', args);
      expect(text, args).toContain('"isError":true');
      expect(text, args).not.toContain(SECRET);
    }
    expect(await dump()).toBe(before);
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });

  it('-0 は 0 (なくなった) として残り、送り直しで増えない', async () => {
    const { agent, add, saved } = await start();
    const id = await add();
    await raw(agent, 'record_stock', `{"id":"${id}","quantity":-0}`);
    await agent.read('record_stock', { id, quantity: 0 });
    expect((await saved(id)).stocks?.map(({ quantity }) => quantity)).toEqual([0]);
  });

  it('add_product の stock は、余分な項目を受け付けず、何も作らない', async () => {
    const { agent } = await start();
    for (const stock of [
      '{"quantity":1,"id":"0123456789ab"}',
      '{"quantity":1,"extra":5}',
      '{"quantity":-1}',
      '{"quantity":1,"unit":""}',
      '[]',
      'null',
    ]) {
      const args = `{"name":"架空の電池","kind":"supply","stock":${stock}}`;
      expect(await raw(agent, 'add_product', args), stock).toContain('"isError":true');
    }
    expect(await dump()).toBe('[]');
  });
});
