// エージェントから製品を直す・消すところを、壊しにいく。製品は架空のもの
import { replaceLink } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count } from './support/client.ts';
import { expectExactUsage } from './support/library.ts';
import {
  Agent,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp as setUpAdder,
} from './support/mcp.ts';

interface Edited {
  readonly updated?: boolean;
  readonly deleted?: boolean;
  readonly added?: boolean;
  readonly message?: string;
}

const W1 = '00000000-0000-4000-8000-0000000000a1';
const W2 = '00000000-0000-4000-8000-0000000000a2';
const L1 = '00000000-0000-4000-8000-0000000000b1';
const MAKER = { type: 'maker', startsOn: '2026-04-01', months: 12 } as const;
const EXTENDED = { type: 'extended', endsOn: '2031-03-31' } as const;
const FULL = {
  name: '架空のトースター',
  nickname: '朝食',
  maker: '架空電機',
  model: 'TS-1',
  purchasedOn: '2026-03-14',
  price: 3000,
  note: 'もとのメモ',
  warranties: [
    { id: W1, ...MAKER },
    { id: W2, ...EXTENDED },
  ],
  links: [{ id: L1, type: 'manual', name: '説明書', url: 'https://example.com/m' }],
};

async function setUp(overrides: Parameters<typeof setUpAdder>[0] = {}) {
  const made = await setUpAdder(overrides);
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const register = async (fields: object = FULL) => {
    const id = crypto.randomUUID();
    await library.write(id, 0, {
      record: await sealProduct(account, id, newProduct(fields)),
    });
    return id;
  };
  return { ...made, editor: made.agent, remover, register };
}

const update = (agent: Agent, input: object) => agent.read<Edited>('update_product', input);
const usedOf = async (kind: 'writes' | 'deletes') =>
  (await env.DB.prepare(`SELECT sum(${kind}) AS n FROM agent_tokens`).first<{ n: number }>())?.n;
const rows = async () =>
  JSON.stringify([
    (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results,
    await count('product_writes'),
    await usedOf('writes'),
    await usedOf('deletes'),
  ]);

/** 本文を文字列で送る。JSON.stringify で作れない引数を渡すため */
const rawCall = async (agent: Agent, name: string, input: string): Promise<string> =>
  (
    await agent.send(
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":${input}}}`,
    )
  ).text();

describe('悪意のある引数', () => {
  it('「追加」だけでは、どんな書き方でも、何も書かない', async () => {
    const { account, editor, register } = await setUp();
    const id = await register();
    const before = await rows();
    const head = `"id":"${id}","version":1`;
    for (const rest of [
      // 原型を差し替える書き方で、null を紛れ込ませる
      '"__proto__":{"note":null}',
      '"__proto__":{"removeLinkIds":["' + L1 + '"]}',
      '"constructor":{"prototype":{"note":null}}',
      `"warranties":[{"id":"${W1}","__proto__":{"startsOn":null}}]`,
      `"links":[{"id":"${L1}","__proto__":{"url":null}}]`,
      // 保証の始まりの日を空にする。ほかの直しと混ぜる
      `"name":"a","warranties":[{"id":"${W1}","startsOn":null}]`,
      // 型の違うもの
      '"removeWarrantyIds":null',
      `"removeLinkIds":"${L1}"`,
      `"removeLinkIds":{"0":"${L1}","length":1}`,
      '"warranties":[null]',
      '"links":{}',
      // 大きすぎる数。1e400 は、読むと Infinity になる
      '"price":1e400',
      '"price":-1e400',
      '"price":9007199254740993',
      `"warranties":[{"id":"${W1}","months":1e400}]`,
      `"warranties":[{"id":"${W1}","months":1201}]`,
      // 暦にない日と、違う書き方の日
      ...[
        '2100-02-29',
        '2026-13-01',
        '2026-00-10',
        '2026-3-4',
        '２０２６-03-14',
        '+002026-03-14',
      ].map((date) => `"purchasedOn":"${date}"`),
      '"purchasedOn":"2026-03-14\\n"',
      // 見えない文字だけの値と、対になっていないサロゲート
      ...[
        '\\u3164',
        '\\uffa0',
        '\\u115f\\u1160',
        '\\u00ad',
        '\\u034f',
        '\\ufe0f',
        '\\udb40\\udc41',
        '\\ud800',
        '\\u0000',
        '\\u001b',
        '\\u2028',
        '\\u00a0\\u3000',
      ].flatMap((text) => ['name', 'nickname', 'note'].map((field) => `"${field}":"${text}"`)),
    ]) {
      const text = await rawCall(editor, 'update_product', `{${head},${rest}}`);
      expect([rest, text.includes('"updated":true')]).toEqual([rest, false]);
    }
    expect(await rows()).toBe(before);
    expect(await openRecord(account, id)).toEqual(newProduct(FULL));
  });

  it('版が整数の範囲を超えるものと、大文字の ID は、書かずに断る', async () => {
    const { account, remover, register } = await setUp();
    const id = await register();
    const before = await rows();
    for (const [tool, input] of [
      ['update_product', `{"id":"${id}","version":9007199254740993,"name":"a"}`],
      ['update_product', `{"id":"${id}","version":1e400,"name":"a"}`],
      ['update_product', `{"id":"${id}","version":1.5,"name":"a"}`],
      ['update_product', `{"id":"${id}","version":"1","name":"a"}`],
      ['update_product', `{"id":"${id.toUpperCase()}","version":1,"name":"a"}`],
      ['update_product', `{"id":"${id}","version":1,"removeLinkIds":["${L1.toUpperCase()}"]}`],
      ['update_product', `{"id":"${id}","version":1,"warranties":[{"id":"${W1.toUpperCase()}"}]}`],
      ['delete_product', `{"id":"${id.toUpperCase()}","version":1,"name":"${FULL.name}"}`],
      ['delete_product', `{"id":"${id}","version":1,"name":"${FULL.name}\\u200b2"}`],
    ] as const) {
      const text = await rawCall(remover, tool, input);
      expect([input, /"(updated|deleted)\\?":true/.test(text), text]).toEqual([
        input,
        false,
        expect.stringContaining('"isError":true'),
      ]);
    }
    expect(await rows()).toBe(before);
    expect(await openRecord(account, id)).toEqual(newProduct(FULL));
  });
});

describe('直しと外しと足しを 1 度に混ぜる', () => {
  it('外した保証と同じ中身を 2 つ足せば、新しい ID で 2 つ残り、送り直しても増えない', async () => {
    const { account, remover, register } = await setUp();
    const id = await register();
    const input = {
      ...{ id, version: 1, removeWarrantyIds: [W2] },
      warranties: [{ id: W1, endsOn: '2028-02-29' }, EXTENDED, EXTENDED],
    };
    expect((await update(remover, input)).updated).toBe(true);
    const { warranties } = await openRecord(account, id);
    expect(warranties).toEqual([
      { id: W1, type: 'maker', startsOn: '2026-04-01', endsOn: '2028-02-29' },
      { id: expect.not.stringMatching(W2) as string, ...EXTENDED },
      { id: expect.not.stringMatching(W2) as string, ...EXTENDED },
    ]);
    const before = await rows();
    for (const version of [1, 2]) {
      expect(await update(remover, { ...input, version })).toMatchObject({
        updated: false,
        message: expect.stringContaining('変わりなし') as string,
      });
    }
    expect(await rows()).toBe(before);
    // 月数に戻すと、終わりの日は残らない
    await update(remover, { id, version: 2, warranties: [{ id: W1, months: 1200 }] });
    expect((await openRecord(account, id)).warranties[0]).toEqual({
      ...{ id: W1, type: 'maker', startsOn: '2026-04-01', months: 1200 },
    });
  });

  it('まとめて外すと、並べた保証をすべて外し、送り直しは変わりなし', async () => {
    const { account, remover, register } = await setUp();
    const id = await register();
    const input = { id, version: 1, removeWarrantyIds: [W1, W2] };
    expect((await update(remover, input)).updated).toBe(true);
    expect((await openRecord(account, id)).warranties).toEqual([]);
    expect((await update(remover, input)).message).toContain('変わりなし');
  });

  it('中身が同じ保証が 2 つあれば、ID で指したほうだけを直すか外し、足しても 3 つにならない', async () => {
    const { account, remover, register } = await setUp();
    const id = await register({
      ...FULL,
      warranties: [
        { id: W1, ...MAKER },
        { id: W2, ...MAKER },
      ],
    });
    expect((await update(remover, { id, version: 1, warranties: [MAKER] })).updated).toBe(false);
    await update(remover, { id, version: 1, warranties: [{ id: W2, months: 24 }] });
    expect((await openRecord(account, id)).warranties).toEqual([
      { id: W1, ...MAKER },
      { id: W2, ...MAKER, months: 24 },
    ]);
    await update(remover, { id, version: 2, warranties: [{ id: W2, months: 12 }] });
    await update(remover, { id, version: 3, removeWarrantyIds: [W1], warranties: [MAKER] });
    const record = await openRecord(account, id);
    expect(record.warranties).toEqual([{ id: W2, ...MAKER }]);
    expect(record.agent?.unchecked).toEqual([`warranty:${W2}`, `warranty:${W1}`]);
  });
});

describe('印を重ねる', () => {
  it('直した後に人が一部を確かめ、また直しても、残りの印と人の直しは残る', async () => {
    const { account, library, editor, register } = await setUp();
    const id = await register();
    await update(editor, {
      ...{ id, version: 1, price: 2800 },
      links: [{ id: L1, name: '取扱説明書' }],
    });
    // 人が、リンクだけを直す。そのリンクの印だけが外れる
    const human = replaceLink(
      await openRecord(account, id),
      { id: L1, type: 'manual', name: '人が直した名前', url: 'https://example.com/m' },
      10,
    );
    await library.write(id, 2, { record: await sealProduct(account, id, human, 3) });
    await update(editor, { id, version: 3, model: 'TS-2' });
    await update(editor, { id, version: 4, model: 'TS-3' });
    const record = await openRecord(account, id);
    expect(record.links?.[0]?.name).toBe('人が直した名前');
    expect(record.agent?.unchecked).toEqual(['price', 'model']);
    await expectExactUsage();
  });
});

describe('同時に送る', () => {
  it('同じ版に、直すのと消すのを同時に送っても、書くのは 1 つだけ', async () => {
    const { account, remover, register } = await setUp();
    const ids = await Promise.all(Array.from({ length: 5 }, () => register()));
    let writes = 0;
    let deletes = 0;
    for (const id of ids) {
      const results = await Promise.all([
        remover.result('update_product', { id, version: 1, price: 1 }),
        remover.result('delete_product', { id, version: 1, name: FULL.name }),
        remover.result('update_product', { id, version: 1, price: 2 }),
      ]);
      const written = results.filter(({ text }) => /"(updated|deleted)":true/.test(text));
      const record = await openRecord(account, id);
      // 消えていれば、後から届いたものにも「消えています」と答えるので、書いた数は版で確かめる
      expect(written.length).toBeGreaterThan(0);
      // 負けた側には、いまの様子を返す。「もう一度呼んで」にはしない
      for (const { text } of results) expect(text).not.toContain('重なりました');
      expect(
        await env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first('version'),
      ).toBe(2);
      if (record.deletedAt === undefined) {
        writes += 1;
        expect(written).toHaveLength(1);
        expect([1, 2]).toContain(record.price);
      } else {
        deletes += 1;
        expect(record.price).toBe(FULL.price);
      }
    }
    expect([await usedOf('writes'), await usedOf('deletes')]).toEqual([writes, deletes]);
    await expectExactUsage();
  });

  it('足すのと直すのを同時に送っても、1 人の上限を超えない', async () => {
    const { editor, remover, register } = await setUp({ AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '3' });
    const ids = await Promise.all(Array.from({ length: 4 }, () => register()));
    const results = await Promise.all([
      ...ids.map((id) => remover.result('update_product', { id, version: 1, price: 1 })),
      ...['加湿器', '扇風機', '掃除機', '炊飯器'].map((name) =>
        editor.result('add_product', { name }),
      ),
    ]);
    const written = results.filter(({ text }) => /"(updated|added)":true/.test(text));
    expect(written).toHaveLength(3);
    expect(results.filter(({ text }) => text.includes('朝 9 時'))).toHaveLength(5);
    expect(await usedOf('writes')).toBe(3);
    // 人が登録した 4 つと、書けた 3 つ
    expect(await count('product_writes')).toBe(7);
    await expectExactUsage();
  });
});
