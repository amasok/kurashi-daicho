// エージェントのトークン (docs/stage-4.md の「トークン」)
import {
  type AuthKey,
  decryptRecord,
  hashAuthKey,
  importVaultKey,
  recordKeyFromVaultKey,
  unwrapSecret,
  wrappingKeyFromAgentToken,
} from '@torisetsu/crypto';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { idsOf, listTokens, NAME, newToken, stopToken, TOKENS } from './support/agent.ts';
import { deleteOldTokens } from '../src/app/cleanup.ts';
import { agentDependencies } from '../src/app/dependencies/agent.ts';
import { newNotice } from '../src/contexts/identity/application/notice.ts';
import {
  type Account,
  addPasskey,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  dump,
  expectError,
  OTHER_ALLOWED,
  register,
  openHousehold,
  Server,
  sessionOf,
} from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import { comeBack, DAY, remake, RESTORE, runDaily, subjects } from './support/reset.ts';

const CONNECTED = 'くらし台帳にエージェントをつなぎました';
const MINUTE = 60_000;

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

describe('作る', () => {
  it('包みと一緒に書き、本人に知らせ、トークンから保管庫の鍵を開ける', async () => {
    const { sent, server, browser, account } = await setUp();
    const { token, body } = await connect(browser, account);

    expect(await listTokens(browser)).toEqual({
      creatable: true,
      tokens: [
        {
          id: body.id,
          name: body.name,
          vaultId: body.vaultId,
          keyVersion: 1,
          canAdd: true,
          canDelete: false,
          createdAt: server.time,
          expiresAt: server.time + 90 * DAY,
          lastUsedOn: null,
          assetScope: 'all',
          rest: { paused: null, idleDays: null, triedOn: null, isOutdated: false },
          places: { anywhere: false, countries: null, blocked: [] },
        },
      ],
    });
    expect(subjects(sent).filter((subject) => subject === CONNECTED)).toHaveLength(1);
    expect(await count('notices')).toBe(0);

    const row = await env.DB.prepare(
      "SELECT wrap FROM vault_key_wraps WHERE holder_kind = 'agent' AND holder_id = ?",
    )
      .bind(body.id)
      .first<{ wrap: string }>();
    const opened = await unwrapSecret(
      await wrappingKeyFromAgentToken(token),
      { account: account.request.accountId, target: body.vaultId, version: 1 },
      bytesOf(row?.wrap ?? ''),
    );
    expect(base64Url(opened)).toBe(base64Url(account.vaultKey));
    const name = await decryptRecord(
      await recordKeyFromVaultKey(await importVaultKey(opened)),
      { vault: body.vaultId, keyVersion: 1, type: 'agent-token', id: body.id, version: 1 },
      bytesOf(body.name),
    );
    expect(new TextDecoder().decode(name)).toBe(NAME);
  });

  it('トークン・名前・鍵の平文が、DB・メール・ログ・応答に出ない', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const { sent, browser, account } = await setUp();
    const { token, text, body } = await connect(browser, account);
    const responses = [
      await browser.get(TOKENS),
      await browser.post(TOKENS, { ...body, lookup: text }),
      await browser.post(TOKENS, body),
      await stopToken(browser, body.id),
    ];
    const everything = [
      await dump(),
      JSON.stringify(sent),
      JSON.stringify(logs.map(({ mock }) => mock.calls)),
      ...(await Promise.all(responses.map((response) => response.text()))),
    ].join('\n');
    for (const secret of [
      text,
      text.slice(4),
      base64Url(token),
      NAME,
      base64Url(new TextEncoder().encode(NAME)),
      base64Url(account.vaultKey),
      base64Url(account.accountKey),
      body.authKey,
    ]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('同じ内容の送り直しは成功にし、2 つは作らず、2 度は知らせない', async () => {
    const { sent, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const before = await dump();
    expect((await browser.post(TOKENS, body)).status).toBe(204);
    expect(await dump()).toBe(before);
    expect(subjects(sent).filter((subject) => subject === CONNECTED)).toHaveLength(1);
  });

  it('同じ ID か同じ値で、中身が違えば断り、前のものを変えない', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const other = (await newToken(account)).body;
    const before = await dump();
    for (const changed of [
      { ...body, canDelete: true },
      { ...body, name: other.name },
      { ...body, keyWrap: other.keyWrap },
      { ...body, lookup: other.lookup },
      { ...other, lookup: body.lookup },
    ]) {
      await expectError(await browser.post(TOKENS, changed), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
  });

  it('止めたものを送り直しても、生き返らない', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    expect((await stopToken(browser, body.id)).status).toBe(204);
    await expectError(await browser.post(TOKENS, body), 400, 'invalid_request');
    expect(await wraps()).toBe(0);
    expect(await idsOf(browser)).toEqual([]);
  });

  it('authKey がない・違うと作れない', async () => {
    const { sent, browser, account } = await setUp();
    const { body } = await newToken(account);
    const before = await dump();
    const mails = sent.length;
    const without = { ...body, authKey: undefined };
    await expectError(await browser.post(TOKENS, without), 400, 'invalid_request');
    const wrong = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    await expectError(
      await browser.post(TOKENS, { ...body, authKey: wrong }),
      403,
      'proof_rejected',
    );
    expect([await dump(), sent.length]).toEqual([before, mails]);
  });

  it('開いていないか、終わったセッションでは、作ることも見ることも止めることもできない', async () => {
    const { sent, server, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const next = (await newToken(account)).body;
    const nobody = new Browser(server);
    const pending = new Browser(server);
    await pending.signIn(sent);
    const loggedOut = browser.copy();
    await browser.copy().post('/api/identity/logout');
    for (const [someone, status, error] of [
      [nobody, 401, 'unauthenticated'],
      [pending, 403, 'forbidden'],
      [loggedOut, 401, 'unauthenticated'],
    ] as const) {
      await expectError(await someone.post(TOKENS, next), status, error);
      await expectError(await someone.get(TOKENS), status, error);
      await expectError(await stopToken(someone, body.id), status, error);
    }
    expect([await count('agent_tokens'), await wraps()]).toEqual([1, 1]);
  });

  it.each([
    ['ログアウトした', 'DELETE FROM sessions'],
    ['期限が切れた', 'UPDATE sessions SET expires_at = 1'],
    ['アカウントが無効になった', 'UPDATE accounts SET disabled_at = 1'],
  ])('セッションを確かめた後に%sら、書く文が断る', async (_, change) => {
    const { server, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const { authKey, ...next } = (await newToken(account)).body;
    const row = await env.DB.prepare(
      "SELECT token_hash AS tokenHash, id, expires_at AS expiresAt FROM sessions WHERE state = 'open'",
    ).first<{ tokenHash: string; id: string; expiresAt: number }>();
    if (!row) throw new Error('unexpected');
    const session = {
      ...row,
      state: 'open',
      accountId: account.request.accountId,
      deviceId: null,
      verifiedBy: 'email-code',
      emailVerifiedAt: null,
    } as const;
    const now = server.time;
    const { tokens } = agentDependencies(server.env, () => now);
    const authKeyHash = base64Url(await hashAuthKey(bytesOf(authKey) as AuthKey));
    await env.DB.prepare(change).run();
    const notice = newNotice('agent-connected', session.accountId, now);
    const write = { session, authKeyHash, notice, now };
    expect(
      await tokens.create({ ...next, shared: [], idleDays: null, assetScope: null }, write),
    ).toBe('unauthenticated');
    expect(await tokens.stop(session, body.id, now)).toBe('unauthenticated');
    expect([await count('agent_tokens', 'stopped_at IS NULL'), await wraps()]).toEqual([1, 1]);
    expect(await count('notices')).toBe(0);
  });

  it('ほかの人の保管庫と、いまと違う鍵の版では作れない', async () => {
    const { sent, server, browser, account } = await setUp();
    const other = await register(server, sent, OTHER_ALLOWED);
    const { body } = await newToken(account);
    const theirs = other.account.request.vault.id;
    await expectError(await browser.post(TOKENS, { ...body, vaultId: theirs }), 404, 'not_found');
    await expectError(
      await browser.post(TOKENS, { ...body, keyVersion: 2 }),
      409,
      'vault_key_changed',
    );
    expect(await count('agent_tokens')).toBe(0);
  });

  it('共有の保管庫を指すトークンは、鍵を開ける人でも作れない', async () => {
    const { browser, account } = await setUp();
    const shared = await openHousehold(account.request.accountId);
    const { body } = await newToken(account);
    await expectError(await browser.post(TOKENS, { ...body, vaultId: shared }), 404, 'not_found');
    expect([await count('agent_tokens'), await wraps(), await count('notices')]).toEqual([0, 0, 0]);
    // 共有の保管庫があっても、自分用のものは作れる
    expect((await browser.post(TOKENS, body)).status).toBe(204);
  });

  it('同時に送っても、使えるものは 1 人 5 個まで。止めるか切れると、また作れる', async () => {
    const { server, browser, account } = await setUp();
    const made = await Promise.all(Array.from({ length: 9 }, () => newToken(account)));
    const statuses = await Promise.all(
      made.map(async ({ body }) => (await browser.copy().post(TOKENS, body)).status),
    );
    expect(statuses.filter((status) => status === 204)).toHaveLength(5);
    expect(statuses.filter((status) => status === 409)).toHaveLength(4);
    expect([await count('agent_tokens'), await wraps()]).toEqual([5, 5]);

    const extra = (await newToken(account)).body;
    await expectError(await browser.post(TOKENS, extra), 409, 'agent_token_limit_reached');
    const [first = ''] = await idsOf(browser);
    await stopToken(browser, first);
    expect((await browser.post(TOKENS, extra)).status).toBe(204);

    server.time += 90 * DAY;
    const later = await comeBackAfterExpiry(server, account);
    expect(await idsOf(later)).toEqual([]);
    expect((await later.post(TOKENS, (await newToken(account)).body)).status).toBe(204);
  });

  it('1 日の数は、同時に送っても、止めても、別の人が作っても超えない。次の日にはまた作れる', async () => {
    const { sent, server, browser, account } = await setUp({ AGENT_TOKEN_DAILY_LIMIT: '4' });
    const other = await register(server, sent, OTHER_ALLOWED);
    const requests = await Promise.all(
      [0, 1, 2, 3, 4, 5].map(async (index) =>
        index % 2 === 0
          ? ([browser, (await newToken(account)).body] as const)
          : ([other.browser, (await newToken(other.account)).body] as const),
      ),
    );
    const statuses = await Promise.all(
      requests.map(async ([who, body]) => (await who.copy().post(TOKENS, body)).status),
    );
    expect(statuses.filter((status) => status === 204)).toHaveLength(4);
    expect(statuses.filter((status) => status === 429)).toHaveLength(2);

    for (const id of await idsOf(browser)) await stopToken(browser, id);
    // その日のうちに片付けても、数は減らない
    await runDaily(server);
    const { body } = await newToken(account);
    await expectError(await browser.post(TOKENS, body), 429, 'daily_limit_reached');

    server.time = Date.UTC(2026, 11, 27);
    expect((await browser.post(TOKENS, body)).status).toBe(204);
  });

  it.each([
    ['余分な項目', { name2: 'x' }],
    ['平文の名前', { name: 'secret-name' }],
    ['長すぎる名前', { name: `AQ${'A'.repeat(300)}` }],
    ['形式の違う包み', { keyWrap: 'A'.repeat(82) }],
    ['文字列の許可', { canDelete: 'true' }],
    ['0 版', { keyVersion: 0 }],
  ])('%s は断る', async (_, overrides) => {
    const { browser, account } = await setUp();
    const { body } = await newToken(account);
    await expectError(
      await browser.post(TOKENS, { ...body, ...overrides }),
      400,
      'invalid_request',
    );
  });

  it('別のサイトからは、作ることも止めることもできない', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const headers = { Origin: 'https://evil.example' };
    await expectError(await browser.post(TOKENS, body, headers), 403, 'forbidden');
    const response = await browser.send(`${TOKENS}/${body.id}`, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
    await expectError(response, 403, 'forbidden');
    expect(await idsOf(browser)).toEqual([body.id]);
  });
});

/** セッションも切れているので、パスキーの代わりに、鍵を開き直す */
async function comeBackAfterExpiry(server: Server, account: Account): Promise<Browser> {
  const sent = captureMail();
  const browser = new Browser(server);
  await browser.signIn(sent);
  const { authKey } = account.request;
  await sessionOf(await browser.post('/api/identity/unlock/auth-key', { authKey, device: null }));
  return browser;
}

describe('止める', () => {
  it('すぐ一覧から消え、包みも消える。authKey は要らず、もう 1 度送っても成功にする', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const kept = await connect(browser, account);
    expect((await stopToken(browser, body.id)).status).toBe(204);
    expect(await idsOf(browser)).toEqual([kept.body.id]);
    expect(await count('vault_key_wraps', `holder_id = '${body.id}'`)).toBe(0);
    expect(await wraps()).toBe(1);
    // アカウントの包みは残る
    expect(await count('vault_key_wraps', "holder_kind = 'account'")).toBe(1);
    expect((await stopToken(browser, body.id)).status).toBe(204);
  });

  it('ほかの人のトークンは、見えず、止められない', async () => {
    const { sent, server, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const other = await register(server, sent, OTHER_ALLOWED);
    expect(await idsOf(other.browser)).toEqual([]);
    await expectError(await stopToken(other.browser, body.id), 404, 'not_found');
    await expectError(await stopToken(browser, crypto.randomUUID()), 404, 'not_found');
    await expectError(await stopToken(browser, 'x'), 404, 'not_found');
    expect([await idsOf(browser), await wraps()]).toEqual([[body.id], 1]);

    // 同じ ID を先に使われても、中身を知らせない
    const stolen = { ...(await newToken(other.account)).body, id: body.id };
    await expectError(await other.browser.post(TOKENS, stolen), 400, 'invalid_request');
  });

  it('「ほかをすべてログアウト」で、自分のものだけがすべて止まる', async () => {
    const { sent, server, browser, account } = await setUp();
    await connect(browser, account);
    await connect(browser, account);
    const other = await register(server, sent, OTHER_ALLOWED);
    const theirs = await connect(other.browser, other.account);

    const end = (authKey: string) => browser.post('/api/identity/sessions/end-others', { authKey });
    const wrong = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    expect((await end(wrong)).status).toBe(403);
    expect(await idsOf(browser)).toHaveLength(2);

    expect((await end(account.request.authKey)).status).toBe(204);
    expect(await idsOf(browser)).toEqual([]);
    expect(await idsOf(other.browser)).toEqual([theirs.body.id]);
    expect(await wraps()).toBe(1);
  });

  it('復旧キーの作り直しと、端末やパスキーを外したときは続く', async () => {
    const { browser, account } = await setUp();
    const { body } = await connect(browser, account);
    const { authenticator } = await addPasskey(browser, account);
    const { authKey, recoveryKeyWrap: wrap, device } = account.request;
    for (const [path, change] of [
      ['/api/identity/recovery-key', { version: 1, wrap }],
      ['/api/identity/passkeys/remove', { passkeyId: authenticator.id }],
    ] as const) {
      expect((await browser.post(path, { authKey, ...change })).status).toBe(204);
    }
    expect(await idsOf(browser)).toEqual([body.id]);
    await browser.post('/api/identity/devices/remove', { authKey, deviceId: device?.id });
    expect(await wraps()).toBe(1);
    expect(await count('agent_tokens', 'stopped_at IS NULL')).toBe(1);
  });

  it('スイッチが切でも、一覧と止めることはできる。作れない', async () => {
    const { server, browser, account } = await setUp();
    const { body } = await connect(browser, account);
    server.env.AGENT_ENABLED = 'false';
    expect(await listTokens(browser)).toMatchObject({
      creatable: false,
      tokens: [{ id: body.id }],
    });
    await expectError(await browser.post(TOKENS, (await newToken(account)).body), 404, 'not_found');
    expect((await stopToken(browser, body.id)).status).toBe(204);
    expect(await wraps()).toBe(0);
  });
});

describe('切り離し', () => {
  it('付け戻しで切り離したアカウントでは、作れないが、止められる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const { body } = await connect(after.browser, after.account);
    const returned = await comeBack(server, sent, before.account);
    const { authKey } = before.account.request;
    expect((await returned.post(RESTORE, { authKey })).status).toBe(204);

    const readOnly = after.browser;
    await expectError(
      await readOnly.post(TOKENS, (await newToken(after.account)).body),
      403,
      'forbidden',
    );
    expect(await idsOf(readOnly)).toEqual([body.id]);
    expect((await stopToken(readOnly, body.id)).status).toBe(204);
  });

  it('アカウントが消えると、トークンも包みも消える', async () => {
    const { sent, server, browser, account } = await setUp();
    await connect(browser, account);
    server.time += MINUTE;
    await new Browser(server).signIn(sent);
    await env.DB.prepare("UPDATE accounts SET detached_at = ?, detached_by = 'reset'")
      .bind(server.time - 31 * DAY)
      .run();
    await runDaily(server);
    expect([await count('accounts'), await count('agent_tokens'), await wraps()]).toEqual([
      0, 0, 0,
    ]);
  });
});

describe('片付け', () => {
  it('止めたものと切れたものを、1 日たち、使った日が終わってから消す。使えるものは残す', async () => {
    const { server, browser, account } = await setUp();
    const stopped = await connect(browser, account);
    const used = await connect(browser, account);
    const expired = await connect(browser, account);
    const live = await connect(browser, account);
    await stopToken(browser, stopped.body.id);
    await stopToken(browser, used.body.id);
    const start = server.time;
    const ids = async () =>
      (await env.DB.prepare('SELECT id FROM agent_tokens').all<{ id: string }>()).results
        .map(({ id }) => id)
        .sort();
    const all = [stopped, used, expired, live].map(({ body }) => body.id).sort();

    await runDaily(server, start + DAY - 1);
    expect(await ids()).toEqual(all);

    await env.DB.batch([
      env.DB.prepare('UPDATE agent_tokens SET last_used_day = ? WHERE id = ?').bind(
        new Date(start + DAY).toISOString().slice(0, 10),
        used.body.id,
      ),
      env.DB.prepare('UPDATE agent_tokens SET expires_at = ? WHERE id = ?').bind(
        start + 2 * DAY,
        expired.body.id,
      ),
    ]);
    await runDaily(server, start + DAY);
    expect(await ids()).toEqual([used, expired, live].map(({ body }) => body.id).sort());

    await runDaily(server, start + 2 * DAY);
    expect(await ids()).toEqual([live.body.id]);
    expect(await wraps()).toBe(1);
  });

  it('切れた日に使っていても、包みは先に消す', async () => {
    const { server, browser, account } = await setUp();
    await connect(browser, account);
    const at = server.time + 90 * DAY;
    await env.DB.prepare('UPDATE agent_tokens SET last_used_day = ?')
      .bind(new Date(at).toISOString().slice(0, 10))
      .run();
    await runDaily(server, at);
    expect([await count('agent_tokens'), await wraps()]).toEqual([1, 0]);
  });
});

describe('D1 に書く行', () => {
  // docs/cost.md と tools/deploy/config.test.ts が、1 つにつき 12 行で見込む
  it('作って、止めて、片付け終わるまで、知らせも入れて 12 行まで。断ったときは書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, browser, account } = await setUp({ DB });
    let before = written();
    const { body } = await connect(browser, account);
    await stopToken(browser, body.id);
    server.time += DAY;
    await deleteOldTokens(DB, server.time);
    expect(await count('agent_tokens')).toBe(0);
    const rows = written() - before;
    expect(rows).toBeGreaterThan(5);
    expect(rows).toBeLessThanOrEqual(12);

    const next = (await newToken(account)).body;
    before = written();
    const wrong = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    await browser.post(TOKENS, { ...next, authKey: wrong });
    expect(written()).toBe(before);
  });
});
