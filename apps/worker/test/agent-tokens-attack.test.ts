// エージェントのトークンを壊しにいく: 同時の要求、途中の失敗、境目
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { idsOf, newToken, stopToken, TOKENS } from './support/agent.ts';
import {
  type Account,
  base64Url,
  Browser,
  captureMail,
  count,
  expectError,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
} from './support/client.ts';
import { DAY, subjects } from './support/reset.ts';

const END_OTHERS = '/api/identity/sessions/end-others';

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = new Server(overrides);
  return { sent, server, ...(await register(server, sent)) };
}

async function connect(browser: Browser, account: Account) {
  const made = await newToken(account);
  expect((await browser.post(TOKENS, made.body)).status).toBe(204);
  return made;
}

const wraps = () => count('vault_key_wraps', "holder_kind = 'agent'");
const live = () => count('agent_tokens', 'stopped_at IS NULL');
const connectedMails = (sent: Parameters<typeof subjects>[0]) =>
  subjects(sent).filter((subject) => subject === 'くらし台帳にエージェントをつなぎました').length;

/** `when` の書き込みを失敗させる。batch の途中で落ちた形になる */
async function breaking(when: string, work: () => Promise<void>) {
  await env.DB.prepare(
    `CREATE TRIGGER attack_break BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'broken'); END`,
  ).run();
  try {
    await work();
  } finally {
    await env.DB.prepare('DROP TRIGGER attack_break').run();
  }
}

describe('同時に送る', () => {
  it('同じ内容を同時に送っても、作るのも知らせるのも 1 回で、どれも成功にする', async () => {
    const { sent, browser, account } = await setUp();
    const { body } = await newToken(account);
    const statuses = await Promise.all(
      Array.from({ length: 6 }, async () => (await browser.copy().post(TOKENS, body)).status),
    );
    expect(statuses).toEqual([204, 204, 204, 204, 204, 204]);
    expect([await live(), await wraps()]).toEqual([1, 1]);
    await vi.waitFor(() => {
      expect(connectedMails(sent)).toBe(1);
    });
  });

  it('同じ ID で違う中身を同時に送ると、1 つだけ通る', async () => {
    const { sent, browser, account } = await setUp();
    const { body } = await newToken(account);
    const other = { ...(await newToken(account)).body, id: body.id };
    const statuses = await Promise.all(
      [body, other].map(async (one) => (await browser.copy().post(TOKENS, one)).status),
    );
    expect(statuses.sort()).toEqual([204, 400]);
    expect([await live(), await wraps()]).toEqual([1, 1]);
    await vi.waitFor(() => {
      expect(connectedMails(sent)).toBe(1);
    });
  });

  it('ほかのログインで作るのと「ほかをすべてログアウト」が重なっても、トークンは残らない', async () => {
    const { sent, server, browser, account } = await setUp();
    server.time += 60 * 60_000;
    const second = new Browser(server);
    await second.signIn(sent);
    const { authKey } = account.request;
    await sessionOf(await second.post('/api/identity/unlock/auth-key', { authKey, device: null }));
    const bodies = await Promise.all(Array.from({ length: 3 }, () => newToken(account)));
    const [ended] = await Promise.all([
      browser.post(END_OTHERS, { authKey }),
      ...bodies.map(({ body }) => second.copy().post(TOKENS, body)),
    ]);
    expect(ended.status).toBe(204);
    expect([await live(), await wraps()]).toEqual([0, 0]);
  });

  it('止めるのと送り直しが重なっても、止めたままになる', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    await Promise.all([
      browser.copy().post(TOKENS, body),
      stopToken(browser.copy(), body.id),
      browser.copy().post(TOKENS, body),
    ]);
    expect([await live(), await wraps()]).toEqual([0, 0]);
  });

  it('止めたものを別の中身で送り直して、生き返らせることも、置き換えることもできない', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    await stopToken(browser, body.id);
    const other = (await newToken(account)).body;
    for (const revived of [
      { ...other, id: body.id },
      { ...other, lookup: body.lookup },
    ]) {
      await expectError(await browser.post(TOKENS, revived), 400, 'invalid_request');
    }
    expect([await count('agent_tokens'), await wraps()]).toEqual([1, 0]);
  });

  it('ほかの人の探すための値を使っても、書けず、持ち主のものは変わらない', async () => {
    const { sent, server, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const other = await register(server, sent, OTHER_ALLOWED);
    const stolen = { ...(await newToken(other.account)).body, lookup: body.lookup };
    await expectError(await other.browser.post(TOKENS, stolen), 400, 'invalid_request');
    expect(await idsOf(other.browser)).toEqual([]);
    expect([await idsOf(browser), await wraps()]).toEqual([[body.id], 1]);
  });
});

describe('途中で失敗する', () => {
  it.each(['INSERT ON agent_tokens', 'INSERT ON vault_key_wraps', 'INSERT ON notices'])(
    '作る途中の %s が落ちたら、何も残らず、知らせず、ログに秘密も出ない',
    async (when) => {
      const { sent, browser, account } = await setUp();
      const made = await newToken(account);
      const mails = sent.length;
      const notices = await count('notices');
      const logged: unknown[] = [];
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          logged.push(args);
        }),
      );
      await breaking(when, async () => {
        const response = await browser.post(TOKENS, made.body);
        expect(response.status).toBe(500);
        const text = await response.text();
        for (const spy of spies) spy.mockRestore();
        const output = `${JSON.stringify(logged)}${text}`;
        const { authKey, lookup, keyWrap, name } = made.body;
        for (const secret of [authKey, lookup, keyWrap, name, made.text]) {
          expect(output).not.toContain(secret);
        }
      });
      expect([await count('agent_tokens'), await wraps(), await count('notices')]).toEqual([
        0,
        0,
        notices,
      ]);
      expect(sent).toHaveLength(mails);
    },
  );

  it('包みを消せなければ、止めたことにもしない', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    await breaking('DELETE ON vault_key_wraps', async () => {
      expect((await stopToken(browser, body.id)).status).toBe(500);
    });
    expect([await live(), await wraps()]).toEqual([1, 1]);
    expect((await stopToken(browser, body.id)).status).toBe(204);
  });

  it('エージェントを止められなければ、「ほかをすべてログアウト」も成功にしない', async () => {
    const { sent, server, browser, account } = await setUp();
    await connect(browser, account);
    server.time += 60 * 60_000;
    await new Browser(server).signIn(sent);
    const sessions = await count('sessions');
    await breaking('UPDATE ON agent_tokens', async () => {
      const response = await browser.post(END_OTHERS, { authKey: account.request.authKey });
      expect(response.status).toBe(500);
    });
    expect([await count('sessions'), await live(), await wraps()]).toEqual([sessions, 1, 1]);
    expect(await count('notices', "kind = 'other-sessions-ended'")).toBe(0);
  });
});

describe('境目', () => {
  it('期限のちょうどに達したものは数に入れず、その 1 ミリ秒前は入れる', async () => {
    const { server, browser, account } = await setUp();
    for (let index = 0; index < 5; index += 1) await connect(browser, account);
    const made = server.time;
    await env.DB.prepare('UPDATE agent_tokens SET expires_at = ? WHERE id = ?')
      .bind(made + 1000, (await idsOf(browser))[0])
      .run();
    const { body } = await newToken(account);
    server.time = made + 999;
    await expectError(await browser.post(TOKENS, body), 409, 'agent_token_limit_reached');
    server.time = made + 1000;
    expect(await idsOf(browser)).toHaveLength(4);
    expect((await browser.post(TOKENS, body)).status).toBe(204);
  });

  it('1 日の数は、UTC の日付が変わる瞬間に戻る', async () => {
    const { server, browser, account } = await setUp({ AGENT_TOKEN_DAILY_LIMIT: '1' });
    const midnight = (Math.floor(server.time / DAY) + 1) * DAY;
    await connect(browser, account);
    const { body } = await newToken(account);
    server.time = midnight - 1;
    await expectError(await browser.post(TOKENS, body), 429, 'daily_limit_reached');
    server.time = midnight;
    expect((await browser.post(TOKENS, body)).status).toBe(204);
  });

  it.each(['%27%20OR%201%3D1%20--', '..%2F..%2Fidentity', '%00', 'a'.repeat(2000)])(
    '止める ID に %s を入れても、何も止まらない',
    async (id) => {
      const { browser, account } = await setUp();
      await connect(browser, account);
      expect((await stopToken(browser, id)).status).toBe(404);
      expect([await live(), await wraps()]).toEqual([1, 1]);
    },
  );

  it.each(['authKey', 'lookup'] as const)('短い %s は、書く前に断る', async (key) => {
    const { browser, account } = await setUp();
    const { body } = await newToken(account);
    const short = base64Url(crypto.getRandomValues(new Uint8Array(31)));
    await expectError(
      await browser.post(TOKENS, { ...body, [key]: short }),
      400,
      'invalid_request',
    );
    expect(await count('agent_tokens')).toBe(0);
  });
});
