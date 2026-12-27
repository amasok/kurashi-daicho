// エージェントから製品を読む道を、壊しにいく (docs/stage-4.md の 4-2)。製品は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { base64Url, OTHER_ALLOWED, register } from './support/client.ts';
import {
  addProduct,
  Agent,
  connect,
  current,
  envelope,
  type Found,
  headersOf,
  newProduct,
  rpc,
  sealProduct,
  setUp,
} from './support/mcp.ts';

type Made = Awaited<ReturnType<typeof setUp>>;

const LIST = rpc('tools/list');
const FIND = rpc('tools/call', { name: 'find_products', arguments: {} });
const calls = () =>
  env.DB.prepare('SELECT coalesce(sum(calls), 0) AS total FROM agent_tokens').first<number>(
    'total',
  );

/** 出たログのすべて */
let logged: () => string;
beforeEach(() => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  logged = () => JSON.stringify(spies.flatMap(({ mock }) => mock.calls));
});

/** 2 人目の利用者と、その人のエージェント */
async function another({ sent, server }: Made) {
  const other = await register(server, sent, OTHER_ALLOWED);
  const made = await connect(other.browser, other.account);
  return { ...other, made, agent: new Agent(server, made.text) };
}

/** 同じ製品をまとめて置く。変更の番号は、いまある行の続き */
async function fill(
  { account }: Made,
  total: number,
  fields: (index: number) => object = () => ({}),
): Promise<string[]> {
  const { accountId, vault } = account.request;
  const statement = env.DB.prepare('INSERT INTO products VALUES (?, ?, 1, 1, ?, ?, 0, NULL, ?)');
  const start =
    (await env.DB.prepare('SELECT coalesce(max(change), 0) AS latest FROM products').first<number>(
      'latest',
    )) ?? 0;
  const ids = Array.from({ length: total }, () => crypto.randomUUID());
  const rows = ids.map(async (id, index) => {
    const product = newProduct({ name: `製品 ${String(index + 1)}`, ...fields(index) });
    const record = await sealProduct(account, id, product);
    return statement.bind(vault.id, id, accountId, start + index + 1, record);
  });
  await env.DB.batch(await Promise.all(rows));
  return ids;
}

/** `nth` 回目の batch の直前に、割り込む。1 回目は数える文、2 回目は製品を読む文 */
function interrupt(made: Made, nth: number, action: () => Promise<unknown>) {
  const batch = env.DB.batch.bind(env.DB);
  let count = 0;
  made.server.env.DB = {
    prepare: env.DB.prepare.bind(env.DB),
    batch: async (statements: D1PreparedStatement[]) => {
      count += 1;
      if (count === nth) await action();
      return batch(statements);
    },
  } as unknown as D1Database;
}

describe('割り込み', () => {
  const changes = [
    ['止める', 'UPDATE agent_tokens SET stopped_at = 1'],
    ['切り離す', "UPDATE accounts SET detached_at = 9e15, detached_by = 'reset'"],
    ['無効にする', 'UPDATE accounts SET disabled_at = 1'],
    ['期限が切れる', 'UPDATE agent_tokens SET expires_at = 1'],
    ['鍵の版が変わる', 'UPDATE vaults SET key_version = 2'],
    ['包みが消える', "DELETE FROM vault_key_wraps WHERE holder_kind = 'agent'"],
    ['行が消える', 'DELETE FROM agent_tokens'],
  ] as const;

  const cases = changes.flatMap(([label, change]) =>
    ['find_products', 'get_product'].flatMap((name) =>
      [1, 2].map((nth) => ({ label, change, name, nth })),
    ),
  );

  it.each(cases)(
    '$label: $name の $nth 回目の batch の前なら、401 で製品を返さない',
    async ({ change, name, nth }) => {
      const made = await setUp();
      const id = await addProduct(made.library, made.account, { name: 'ひみつの製品' });
      interrupt(made, nth, () => env.DB.prepare(change).run());
      const response = await made.agent.call(name, name === 'get_product' ? { id } : {});
      expect([response.status, await response.text()]).toEqual([
        401,
        '{"error":"unauthenticated"}',
      ]);
      // 数える前なら数えず、読む前なら数えた 1 回だけが残る (行が消えれば 0)
      expect(await calls()).toBe(change === 'DELETE FROM agent_tokens' ? 0 : nth - 1);
    },
  );

  it('読む直前に消された製品は、返さない', async () => {
    const made = await setUp();
    const id = await addProduct(made.library, made.account);
    interrupt(made, 2, () => env.DB.prepare('UPDATE products SET deleted_at = 1').run());
    const { text, isError } = await made.agent.result('get_product', { id });
    expect([isError, text]).toEqual([true, expect.stringContaining('この ID の製品はありません')]);
  });
});

describe('取り違え', () => {
  const INTERNAL = { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: 1 };

  async function two() {
    const made = await setUp();
    const other = await another(made);
    const mine = await addProduct(made.library, made.account, { name: '自分の製品' });
    return { made, other, mine };
  }

  it('2 人の包みを入れ替えても、どちらも開けず、製品は出ない', async () => {
    const { made, other } = await two();
    const wraps = await env.DB.prepare(
      "SELECT holder_id, wrap FROM vault_key_wraps WHERE holder_kind = 'agent'",
    ).all<{ holder_id: string; wrap: string }>();
    const [a, b] = wraps.results;
    const put = env.DB.prepare(
      "UPDATE vault_key_wraps SET wrap = ? WHERE holder_kind = 'agent' AND holder_id = ?",
    );
    await env.DB.batch([put.bind(b?.wrap, a?.holder_id), put.bind(a?.wrap, b?.holder_id)]);
    for (const agent of [made.agent, other.agent]) {
      const response = await agent.send(FIND);
      expect([response.status, await response.json()]).toEqual([200, INTERNAL]);
    }
    expect(logged()).toBe('[["unhandled_error"],["unhandled_error"]]');
  });

  it('トークンの行を、ほかの人の保管庫やアカウントに向けても、読めない', async () => {
    const { made, other, mine } = await two();
    const theirs = other.made.body.id;
    const { accountId, vault } = made.account.request;
    const point = (column: string, value: string) =>
      env.DB.prepare(`UPDATE agent_tokens SET ${column} = ? WHERE id = ?`)
        .bind(value, theirs)
        .run();

    await point('vault_id', vault.id);
    expect((await other.agent.send(FIND)).status).toBe(401);
    await point('vault_id', other.account.request.vault.id);
    await point('account_id', accountId);
    expect((await other.agent.send(FIND)).status).toBe(401);
    // アカウントも保管庫も向けると、包みがその保管庫にないので使えない
    await point('vault_id', vault.id);
    expect((await other.agent.send(FIND)).status).toBe(401);
    // 包みの対象まで移しても、暗号の文脈が違うので開けない
    await env.DB.prepare(
      "UPDATE vault_key_wraps SET vault_id = ? WHERE holder_kind = 'agent' AND holder_id = ?",
    )
      .bind(vault.id, theirs)
      .run();
    const response = await other.agent.send(
      rpc('tools/call', { name: 'get_product', arguments: { id: mine } }),
    );
    expect([response.status, await response.json()]).toEqual([200, INTERNAL]);
  });

  it('記録を、ほかの製品やほかの版に入れ替えると、開けないと数える', async () => {
    const made = await setUp();
    const a = await addProduct(made.library, made.account, { name: '一つ目' });
    const b = await addProduct(made.library, made.account, { name: '二つ目' });
    const recordOf = (id: string) =>
      env.DB.prepare('SELECT record FROM products WHERE id = ?').bind(id).first<string>('record');
    const [first, second] = [await recordOf(a), await recordOf(b)];
    const put = env.DB.prepare('UPDATE products SET record = ? WHERE id = ?');
    await env.DB.batch([put.bind(second, a), put.bind(first, b)]);
    expect(await made.agent.read('find_products')).toEqual({ products: [], unreadable: 2 });
    await env.DB.batch([put.bind(first, a), put.bind(second, b)]);
    await env.DB.prepare('UPDATE products SET version = 2 WHERE id = ?').bind(a).run();
    expect((await made.agent.result('get_product', { id: a })).text).toContain('読めません');
    await env.DB.prepare('UPDATE products SET version = 1, key_version = 2 WHERE id = ?')
      .bind(a)
      .run();
    expect((await made.agent.result('get_product', { id: a })).text).toContain('読めません');
  });

  it('壊れた形の記録は、ほかの製品を巻き込まない', async () => {
    const made = await setUp();
    await addProduct(made.library, made.account);
    const broken = ['%%%', '', 'AAAA', base64Url(new Uint8Array(200).fill(1))];
    for (const record of broken) {
      const id = await made.library.add();
      await env.DB.prepare('UPDATE products SET record = ? WHERE id = ?').bind(record, id).run();
    }
    const found = await made.agent.read('find_products');
    expect([found.products.length, found.unreadable]).toEqual([1, broken.length]);
  });

  it('ほかの人の cursor は、自分の保管庫が同じ大きさでも使えない', async () => {
    const made = await setUp();
    const other = await another(made);
    await fill(made, AGENT_PAGE.products + 1);
    const { cursor } = await made.agent.read('find_products');
    const { text, isError } = await other.agent.result('find_products', { cursor });
    expect([isError, text]).toEqual([true, expect.stringContaining('はじめから呼び直して')]);
  });

  it('渡していなかった引数を、空や false にして足しても、cursor は使えない', async () => {
    const made = await setUp();
    await fill(made, AGENT_PAGE.products + 1);
    const { cursor } = await made.agent.read('find_products');
    for (const added of [{ query: '' }, { waitingForManual: false }, { expiresWithinDays: 0 }]) {
      const { text, isError } = await made.agent.result('find_products', { ...added, cursor });
      expect([added, isError, text]).toEqual([
        added,
        true,
        expect.stringContaining('はじめから呼び直して'),
      ]);
    }
  });
});

describe('続きを読む間の変化', () => {
  async function readAll(made: Made, between: (page: number) => Promise<unknown>) {
    const seen: string[] = [];
    let cursor: string | undefined;
    let page = 0;
    do {
      const found: Found = await made.agent.read('find_products', cursor ? { cursor } : {});
      seen.push(...found.products.map(({ id }) => id));
      ({ cursor } = found);
      await between(page);
      page += 1;
      expect(page).toBeLessThan(20);
    } while (cursor !== undefined);
    return seen;
  }

  it('足す・直す・消すが挟まっても、触っていない製品は抜けない', async () => {
    const made = await setUp();
    const { products } = AGENT_PAGE;
    const ids = await fill(made, products * 2 + 30);
    const [seen = '', last = ''] = [ids[0], ids[products - 1]];
    const [unseen = '', gone = ''] = ids.slice(products + 20);
    let added = '';
    const result = await readAll(made, async (page) => {
      if (page !== 0) return;
      const record = async (id: string) => sealProduct(made.account, id, newProduct(), 2);
      await made.library.write(seen, 1, { record: await record(seen) });
      // cursor が指している製品を消す
      await made.library.write(last, 1, { deleted: true });
      await made.library.write(unseen, 1, { record: await record(unseen) });
      await made.library.write(gone, 1, { deleted: true });
      added = await addProduct(made.library, made.account);
    });
    const expected = [...ids.filter((id) => id !== gone), added];
    expect(new Set(result)).toEqual(new Set(expected));
    // 読んだ後に直したものだけが、もう 1 度出る
    expect(result).toHaveLength(expected.length + 1);
  });

  it('残りがすべて消されても、空のページで終わる', async () => {
    const made = await setUp();
    await fill(made, AGENT_PAGE.products + 1);
    const { cursor } = await made.agent.read('find_products');
    await env.DB.prepare('UPDATE products SET deleted_at = 1 WHERE change > ?')
      .bind(AGENT_PAGE.products)
      .run();
    expect(await made.agent.read('find_products', { cursor })).toEqual({ products: [] });
  });

  it('1 つで 1 回の量を超える記録が続いても、1 つずつ進んで終わる', async () => {
    const made = await setUp();
    const ids = await fill(made, 3, () => ({ extra: 'x'.repeat(AGENT_PAGE.recordBytes) }));
    expect(await readAll(made, () => Promise.resolve())).toEqual(ids);
  });
});

describe('記録の中身', () => {
  const HIDDEN = 'HIDDEN-MARKER';

  it('どの深さの知らない項目も、どちらの道具にも出ない', async () => {
    const made = await setUp();
    const extra = { secret: HIDDEN, fileKey: HIDDEN };
    const id = await addProduct(made.library, made.account, {
      ...extra,
      format: 9,
      warranties: [{ id: crypto.randomUUID(), type: 'maker', months: 1, ...extra }],
      documents: [
        {
          id: crypto.randomUUID(),
          type: 'manual',
          name: '架空の説明書',
          ...extra,
          files: [
            {
              id: crypto.randomUUID(),
              key: base64Url(new Uint8Array(32)),
              type: 'pdf',
              size: 1,
              pages: 1,
              ...extra,
            },
          ],
        },
      ],
      picture: { documentId: crypto.randomUUID(), thumbnail: 'AAAA', ...extra },
    });
    for (const name of ['find_products', 'get_product']) {
      const { text, isError } = await made.agent.result(name, name === 'get_product' ? { id } : {});
      expect(isError).toBe(false);
      expect(text).toContain('架空の加湿器');
      expect(text).not.toContain(HIDDEN);
      expect(text).not.toContain(base64Url(new Uint8Array(32)));
    }
  });

  it('変な型・長すぎる文字列・深すぎる入れ子・UTF-8 でないものは、読めないと数える', async () => {
    const made = await setUp();
    let deep: unknown = HIDDEN;
    for (let level = 0; level < 40; level += 1) deep = [deep];
    const broken: (object | string)[] = [
      'null',
      '[]',
      `"${HIDDEN}"`,
      newProduct({ name: { toString: HIDDEN } }),
      newProduct({ name: HIDDEN.repeat(100) }),
      newProduct({ note: HIDDEN.repeat(1_000) }),
      newProduct({ maker: '\ud800' }),
      newProduct({ warranties: { length: 1 } }),
      newProduct({ documents: [null] }),
      newProduct({ price: -1 }),
      newProduct({ purchasedOn: '2026-02-30' }),
      newProduct({ format: '1' }),
      newProduct({ extra: deep }),
      `{"__proto__":{"name":"${HIDDEN}"},"format":1,"warranties":[],"documents":[],"editedAt":0}`,
    ];
    const ids: string[] = [];
    for (const product of broken) {
      const id = crypto.randomUUID();
      await made.library.write(id, 0, { record: await sealProduct(made.account, id, product) });
      ids.push(id);
    }
    expect(await made.agent.read('find_products')).toEqual({
      products: [],
      unreadable: broken.length,
    });
    for (const id of ids) {
      const { text } = await made.agent.result('get_product', { id });
      expect(text).toContain('読めません');
      expect(text).not.toContain(HIDDEN);
    }
    expect(logged()).toBe('[]');
  });
});

describe('変な入力', () => {
  const MARK = 'INPUT-MARKER';
  const call = (params: string, id = '1') =>
    `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":${params}}`;
  const deep = (open: string, close: string) => `${open.repeat(1_500)}1${close.repeat(1_500)}`;

  const bodies: readonly string[] = [
    '',
    ' ',
    'null',
    '1',
    `"${MARK}"`,
    '{}',
    '[]',
    `{"jsonrpc":"2.0","id":null,"method":"${MARK}"}`,
    `{"jsonrpc":"2.0","id":true,"method":"ping"}`,
    `{"jsonrpc":"2.0","id":{"a":"${MARK}"},"method":"ping"}`,
    `{"jsonrpc":"2.0","id":1.5,"method":"ping"}`,
    `{"jsonrpc":"2.0","id":1e400,"method":"ping"}`,
    `{"jsonrpc":"2.0","id":9007199254740993,"method":"ping"}`,
    `{"jsonrpc":"2.0","id":1,"method":"ping","params":null}`,
    `{"jsonrpc":"2.0","id":1,"method":"ping","params":["${MARK}"]}`,
    `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"_meta":null}}`,
    `{"jsonrpc":"2.0","id":1,"method":"ping","__proto__":{"a":"${MARK}"}}`,
    `{"jsonrpc":"2.0","id":1,"method":"__proto__"}`,
    `{"jsonrpc":"2.0","id":1,"method":"constructor"}`,
    call(`{"name":"__proto__","arguments":{}}`),
    call(`{"name":"constructor"}`),
    call(`{"name":"find_products","arguments":null}`),
    call(`{"name":"find_products","arguments":["${MARK}"]}`),
    call(`{"name":"find_products","arguments":{"__proto__":{"query":"${MARK}"}}}`),
    call(`{"name":"find_products","arguments":{"constructor":"${MARK}"}}`),
    call(`{"name":"find_products","arguments":{"query":${deep('[', ']')}}}`),
    call(`{"name":"find_products","arguments":{"query":${deep('{"a":', '}')}}}`),
    call(`{"name":"find_products","arguments":{"expiresWithinDays":1e400}}`),
    call(`{"name":"get_product","arguments":{"id":{"toString":"${MARK}"}}}`),
    call(`{"name":"get_product","arguments":{"id":"' OR 1=1 --${MARK}"}}`),
    call(`{"name":"find_products","_meta":{"__proto__":{"x":"${MARK}"}}}`),
    deep('[', ']'),
    deep('{"a":', '}'),
  ];

  it('どれも 500 にならず、入力の値を応答にもログにも出さない', async () => {
    const made = await setUp();
    await addProduct(made.library, made.account);
    for (const body of bodies) {
      const response = await made.agent.send(body);
      const text = await response.text();
      expect([body.slice(0, 200), response.status < 500]).toEqual([body.slice(0, 200), true]);
      expect(text).not.toContain(MARK);
      expect(text).not.toContain('Internal error');
    }
    expect(logged()).toBe('[]');
  });

  it('同じキーを 2 度書くと後ろが効き、ヘッダとの食い違いも後ろで比べる', async () => {
    const { agent } = await setUp();
    const meta = JSON.stringify(envelope());
    const body = `{"jsonrpc":"2.0","id":1,"method":"tools/list","method":"tools/call","params":{"_meta":${meta},"name":"get_product","name":"find_products"}}`;
    const headers = (method: string, name: string) => ({
      ...current('tools/call', { name })[1],
      'Mcp-Method': method,
    });
    for (const [method, name, status] of [
      ['tools/list', 'find_products', 400],
      ['tools/call', 'get_product', 400],
      ['tools/call', 'find_products', 200],
      ['tools/call', '=?base64?ZmluZF9wcm9kdWN0cw==?=', 200],
      ['tools/call', '=?base64?!!!!?=', 400],
      ['tools/call', '=?base64??=', 400],
    ] as const) {
      const response = await agent.send(body, headers(method, name));
      expect([method, name, response.status]).toEqual([method, name, status]);
    }
    expect(await calls()).toBe(2);
  });

  it('Content-Type は application/json だけ。ほかの文字コードは読まない', async () => {
    const { server, agent } = await setUp();
    for (const [type, status] of [
      ['APPLICATION/JSON', 200],
      ['application/json; charset=utf-8', 200],
      ['application/json ;charset=utf-16', 200],
      ['application/jsonx', 415],
      ['application/json-rpc', 415],
      ['text/plain', 415],
      ['text/plain; application/json', 415],
      ['', 415],
      [null, 415],
    ] as const) {
      // 文字列の本文には、実行環境が text/plain を付けるので、バイト列で送る
      const response = await server.fetch('/mcp', {
        method: 'POST',
        headers: headersOf({ Authorization: `Bearer ${agent.token}`, 'Content-Type': type }),
        body: new TextEncoder().encode(JSON.stringify(LIST)),
      });
      expect([type, response.status]).toEqual([type, status]);
    }
    const utf16 = new Uint8Array(Uint16Array.from(JSON.stringify(FIND).split(''), charCode).buffer);
    const response = await server.fetch('/mcp', {
      method: 'POST',
      headers: headersOf({ Authorization: `Bearer ${agent.token}` }),
      body: utf16,
    });
    expect(response.status).toBe(400);
    expect(await calls()).toBe(0);
  });

  const charCode = (letter: string) => letter.charCodeAt(0);

  it('長さを名乗らずに分けて送る本文も、16 KB を超えれば 413', async () => {
    const { server, agent } = await setUp();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(1024).fill(32));
        if (sent === 64) controller.close();
      },
    });
    const response = await server.fetch('/mcp', {
      method: 'POST',
      headers: headersOf({ Authorization: `Bearer ${agent.token}` }),
      body,
      duplex: 'half',
    } as RequestInit);
    expect(response.status).toBe(413);
  });

  it('道を書き換えても、守りを通らずには届かない', async () => {
    const { server, agent } = await setUp();
    const headers = headersOf({
      Authorization: `Bearer ${agent.token}`,
      Origin: 'https://evil.example',
    });
    for (const path of ['/mcp', '/%6Dcp', '/mcp/', '//mcp', '/MCP', '/mcp%2F', '/./mcp']) {
      const response = await server.fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(LIST),
      });
      expect([path, [403, 404].includes(response.status)]).toEqual([path, true]);
    }
  });
});

describe('回数の境目', () => {
  const limited = async (agent: Agent) => {
    const { text, isError } = await agent.result('find_products');
    return isError && text.includes('朝 9 時');
  };

  it('2 人と 2 つのトークンが同時に呼んでも、1 人の上限と全体の上限を超えない', async () => {
    const made = await setUp({
      AGENT_ACCOUNT_CALL_DAILY_LIMIT: '3',
      AGENT_CALL_DAILY_LIMIT: '5',
    });
    const second = new Agent(made.server, (await connect(made.browser, made.account)).text);
    const other = await another(made);
    const mine = [made.agent, second];
    const results = await Promise.all(
      Array.from({ length: 18 }, async (_, index) => {
        const agent = [...mine, other.agent][index % 3] ?? made.agent;
        return { agent, over: await limited(agent) };
      }),
    );
    const passed = results.filter(({ over }) => !over);
    expect(passed).toHaveLength(5);
    expect(passed.filter(({ agent }) => mine.includes(agent)).length).toBeLessThanOrEqual(3);
    expect(passed.filter(({ agent }) => agent === other.agent).length).toBeLessThanOrEqual(3);
    expect(await calls()).toBe(5);
  });

  it('上限は UTC の 0 時ちょうどに戻る', async () => {
    const made = await setUp({ AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' });
    made.server.time = Date.UTC(2026, 11, 26, 23, 59, 59, 999);
    expect(await limited(made.agent)).toBe(false);
    expect(await limited(made.agent)).toBe(true);
    made.server.time += 1;
    expect(await limited(made.agent)).toBe(false);
    expect(await limited(made.agent)).toBe(true);
  });
});
