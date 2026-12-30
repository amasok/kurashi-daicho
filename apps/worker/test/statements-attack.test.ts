// 使い回す文を壊しにいく (docs/architecture.md の「文を使い回す」)。本物の D1 で、覚えた文に前の人の値や
// 前の設定が残らないことと、覚えた後に変わった許可がすぐ効くことを確かめる。名前と製品は架空のもの
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { changeToken, stopToken } from './support/agent.ts';
import {
  addShared,
  allowMember,
  allowVault,
  connectShared,
  setUpShared,
} from './support/agent-shared.ts';
import { ALLOWED, captureMail, ORIGIN, OTHER_ALLOWED, register, Server } from './support/client.ts';
import { admit, emailOf, Person } from './support/household.ts';
import { Library } from './support/library.ts';
import { addProduct, Agent, connect, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

const all = async (query: string, ...values: unknown[]) =>
  (
    await env.DB.prepare(query)
      .bind(...values)
      .all()
  ).results;
const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();

const productsOf = (vault: string) =>
  all('SELECT * FROM products WHERE vault_id = ? ORDER BY id', vault);
/** トークンの回数と、使った記録 */
const usesOf = async (tokenId: string) => ({
  token: await all('SELECT calls, writes, deletes FROM agent_tokens WHERE id = ?', tokenId),
  used: await all(
    'SELECT sum(reads) AS reads, sum(writes) AS writes, sum(deletes) AS deletes FROM agent_uses WHERE token_id = ?',
    tokenId,
  ),
});

/** 同じサーバーの 2 人。どちらも全部の許可があるエージェントを持ち、製品が 2 つある */
async function twoPeople() {
  const sent = captureMail();
  const server = new Server();
  const person = async (email: string, mark: string) => {
    const { browser, account } = await register(server, sent, email);
    const made = await connect(browser, account, { canDelete: true });
    const agent = new Agent(server, made.text);
    const library = new Library(browser, account);
    const names = [`${mark}の加湿器`, `${mark}の掃除機`] as const;
    const ids = [
      await addProduct(library, account, { name: names[0] }),
      await addProduct(library, account, { name: names[1] }),
    ] as const;
    return { agent, ids, names, mark, tokenId: made.body.id, vault: account.request.vault.id };
  };
  return { server, a: await person(ALLOWED, '甲'), b: await person(OTHER_ALLOWED, '乙') };
}
type One = Awaited<ReturnType<typeof twoPeople>>['a'];

/** 読む・足す・直す・消すを、順に呼ぶ */
const everything = ({ agent, ids, names, mark }: One) =>
  [
    () => agent.result('find_products'),
    () => agent.result('get_product', { id: ids[0] }),
    () => agent.result('add_product', { name: `${mark}の扇風機`, maker: `${mark}社` }),
    () => agent.result('update_product', { id: ids[0], version: 1, price: 100 }),
    () => agent.result('delete_product', { id: ids[1], version: 1, name: names[1] }),
  ] as const;

/** その人の結果と行に、相手のものがない */
async function expectApart(one: One, other: One, texts: readonly string[]) {
  for (const text of texts) {
    expect(text).not.toContain(`${other.mark}の`);
    for (const id of other.ids) expect(text).not.toContain(id);
  }
  const rows = await productsOf(one.vault);
  // はじめの 2 つと、足した 1 つ。消した 1 つは「消したもの」に残る
  expect(rows).toHaveLength(3);
  expect(rows.filter(({ deleted_at: at }) => at !== null).map(({ id }) => id)).toEqual([
    one.ids[1],
  ]);
  expect(rows.find(({ id }) => id === one.ids[0])?.version).toBe(2);
  expect(await usesOf(one.tokenId)).toEqual({
    token: [{ calls: 5, writes: 2, deletes: 1 }],
    used: [{ reads: 2, writes: 2, deletes: 1 }],
  });
}

describe('覚えた文を、次の人が使う', () => {
  it('交互に呼んでも、相手の製品・回数・使った記録に触れない', async () => {
    const { a, b } = await twoPeople();
    const texts: Record<string, string[]> = { 甲: [], 乙: [] };
    const [first, second] = [everything(a), everything(b)];
    for (const [index, call] of first.entries()) {
      for (const [mark, next] of [['甲', call] as const, ['乙', second[index]] as const]) {
        const { text, isError } = (await next?.()) ?? { text: '', isError: true };
        expect([mark, index, isError]).toEqual([mark, index, false]);
        texts[mark]?.push(text);
      }
    }
    await expectApart(a, b, texts.甲 ?? []);
    await expectApart(b, a, texts.乙 ?? []);
  });

  it('2 人が同時に呼んでも、混ざらない', async () => {
    const { a, b } = await twoPeople();
    const results = await Promise.all(
      [a, b].map(async (one) => Promise.all(everything(one).map((call) => call()))),
    );
    for (const found of results) {
      expect(found.map(({ isError }) => isError)).toEqual(Array(5).fill(false));
    }
    const [first = [], second = []] = results.map((found) => found.map(({ text }) => text));
    await expectApart(a, b, first);
    await expectApart(b, a, second);
  });

  it('覚えた文に相手の製品の ID を渡しても、ないものと同じ答えで、何も変わらない', async () => {
    const { a, b } = await twoPeople();
    const theirs = async () => [await productsOf(b.vault), await usesOf(b.tokenId)];
    const before = await theirs();
    // 相手が文を覚えさせた直後と、同じ形
    const calls = (id: string) =>
      [
        ['get_product', { id }],
        ['update_product', { id, version: 1, price: 1 }],
        ['delete_product', { id, version: 1, name: b.names[0] }],
      ] as const;
    for (const [index, [name, input]] of calls(b.ids[0]).entries()) {
      const unknown = calls(crypto.randomUUID())[index]?.[1];
      const asked = await a.agent.result(name, input);
      expect(asked).toEqual(await a.agent.result(name, unknown));
      expect(asked.text).not.toContain('乙の');
    }
    expect(await theirs()).toEqual(before);
  });

  it('共有の保管庫でも、2 つの世帯の値は混ざらず、相手の保管庫は使えない', async () => {
    const first = await setUpShared();
    const { server } = first.owner.browser;
    const owner = await Person.register(server, first.sent, 2);
    const guest = await Person.register(server, first.sent, 3);
    await owner.create();
    await admit(owner, guest);
    await allowVault(owner);
    await allowMember(owner, guest);
    const agent = await connectShared(guest, { canAdd: true, canDelete: true });
    const homes = [
      { agent: first.agent, owner: first.owner, mine: '甲の共有の品', vault: first.vault },
      { agent, owner, mine: '乙の共有の品', vault: owner.vault },
    ];
    for (const home of homes) await addShared(home.owner, { name: home.mine });
    const answers = await Promise.all(
      [...homes, ...homes].map(async (home, index) => ({
        home,
        found: await home.agent.result('find_products', { vault: home.vault }),
        added: await home.agent.result('add_product', {
          vault: home.vault,
          name: `${home.mine.slice(0, 2)}足す${String(index)}`,
        }),
      })),
    );
    for (const { home, found, added } of answers) {
      const other = home.mine.startsWith('甲') ? '乙の' : '甲の';
      expect([found.isError, added.isError]).toEqual([false, false]);
      expect(found.text).toContain(home.mine);
      expect(found.text).not.toContain(other);
    }
    for (const [index, home] of homes.entries()) {
      expect(await productsOf(home.vault)).toHaveLength(3);
      const theirs = homes[1 - index]?.vault;
      const before = await productsOf(theirs ?? '');
      for (const [name, input] of [
        ['find_products', {}],
        ['add_product', { name: '割り込む品' }],
      ] as const) {
        const answer = await home.agent.result(name, { vault: theirs, ...input });
        expect([answer.isError, answer.text]).toEqual([
          true,
          expect.stringContaining('vault_unavailable'),
        ]);
      }
      expect(await productsOf(theirs ?? '')).toEqual(before);
    }
  });
});

const JP = { country: 'JP', asn: 64_500, asOrganization: 'Kumonoue Net' };
const STOCK = {
  kind: 'asset',
  name: '甲のひみつ自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [],
  quotes: [],
};

/** 1 人。エージェントは日本から来る */
async function alone(product: object = { name: '甲のひみつの品' }) {
  const made = await setUp();
  const { browser, account, library, server } = made;
  const connected = await connect(browser, account, { canDelete: true, assetScope: 'all' });
  const agent = new Agent(server, connected.text, JP);
  const id = await addProduct(library, account, product);
  return { ...made, agent, id, tokenId: connected.body.id };
}
type Alone = Awaited<ReturnType<typeof alone>>;

const setting = ({ browser, account }: Alone, allowed: boolean, name = 'people') =>
  browser.send('/api/agent/vault', {
    method: 'PUT',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      setting: name,
      allowed,
      ...(allowed && { authKey: account.request.authKey }),
    }),
  });

/**
 * `matching` の文を含む、次の batch の直前に 1 度だけ割り込む。割り込んだ操作が流す batch は、そのまま通す。
 * 返る関数は、割り込んだことを確かめて、DB を戻す
 */
function interrupt(server: Server, matching: RegExp, action: () => Promise<unknown>) {
  const { DB } = server.env;
  const marked = new WeakSet<object>();
  let fired = false;
  server.env.DB = {
    prepare: (query: string) => {
      const statement = DB.prepare(query);
      if (!matching.test(query)) return statement;
      return {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          marked.add(bound);
          return bound;
        },
      };
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (!fired && statements.some((statement) => marked.has(statement))) {
        fired = true;
        await action();
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
  return () => {
    server.env.DB = DB;
    expect(fired).toBe(true);
  };
}

/** 製品を読む文と、書く文 */
const READING = /from "?products"?\b/i;
const WRITING = /insert into "?product_writes/i;

/**
 * 1 回目で文を覚えた後、確かめ終わって製品を読むまでの間に許可を変える。覚えた文の条件で断り、次の要求でも断る
 */
async function changedWhileReading(
  made: { readonly server: Server; readonly agent: Agent },
  input: object,
  change: () => Promise<unknown>,
  secret: string,
) {
  const { server, agent } = made;
  for (const [name, asked] of [
    ['get_product', input],
    ['find_products', 'vault' in input ? { vault: input.vault } : {}],
  ] as const) {
    const first = await agent.result(name, asked);
    expect([name, first.isError]).toEqual([name, false]);
    expect(first.text).toContain(secret);
  }
  const done = interrupt(server, READING, change);
  // トークンごと使えなくなれば 401、ほかは道具の断り
  const during = await agent.call('get_product', input);
  done();
  const text = await during.text();
  expect(text).not.toContain(secret);
  expect(during.status === 401 || text.includes('"isError":true')).toBe(true);
  const after = await agent.call('get_product', input);
  expect(await after.text()).not.toContain(secret);
}

describe('覚えた後に許可が変わる', () => {
  it.each<[string, (made: Alone) => Promise<unknown>]>([
    ['トークンを止める', ({ browser, tokenId }) => stopToken(browser, tokenId)],
    [
      // 画面から止めると鍵の包みも消えるので、止めた印だけでも断ることを別に確かめる
      '止めた印が付く',
      ({ tokenId }) => run('UPDATE agent_tokens SET stopped_at = 1 WHERE id = ?', tokenId),
    ],
    [
      '一時停止する',
      async ({ browser, tokenId }) => {
        expect((await changeToken(browser, tokenId, { change: 'pause' })).status).toBe(204);
      },
    ],
    [
      'いつもの国が変わる',
      ({ tokenId }) => run("UPDATE agent_tokens SET countries = 'US' WHERE id = ?", tokenId),
    ],
    [
      '自分の保管庫を使わせない',
      async (made) => {
        expect((await setting(made, false, 'access')).status).toBe(204);
      },
    ],
  ])('読んでいる途中で「%s」と、覚えた文でも断る', async (_, change) => {
    const made = await alone();
    await changedWhileReading(made, { id: made.id }, () => change(made), '甲のひみつの品');
  });

  it('資産を見せる範囲を狭めると、覚えた文でも断る', async () => {
    const made = await alone(STOCK);
    const narrow = async () => {
      const change = { change: 'assets', scope: 'none' };
      expect((await changeToken(made.browser, made.tokenId, change)).status).toBe(204);
    };
    await changedWhileReading(made, { id: made.id }, narrow, '甲のひみつ自動車');
  });

  it('「人」の設定を切ると、覚えた文でも断る', async () => {
    const made = await alone({ kind: 'person', name: '甲の架空の花子', deadlines: [] });
    expect((await setting(made, true)).status).toBe(204);
    const off = async () => {
      expect((await setting(made, false)).status).toBe(204);
    };
    await changedWhileReading(made, { id: made.id }, off, '甲の架空の花子');
  });

  it('共有から外すと、覚えた文でも断り、残った人は同じ形で読める', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    const { server } = owner.browser;
    const id = await addShared(owner, { name: '甲の共有の品' });
    const remove = () => owner.remove(guest);
    await changedWhileReading({ server, agent }, { vault, id }, remove, '甲の共有の品');
    // 外すと鍵が替わるので、残った人はつなぎ直す。文の形は同じ
    const owners = await connectShared(owner);
    expect((await owners.result('get_product', { vault, id })).text).toContain('甲の共有の品');
  });

  it.each<[string, string, (tokenId: string) => Promise<unknown>]>([
    [
      '足す許可がなくなる',
      'add_product',
      (id) => run('UPDATE agent_tokens SET can_add = 0 WHERE id = ?', id),
    ],
    [
      '直す許可がなくなる',
      'update_product',
      (id) => run('UPDATE agent_tokens SET can_add = 0 WHERE id = ?', id),
    ],
    [
      '消す許可がなくなる',
      'delete_product',
      (id) => run('UPDATE agent_tokens SET can_delete = 0 WHERE id = ?', id),
    ],
  ])('書く直前に「%s」と、覚えた文でも書かない', async (_, tool, revoke) => {
    const made = await alone();
    const { server, agent, account, tokenId } = made;
    const vault = account.request.vault.id;
    const second = await addProduct(made.library, account, { name: '甲の 2 つ目' });
    const inputOf = (id: string, name: string, label: string) =>
      ({
        add_product: { name: label },
        update_product: { id, version: 1, price: 5 },
        delete_product: { id, version: 1, name },
      })[tool];
    // 1 回目で、書く文を覚える
    const first = await agent.result(tool, inputOf(made.id, '甲のひみつの品', '甲の足す品'));
    expect(first.isError).toBe(false);
    const before = await productsOf(vault);
    const done = interrupt(server, WRITING, () => revoke(tokenId));
    const during = await agent.result(tool, inputOf(second, '甲の 2 つ目', '甲の後の品'));
    done();
    expect(during.isError).toBe(true);
    expect(await productsOf(vault)).toEqual(before);
  });

  it('書く直前に「見るだけ」に下げると、覚えた文でも書かない', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    const { server } = owner.browser;
    const [one, two] = [await addShared(owner), await addShared(owner)];
    const update = (id: string) =>
      agent.result('update_product', { vault, id, version: 1, price: 2 });
    expect((await update(one)).isError).toBe(false);
    const before = await productsOf(vault);
    const done = interrupt(server, WRITING, () => owner.setRole(guest, 'view'));
    expect((await update(two)).isError).toBe(true);
    done();
    expect(await productsOf(vault)).toEqual(before);
  });

  it('全部の許可があるトークンが覚えた形を、許可のないトークンは使えない', async () => {
    const { server, browser, account, library, agent } = await setUp();
    const strong = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
    const weak = new Agent(
      server,
      (await connect(browser, account, { canAdd: false, canDelete: false })).text,
    );
    const id = await addProduct(library, account, { name: '甲の品' });
    const second = await addProduct(library, account, { name: '甲の 2 つ目' });
    expect((await agent.result('add_product', { name: '甲の足す品' })).isError).toBe(false);
    expect((await strong.result('update_product', { id, version: 1, price: 1 })).isError).toBe(
      false,
    );
    const last = { id, version: 2, name: '甲の品' };
    expect((await strong.result('delete_product', last)).isError).toBe(false);
    const before = await productsOf(account.request.vault.id);
    for (const [name, input] of [
      ['add_product', { name: '甲の断る品' }],
      ['update_product', { id: second, version: 1, price: 1 }],
      ['delete_product', { id: second, version: 1, name: '甲の 2 つ目' }],
    ] as const) {
      const answer = await (await weak.call(name, input)).json();
      expect(answer).toHaveProperty('error');
    }
    expect(await productsOf(account.request.vault.id)).toEqual(before);
    expect((await weak.result('find_products')).isError).toBe(false);
  });
});

/** 同じ D1 と同じ isolate で、設定だけが違うサーバー */
function withSettings(server: Server, settings: Partial<Record<keyof Env, string>>): Server {
  const other = new Server();
  Object.assign(other.env, server.env, settings);
  other.time = server.time;
  return other;
}

/** 呼べる回数と書ける回数を、本人も運営者もこの値にする */
const limits = (calls: number, writes: number, deletes = 100) => ({
  AGENT_ACCOUNT_CALL_DAILY_LIMIT: String(calls),
  AGENT_OPERATOR_CALL_DAILY_LIMIT: String(calls),
  AGENT_ACCOUNT_WRITE_DAILY_LIMIT: String(writes),
  AGENT_OPERATOR_WRITE_DAILY_LIMIT: String(writes),
  AGENT_ACCOUNT_DELETE_DAILY_LIMIT: String(deletes),
});

const refused = async (agent: Agent, name: string, input: object = {}) =>
  (await agent.result(name, input)).isError;

describe('上限の違う設定を、順に使う', () => {
  it('呼べる回数は、その要求の設定 (1 人・アプリ全体) だけで決まる', async () => {
    const { server, made } = await setUp();
    const on = (settings: Partial<Record<keyof Env, string>>) =>
      new Agent(withSettings(server, settings), made.text);
    const own = (count: number) => on({ ...limits(count, 100), AGENT_CALL_DAILY_LIMIT: '100' });
    const inAll = (count: number) =>
      on({ ...limits(100, 100), AGENT_CALL_DAILY_LIMIT: String(count) });
    const steps: [Agent, boolean][] = [
      [own(1), false],
      [own(1), true],
      [own(3), false],
      [own(1), true],
      [own(3), false],
      [own(3), true],
      [inAll(3), true],
      [inAll(4), false],
      [inAll(100), false],
      [inAll(4), true],
    ];
    const found = [];
    for (const [agent] of steps) found.push(await refused(agent, 'find_products'));
    expect(found).toEqual(steps.map(([, isRefused]) => isRefused));
  });

  it('1 人の回数は、覚えた文でも人ごとに数える', async () => {
    const { sent, server, made } = await setUp();
    const other = await register(server, sent, OTHER_ALLOWED);
    const theirs = await connect(other.browser, other.account);
    const settings = { ...limits(2, 100), AGENT_CALL_DAILY_LIMIT: '100' };
    const on = (token: string) => new Agent(withSettings(server, settings), token);
    const found = [];
    for (const token of [made.text, made.text, made.text, theirs.text, theirs.text, theirs.text]) {
      found.push(await refused(on(token), 'find_products'));
    }
    expect(found).toEqual([false, false, true, false, false, true]);
  });

  it('足す・消すの回数と、運営者の数も、前の設定が残らない', async () => {
    const { server, account, library } = await setUp();
    const strong = await connect(library.browser, account, { canDelete: true });
    const ids = [
      await addProduct(library, account, { name: '甲の品 1' }),
      await addProduct(library, account, { name: '甲の品 2' }),
    ];
    const on = (settings: Partial<Record<keyof Env, string>>) =>
      new Agent(withSettings(server, { ...limits(100, 100), ...settings }), strong.text);
    const add = (settings: Partial<Record<keyof Env, string>>, name: string) =>
      refused(on(settings), 'add_product', { name });
    const writes = (count: number) => limits(100, count);
    expect(await add(writes(1), '甲の足す 1')).toBe(false);
    expect(await add(writes(1), '甲の足す 2')).toBe(true);
    expect(await add(writes(2), '甲の足す 3')).toBe(false);
    expect(await add(writes(1), '甲の足す 4')).toBe(true);
    // 運営者の数。秘密の値から外すと、ふつうの数になる
    const operator = { ...writes(2), AGENT_OPERATOR_WRITE_DAILY_LIMIT: '3' };
    expect(await add({ ...operator, EMAIL_RECIPIENT_ALLOWLIST: '' }, '甲の足す 5')).toBe(true);
    expect(await add(operator, '甲の足す 6')).toBe(false);
    const remove = (count: number, index: number) =>
      refused(on(limits(100, 100, count)), 'delete_product', {
        ...{ id: ids[index], version: 1 },
        name: `甲の品 ${String(index + 1)}`,
      });
    expect(await remove(1, 0)).toBe(false);
    expect(await remove(1, 1)).toBe(true);
    expect(await remove(2, 1)).toBe(false);
  });

  it('共有の保管庫に書ける数 (アプリ全体・運営者) も、その要求の設定で決まる', async () => {
    const { owner, vault, agent } = await setUpShared(
      {},
      { EMAIL_RECIPIENT_ALLOWLIST: [0, 1].map(emailOf).join() },
    );
    const { server } = owner.browser;
    const operators = await connectShared(owner, { canAdd: true });
    let made = 0;
    const add = (by: Agent, all: number, forOperator: number) => {
      const settings = {
        // オーナーだけが運営者
        EMAIL_RECIPIENT_ALLOWLIST: emailOf(0),
        AGENT_SHARED_WRITE_DAILY_LIMIT: String(all),
        AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: String(forOperator),
      };
      made += 1;
      return refused(new Agent(withSettings(server, settings), by.token), 'add_product', {
        vault,
        name: `甲の共有の足す ${String(made)}`,
      });
    };
    expect(await add(agent, 1, 1)).toBe(false);
    expect(await add(agent, 1, 1)).toBe(true);
    expect(await add(operators, 9, 1)).toBe(true);
    expect(await add(operators, 9, 2)).toBe(false);
    expect(await add(agent, 2, 9)).toBe(true);
    expect(await add(agent, 3, 1)).toBe(false);
    expect(await add(operators, 3, 9)).toBe(true);
  });
});

/** 覚えた文がない、読み込み直した API で呼ぶ */
async function reload(server: Server) {
  vi.resetModules();
  const { createApp } = await import('../src/app/create-app.ts');
  const app = createApp(() => server.time);
  server.fetch = async (path, init) => {
    const context = createExecutionContext();
    const response = await app.request(`${ORIGIN}${path}`, init, server.env, context);
    await waitOnExecutionContext(context);
    return response;
  };
}

describe('文を覚える前と後', () => {
  it('読む・書く行と、流す文は変わらない', async () => {
    const { DB, written, read } = meteredD1(env.DB);
    let texts: string[] = [];
    const counted = {
      prepare: (query: string) => {
        texts.push(query);
        return DB.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => DB.batch(statements),
    } as unknown as D1Database;
    const { server, account, library } = await setUp({ DB: counted });
    const id = await addProduct(library, account, { name: '甲の品' });
    const token = await connect(library.browser, account, { canDelete: true });
    const agent = new Agent(server, token.text, JP);
    let version = 1;
    const update = () => {
      version += 1;
      return agent.result('update_product', { id, version: version - 1, price: version });
    };
    const calls = {
      find_products: () => agent.result('find_products'),
      get_product: () => agent.result('get_product', { id }),
      update_product: update,
    };
    for (const [name, call] of Object.entries(calls)) {
      const measure = async () => {
        texts = [];
        const [w, r] = [written(), read()];
        expect([name, (await call()).isError]).toEqual([name, false]);
        return { written: written() - w, read: read() - r, texts };
      };
      // その日の使った記録などを先に作る
      await reload(server);
      await measure();
      await reload(server);
      const cold = await measure();
      const warm = await measure();
      expect([name, warm]).toEqual([name, cold]);
      expect(cold.texts.length).toBeGreaterThan(3);
    }
  });
});
