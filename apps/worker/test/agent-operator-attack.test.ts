// 運営者の上限を、同時の要求・ほかの人・切り離したアカウント・許可リストの書き方で越えようとする
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { newToken, stopToken, TOKENS } from './support/agent.ts';
import { connectShared, setUpShared } from './support/agent-shared.ts';
import { ALLOWED, count, register } from './support/client.ts';
import { emailOf } from './support/household.ts';
import { Agent, connect, rpc } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { ADDED, allow, setUpOperator } from './support/people.ts';
import { confirmReset, DAY, requestReset } from './support/reset.ts';

type Overrides = Parameters<typeof setUpOperator>[0];

const ROOMY = {
  AGENT_ACCOUNT_CALL_DAILY_LIMIT: '100',
  AGENT_OPERATOR_CALL_DAILY_LIMIT: '100',
};
const CALLS = {
  AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1',
  AGENT_OPERATOR_CALL_DAILY_LIMIT: '3',
  AGENT_CALL_DAILY_LIMIT: '100',
};
const WRITES = {
  ...ROOMY,
  AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1',
  AGENT_OPERATOR_WRITE_DAILY_LIMIT: '3',
};

async function start(overrides: Overrides) {
  const made = await setUpOperator(overrides);
  const { server, operator, account } = made;
  const token = await connect(operator, account);
  return { ...made, token, own: new Agent(server, token.text) };
}

type Result = Promise<{ isError: boolean }>;

/** 同時に呼んで、断られなかった数 */
async function together(times: number, call: () => Result) {
  const results = await Promise.all(Array.from({ length: times }, call));
  return results.filter(({ isError }) => !isError).length;
}
/** 同時の書き込みは「ほかの変更と重なりました」で断られることがあるので、何度も同時に呼ぶ */
async function rounds(call: () => Result) {
  let done = 0;
  for (let round = 0; round < 6; round += 1) done += await together(4, call);
  return done;
}
async function inTurn(times: number, call: () => Result) {
  let done = 0;
  for (let index = 0; index < times; index += 1) if (!(await call()).isError) done += 1;
  return done;
}
const find = (agent: Agent) => () => agent.result('find_products');
const add =
  (agent: Agent, more: object = {}) =>
  () =>
    agent.result('add_product', { name: `架空の品 ${crypto.randomUUID()}`, ...more });

const statusOf = async (agent: Agent) => (await agent.call('find_products')).status;

describe('同時に呼ぶ', () => {
  it('道具を呼ぶ回数は、2 つのトークンを合わせても運営者の上限で止まる', async () => {
    const { server, operator, account, own } = await start(CALLS);
    const second = new Agent(server, (await connect(operator, account)).text);
    const done = await Promise.all([together(8, find(own)), together(8, find(second))]);
    expect(done[0] + done[1]).toBe(3);
  });

  it('足す回数は、運営者の上限で止まる', async () => {
    const { own } = await start(WRITES);
    expect(await rounds(add(own))).toBe(3);
    expect(await count('products')).toBe(3);
  });

  it('消す回数は、運営者でもふつうの上限で止まる', async () => {
    const { server, operator, account } = await start({
      ...ROOMY,
      AGENT_ACCOUNT_DELETE_DAILY_LIMIT: '1',
      AGENT_OPERATOR_WRITE_DAILY_LIMIT: '100',
      AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '100',
    });
    const made = await connect(operator, account, { canDelete: true });
    const agent = new Agent(server, made.text);
    expect(await inTurn(3, add(agent))).toBe(3);
    const { products } = await agent.read('find_products');
    const targets = [...products];
    await Promise.all(
      targets.map(({ id, name }) => agent.result('delete_product', { id, version: 1, name })),
    );
    for (const { id, name } of targets) {
      await agent.result('delete_product', { id, version: 1, name });
    }
    expect(await count('products', 'deleted_at IS NOT NULL')).toBe(1);
  });

  it('共有の保管庫では、運営者は手前の数まで、合わせてアプリ全体の数まで', async () => {
    const { owner, vault, agent } = await setUpShared(
      {},
      {
        EMAIL_RECIPIENT_ALLOWLIST: [0, 1].map(emailOf).join(),
        AGENT_SHARED_WRITE_DAILY_LIMIT: '4',
        AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: '2',
      },
    );
    const operators = await connectShared(owner, { canAdd: true });
    owner.browser.server.env.EMAIL_RECIPIENT_ALLOWLIST = emailOf(0);
    const [mine, theirs] = await Promise.all([
      rounds(add(operators, { vault })),
      rounds(add(agent, { vault })),
    ]);
    expect(mine).toBeLessThanOrEqual(2);
    expect(mine + theirs).toBe(4);
    expect(await count('products')).toBe(4);
  });
});

it('運営者の共有の保管庫を使う、ほかの人のエージェントは、ふつうの上限で止まる', async () => {
  const { owner, guest, vault, agent } = await setUpShared(
    {},
    { EMAIL_RECIPIENT_ALLOWLIST: [0, 1].map(emailOf).join(), ...WRITES },
  );
  owner.browser.server.env.EMAIL_RECIPIENT_ALLOWLIST = emailOf(0);
  expect(await inTurn(3, add(agent, { vault }))).toBe(1);
  // 自分だけの保管庫でも、同じ数を使う
  expect(await inTurn(2, add(agent))).toBe(0);
  // 運営者のエージェントは、同じ保管庫で多く書ける
  const operators = await connectShared(owner, { canAdd: true });
  expect(await inTurn(4, add(operators, { vault }))).toBe(3);
  expect(guest.id).not.toBe(owner.id);
});

describe('切り離したアカウントと、無効にしたアカウント', () => {
  it('作り直す前のトークンは使えず、作り直した後のトークンは運営者の上限になる', async () => {
    const { server, sent, own } = await start(CALLS);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const { browser, account } = await confirmReset(server, sent);
    expect(await statusOf(own)).toBe(401);
    const next = new Agent(server, (await connect(browser, account)).text);
    expect(await inTurn(5, find(next))).toBe(3);
    expect(await statusOf(own)).toBe(401);
  });

  it('無効にしたアカウントのトークンは使えない', async () => {
    const { own } = await start(CALLS);
    expect((await find(own)()).isError).toBe(false);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1').run();
    expect(await statusOf(own)).toBe(401);
    expect(await count('agent_tokens', 'calls = 1')).toBe(1);
  });
});

describe('許可リストの書き方', () => {
  it.each(['', '   ', ',,,', 'user@example', 'user@example.com.evil.example'])(
    '%j では、だれも運営者にならない',
    async (allowlist) => {
      const { server, own } = await start(CALLS);
      server.env.EMAIL_RECIPIENT_ALLOWLIST = allowlist;
      expect(await inTurn(3, find(own))).toBe(1);
    },
  );

  it('大文字・前後の空白・重なりがあっても、同じ人とみなす', async () => {
    const { server, own } = await start(CALLS);
    server.env.EMAIL_RECIPIENT_ALLOWLIST = ` ${ALLOWED.toUpperCase()} ,${ALLOWED}`;
    expect(await inTurn(5, find(own))).toBe(3);
  });

  it('画面から足しただけの人は、ふつうの上限', async () => {
    const { server, sent, operator, account } = await start(CALLS);
    await allow(operator, account);
    const other = await register(server, sent, ADDED);
    const theirs = new Agent(server, (await connect(other.browser, other.account)).text);
    expect(await inTurn(3, find(theirs))).toBe(1);
  });
});

describe('止めたトークンと、作り直したトークン', () => {
  it('呼ぶ回数と足す回数を、足して数える', async () => {
    const { server, operator, account, token, own } = await start({
      ...WRITES,
      AGENT_OPERATOR_CALL_DAILY_LIMIT: '4',
    });
    expect(await inTurn(2, add(own))).toBe(2);
    expect((await stopToken(operator, token.body.id)).status).toBe(204);
    const made = await newToken(account);
    expect((await operator.post(TOKENS, made.body)).status).toBe(204);
    const next = new Agent(server, made.text);
    // 足せるのは残りの 1 回。呼べるのは残りの 2 回
    expect(await inTurn(2, add(next))).toBe(1);
    expect((await find(next)()).isError).toBe(true);
    expect(await count('products')).toBe(3);
  });

  it('呼ぶ上限の後は、同時に呼んでも 1 行も書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { own } = await start({ ...CALLS, DB });
    expect(await inTurn(3, find(own))).toBe(3);
    const before = written();
    expect(await together(5, find(own))).toBe(0);
    expect(written() - before).toBe(0);
  });

  it('足す上限の後は、呼んだ回数のほかは書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { own } = await start({ ...WRITES, DB });
    expect(await inTurn(3, add(own))).toBe(3);
    let before = written();
    await find(own)();
    const callOnly = written() - before;
    before = written();
    expect((await add(own)()).isError).toBe(true);
    expect(written() - before).toBe(callOnly);
    expect(await count('products')).toBe(3);
  });

  it('共有の手前の数に達した後、運営者の分は、呼んだ回数のほかは書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { owner, vault } = await setUpShared(
      {},
      {
        DB,
        EMAIL_RECIPIENT_ALLOWLIST: [0, 1].map(emailOf).join(),
        AGENT_SHARED_WRITE_DAILY_LIMIT: '4',
        AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: '1',
      },
    );
    const operators = await connectShared(owner, { canAdd: true });
    expect((await add(operators, { vault })()).isError).toBe(false);
    let before = written();
    await find(operators)();
    const callOnly = written() - before;
    before = written();
    expect((await add(operators, { vault })()).isError).toBe(true);
    expect(written() - before).toBe(callOnly);
    expect(await count('products')).toBe(1);
  });
});

describe('応答とログ', () => {
  const captured = () => {
    const lines: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => (arg instanceof Error ? String(arg.stack) : arg)));
      });
    }
    return () => JSON.stringify(lines);
  };
  const hmacOf = async () =>
    (await env.DB.prepare('SELECT email_hmac AS hmac FROM accounts').first<{ hmac: string }>())
      ?.hmac ?? '';

  it('道具の一覧は、運営者でもそうでなくても同じ。どの応答にもログにも出さない', async () => {
    const logs = captured();
    const { server, own } = await start(CALLS);
    const hmac = await hmacOf();
    const textOf = async (method: string) => (await own.send(rpc(method))).text();
    const listed = await textOf('tools/list');
    const bodies = [listed, await textOf('server/discover')];
    for (let index = 0; index < 4; index += 1) bodies.push((await find(own)()).text);
    server.env.EMAIL_RECIPIENT_ALLOWLIST = '';
    expect(await textOf('tools/list')).toBe(listed);
    bodies.push((await find(own)()).text);
    expect(hmac.length).toBeGreaterThan(20);
    for (const text of [...bodies, logs()]) {
      expect(text).not.toContain(hmac);
      expect(text).not.toMatch(/example\.com|isOperator|運営者/);
    }
  });

  it('運営者を確かめる文が失敗しても、アドレスも HMAC も出ない', async () => {
    const logs = captured();
    const { server, own } = await start(CALLS);
    const hmac = await hmacOf();
    const { DB } = server.env;
    let failed = 0;
    server.env.DB = {
      prepare: (query: string) => {
        if (!query.includes('json_each')) return DB.prepare(query);
        failed += 1;
        throw new Error('D1 is unavailable');
      },
      batch: (statements: D1PreparedStatement[]) => DB.batch(statements),
    } as unknown as D1Database;
    const response = await own.call('find_products');
    const body = await response.text();
    expect(failed).toBeGreaterThan(0);
    expect(response.status).toBeGreaterThanOrEqual(500);
    for (const text of [body, logs()]) {
      expect(text).not.toContain(hmac);
      expect(text).not.toMatch(/example\.com|json_each/);
    }
  });
});
