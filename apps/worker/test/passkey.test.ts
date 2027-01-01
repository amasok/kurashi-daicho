// パスキーを足すところから、パスキーだけで入って鍵を開くところまで
import {
  deriveAuthKey,
  unwrapSecret,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from '@torisetsu/crypto';
import {
  passkeyKeyWrapsResponseSchema,
  passkeysResponseSchema,
} from '@torisetsu/contract/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { runDailyCleanUp } from '../src/app/daily.ts';
import { runDaily } from './support/reset.ts';
import { Authenticator, type Overrides, RP_ID } from './support/authenticator.ts';
import {
  addPasskey,
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  dump,
  expectError,
  newDevice,
  newPasskey,
  ORIGIN,
  OTHER_ALLOWED,
  passkeyRequest,
  register,
  Server,
  SESSION_COOKIE,
  sessionOf,
} from './support/client.ts';

const PASSKEYS = '/api/identity/passkeys';
const LOGIN = `${PASSKEYS}/login`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const listOf = async (browser: Browser) =>
  passkeysResponseSchema.parse(await (await browser.get(PASSKEYS)).json()).passkeys;
const wrapsOf = async (browser: Browser) =>
  passkeyKeyWrapsResponseSchema.parse(await (await browser.get(`${PASSKEYS}/key-wraps`)).json());

const BROKEN: [string, Overrides][] = [
  ['別の origin', { origin: 'https://evil.example' }],
  ['サブドメインの origin', { origin: `https://sub.${RP_ID}` }],
  ['http の origin', { origin: ORIGIN.replace('https', 'http') }],
  ['別の rp.id', { rpId: 'evil.example' }],
  ['親のドメインの rp.id', { rpId: 'example' }],
  ['UV なし', { userVerified: false }],
  ['UP なし', { userPresent: false }],
  ['別の使い捨ての値', { challenge: base64Url(new Uint8Array(32)) }],
  ['別のサイトの枠の中 (枠の外の origin なし)', { crossOrigin: true }],
  ['別のサイトの枠の中', { crossOrigin: true, topOrigin: 'https://evil.example' }],
];

describe('パスキーを足す', () => {
  it('一覧に出て、使い捨ての値を受け取るときに登録済みの ID も返す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const { authenticator } = await addPasskey(browser, account);
    const loginOnly = await newPasskey();
    const body = await passkeyRequest(account, loginOnly, await browser.passkeyChallenge());
    server.time += MINUTE;
    const response = await browser.addPasskey({ ...body, label: 'external', keyWrap: null });
    expect(response.status).toBe(204);

    expect(await listOf(browser)).toEqual([
      {
        id: authenticator.id,
        label: 'iphone',
        createdAt: server.time - MINUTE,
        opensKeys: true,
      },
      {
        id: loginOnly.authenticator.id,
        label: 'external',
        createdAt: server.time,
        opensKeys: false,
      },
    ]);
    const { rpId, passkeys } = await wrapsOf(browser);
    expect([rpId, passkeys.map(({ id }) => id)]).toEqual([RP_ID, [authenticator.id]]);
    const next = await browser.post(`${PASSKEYS}/challenges`);
    expect(await next.json()).toMatchObject({
      rpId: RP_ID,
      registeredIds: [authenticator.id, loginOnly.authenticator.id],
    });
  });

  it('authKey がない・違うときは足さず、知らせも送らない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const other = await register(server, sent, OTHER_ALLOWED);
    const mails = sent.length;
    const passkey = await newPasskey();
    const request = async () => passkeyRequest(account, passkey, await browser.passkeyChallenge());

    const withoutAuthKey = { ...(await request()), authKey: undefined };
    await expectError(await browser.post(PASSKEYS, withoutAuthKey), 400, 'invalid_request');
    for (const authKey of [
      base64Url(new Uint8Array(32)),
      base64Url(await deriveAuthKey(other.account.accountKey)),
    ]) {
      await expectError(
        await browser.addPasskey({ ...(await request()), authKey }),
        403,
        'passkey_rejected',
      );
    }
    expect([await count('passkeys'), await count('notices'), sent.length]).toEqual([0, 0, mails]);
  });

  it.each([...BROKEN, ['ログインの応答の種類', { type: 'webauthn.get' }] as [string, Overrides]])(
    '%s の応答は断る',
    async (_name, overrides) => {
      const { browser, account } = await register(new Server(), captureMail());
      const challenge = await browser.passkeyChallenge();
      const body = await passkeyRequest(account, await newPasskey(), challenge, overrides);
      await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');
      expect(await count('passkeys')).toBe(0);
    },
  );

  it('名乗った ID が、認証器の ID と違えば断る', async () => {
    const { browser, account } = await register(new Server(), captureMail());
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    const { id } = await Authenticator.create();
    const changed = { ...body, passkey: { ...body.passkey, id } };
    await expectError(await browser.addPasskey(changed), 403, 'passkey_rejected');
  });

  it('使い捨ての値は 1 回で消え、5 分で切れ、ほかのセッションでは使えない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const rejected = async (challenge: string, from = browser) => {
      const body = await passkeyRequest(account, await newPasskey(), challenge);
      await expectError(await from.addPasskey(body), 403, 'passkey_rejected');
    };

    const used = await browser.passkeyChallenge();
    const body = await passkeyRequest(account, await newPasskey(), used);
    await expectError(
      await browser.addPasskey({ ...body, authKey: base64Url(new Uint8Array(32)) }),
      403,
      'passkey_rejected',
    );
    // 失敗しても消える
    await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');

    const expired = await browser.passkeyChallenge();
    server.time += 5 * MINUTE;
    await rejected(expired);

    const other = new Browser(server);
    await other.signIn(sent);
    const { request } = await newDevice();
    await sessionOf(
      await other.post('/api/identity/unlock/auth-key', {
        authKey: account.request.authKey,
        device: request,
      }),
    );
    await rejected(await other.passkeyChallenge());
    // 用途の取り違え
    await rejected(await browser.passkeyLoginChallenge());
    await rejected(await browser.statusChallenge());
    expect(await count('passkeys')).toBe(0);
  });

  it('同じ認証器は、同じアカウントにも、ほかのアカウントにも、二重に足せない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const other = await register(server, sent, OTHER_ALLOWED);
    const passkey = await addPasskey(browser, account);
    const before = await env.DB.prepare('SELECT * FROM passkeys').all();
    server.time += 1;

    for (const [from, owner] of [
      [browser, account],
      [other.browser, other.account],
    ] as const) {
      const body = await passkeyRequest(owner, passkey, await from.passkeyChallenge());
      await expectError(await from.addPasskey(body), 403, 'passkey_rejected');
    }
    expect((await env.DB.prepare('SELECT * FROM passkeys').all()).results).toEqual(before.results);
    expect(await count('notices')).toBe(0);
  });

  it.each([
    'UPDATE devices SET removed_at = 1',
    'UPDATE accounts SET disabled_at = 1',
    'UPDATE sessions SET expires_at = 1',
    'DELETE FROM sessions',
  ])('確かめている間に状態が変わったら、書かない (%s)', async (change) => {
    let armed = false;
    const racing = new Proxy(env.DB, {
      get(target, name) {
        if (name !== 'batch') return (Reflect.get(target, name) as () => unknown).bind(target);
        return async (statements: D1PreparedStatement[]) => {
          if (armed) await env.DB.prepare(change).run();
          return target.batch(statements);
        };
      },
    });
    const { browser, account } = await register(new Server({ DB: racing }), captureMail());
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    armed = true;
    await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');
    expect([await count('passkeys'), await count('notices')]).toEqual([0, 0]);
  });

  it('PRF の結果が付いた要求は、形が違うものとして断る', async () => {
    const { browser, account } = await register(new Server(), captureMail());
    const passkey = await newPasskey();
    const body = await passkeyRequest(account, passkey, await browser.passkeyChallenge());
    const clientExtensionResults = { prf: { results: { first: base64Url(passkey.prf) } } };
    for (const leaking of [
      { ...body, clientExtensionResults },
      { ...body, passkey: { ...body.passkey, clientExtensionResults } },
    ]) {
      await expectError(await browser.post(PASSKEYS, leaking), 400, 'invalid_request');
    }
    expect(await dump()).not.toContain(base64Url(passkey.prf));
  });
});

describe('パスキーで入る', () => {
  it('名前なしで鍵待ちになり、PRF の出力で AK を開いて「開いた」まで進む', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: first, account } = await register(server, sent);
    const { authenticator, prf } = await addPasskey(first, account);
    const { accountId } = account.request;
    const browser = new Browser(server);

    const pending = await sessionOf(await browser.logInWithPasskey(authenticator, accountId));
    expect(pending).toMatchObject({
      state: 'key-pending',
      accountId,
      expiresAt: server.time + 15 * MINUTE,
    });
    // 鍵を開くまでは、一覧を見ることも、足すこともできない
    await expectError(await browser.get(PASSKEYS), 403, 'forbidden');
    await expectError(await browser.post(`${PASSKEYS}/challenges`), 403, 'forbidden');

    const [wrap] = (await wrapsOf(browser)).passkeys;
    expect(wrap?.id).toBe(authenticator.id);
    const accountKey = await unwrapSecret(
      await wrappingKeyFromPrf(prf),
      { account: accountId, target: authenticator.id, version: 1 },
      bytesOf(wrap?.keyWrap ?? ''),
    );
    const { request } = await newDevice();
    const opened = await sessionOf(
      await browser.post('/api/identity/unlock/auth-key', {
        authKey: base64Url(await deriveAuthKey(accountKey)),
        device: request,
      }),
    );
    expect(opened).toMatchObject({ state: 'open', deviceId: request.id });
    // 開いた後も、使ったパスキーを覚えている。パスキーを消せば、セッションも消える
    expect(await count('sessions', `passkey_id = '${authenticator.id}'`)).toBe(1);
    await env.DB.prepare('DELETE FROM passkeys').run();
    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
    await sessionOf(await first.get('/api/identity/session'));
  });

  it('知らない・別のアカウント・無効・署名違いを、同じ応答で断り、いまのセッションも残す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: first, account } = await register(server, sent);
    const { browser: second, account: other } = await register(server, sent, OTHER_ALLOWED);
    const { authenticator } = await addPasskey(first, account);
    const { authenticator: disabled } = await addPasskey(second, other);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id = ?')
      .bind(other.request.accountId)
      .run();
    const unknown = await Authenticator.create();
    const { accountId } = account.request;
    const cookie = first.cookies.get(SESSION_COOKIE);

    const attempts = [
      () => first.logInWithPasskey(unknown, accountId),
      () => first.logInWithPasskey(authenticator, other.request.accountId),
      () => first.logInWithPasskey(disabled, other.request.accountId),
      async () => {
        const challenge = await first.passkeyLoginChallenge();
        const passkey = await unknown.assert(challenge, accountId);
        return first.post(LOGIN, { challenge, passkey: { ...passkey, id: authenticator.id } });
      },
    ];
    const seen = new Set<string>();
    for (const attempt of attempts) {
      const response = await attempt();
      seen.add(
        JSON.stringify([response.status, [...response.headers].sort(), await response.json()]),
      );
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain('passkey_rejected');
    expect(first.cookies.get(SESSION_COOKIE)).toBe(cookie);
    await sessionOf(await first.get('/api/identity/session'));
  });

  it.each([
    ...BROKEN,
    ['作るときの応答の種類', { type: 'webauthn.create' }] as [string, Overrides],
  ])('%s の応答は断る', async (_name, overrides) => {
    const server = new Server();
    const { browser: first, account } = await register(server, captureMail());
    const { authenticator } = await addPasskey(first, account);
    const response = await new Browser(server).logInWithPasskey(
      authenticator,
      account.request.accountId,
      overrides,
    );
    await expectError(response, 403, 'passkey_rejected');
  });

  it('同じ応答は、並行して送っても 1 回しか使えない。ほかの用途の値では入れない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: first, account } = await register(server, sent);
    const { authenticator } = await addPasskey(first, account);
    const { accountId } = account.request;
    const challenge = await first.passkeyLoginChallenge();
    const body = { challenge, passkey: await authenticator.assert(challenge, accountId) };

    const statuses = await Promise.all(
      Array.from({ length: 5 }, async () => (await new Browser(server).post(LOGIN, body)).status),
    );
    expect(statuses.sort()).toEqual([200, 403, 403, 403, 403]);

    const pending = new Browser(server);
    await pending.signIn(sent);
    const expired = await first.passkeyLoginChallenge();
    const wrong = [
      await first.passkeyChallenge(),
      await pending.unlockChallenge(),
      await first.statusChallenge(),
    ];
    for (const value of wrong) {
      const passkey = await authenticator.assert(value, accountId);
      await expectError(
        await new Browser(server).post(LOGIN, { challenge: value, passkey }),
        403,
        'passkey_rejected',
      );
    }
    server.time += 5 * MINUTE;
    const late = { challenge: expired, passkey: await authenticator.assert(expired, accountId) };
    await expectError(await new Browser(server).post(LOGIN, late), 403, 'passkey_rejected');
  });

  it('署名の回数は、増えたときだけ通す。数えない認証器の 0 は、ずっと通す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: first, account } = await register(server, sent);
    const { accountId } = account.request;
    const synced = (await addPasskey(first, account)).authenticator;
    const counting = (await addPasskey(first, account, 5)).authenticator;
    const attempt = async (authenticator: Authenticator, signCount: number) =>
      (await new Browser(server).logInWithPasskey(authenticator, accountId, { signCount })).status;

    expect([await attempt(synced, 0), await attempt(synced, 0)]).toEqual([200, 200]);
    expect([
      await attempt(counting, 5),
      await attempt(counting, 6),
      await attempt(counting, 6),
      await attempt(counting, 0),
      await attempt(counting, 9),
    ]).toEqual([403, 200, 403, 403, 200]);
    // 1 日に入れる数に達しないように、日を変える
    server.time += 24 * HOUR;
    // 写した認証器で同時に入っても、同じ回数で通るのは 1 つ
    const both = await Promise.all([attempt(counting, 10), attempt(counting, 10)]);
    expect(both.sort()).toEqual([200, 403]);
  });

  it('ほかのアカウントの包みと混ぜても開けない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: first, account } = await register(server, sent);
    const { browser: second, account: other } = await register(server, sent, OTHER_ALLOWED);
    const mine = await addPasskey(first, account);
    const theirs = await addPasskey(second, other);
    const third = await addPasskey(first, account);

    // 受け取れるのは、自分のアカウントの包みだけ
    const browser = new Browser(server);
    await sessionOf(await browser.logInWithPasskey(mine.authenticator, account.request.accountId));
    const { passkeys } = await wrapsOf(browser);
    expect(passkeys.map(({ id }) => id).sort()).toEqual(
      [mine.authenticator.id, third.authenticator.id].sort(),
    );
    // サーバーが包みを入れ替えても、端末で気付く
    const wrapOf = (id: string) => bytesOf(passkeys.find((p) => p.id === id)?.keyWrap ?? '');
    const accountContext = { account: account.request.accountId, version: 1 };
    await expect(
      unwrapSecret(
        await wrappingKeyFromPrf(mine.prf),
        { ...accountContext, target: third.authenticator.id },
        wrapOf(mine.authenticator.id),
      ),
    ).rejects.toThrow('decryption-failed');
    await expect(
      unwrapSecret(
        await wrappingKeyFromPrf(theirs.prf),
        { ...accountContext, target: mine.authenticator.id },
        wrapOf(mine.authenticator.id),
      ),
    ).rejects.toThrow('decryption-failed');
    await expect(
      unwrapSecret(
        await wrappingKeyFromRecoveryKey(account.recoveryKey),
        { ...accountContext, target: account.request.accountId },
        wrapOf(mine.authenticator.id),
      ),
    ).rejects.toThrow('decryption-failed');
    // ほかのアカウントの authKey では開かない
    await expectError(
      await browser.post('/api/identity/unlock/auth-key', {
        authKey: other.request.authKey,
        device: null,
      }),
      403,
      'proof_rejected',
    );
  });

  it('許可リストから外した人のパスキーは残る', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const { authenticator } = await addPasskey(browser, account);
    const later = new Browser(new Server({ EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED }));
    await sessionOf(await later.logInWithPasskey(authenticator, account.request.accountId));
  });
});

describe('知らせのメール', () => {
  const run = (now: number, overrides: Partial<Record<keyof Env, unknown>> = {}) =>
    runDailyCleanUp({ ...env, EMAIL_RECIPIENT_ALLOWLIST: ALLOWED, ...overrides } as Env, now);

  it('足したことを本人に送る。コードの上限に達していても送り、コードの枠も使わない', async () => {
    const sent = captureMail();
    const limits = { EMAIL_DAILY_LIMIT: '1', EMAIL_NOTICE_DAILY_LIMIT: '1' };
    const { browser, account } = await register(new Server(limits), sent);
    await addPasskey(browser, account);

    expect(sent.map(({ to }) => to)).toEqual([ALLOWED, ALLOWED]);
    expect(sent[1]?.body).toMatchObject({ subject: 'くらし台帳にパスキーを追加しました' });
    expect(sent[1]?.body['text']).toContain('2026年12月26日 12:00 (日本時間)');
    expect(await count('notices')).toBe(0);
    expect(await count('email_sends', "scope = 'all' AND sent = 1")).toBe(2);

    // 知らせの枠を使い切っても、足すことはでき、知らせは残る
    await addPasskey(browser, account);
    expect([sent.length, await count('passkeys'), await count('notices')]).toEqual([2, 2, 1]);
  });

  it('送れなければ残し、1 日 1 回の処理で送り直す。7 日であきらめる', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let status = 200;
    const sent = captureMail(() => new Response('{}', { status }));
    const server = new Server();
    const { browser, account } = await register(server, sent);
    status = 500;
    await addPasskey(browser, account);
    expect(errors.mock.calls).toEqual([['mail_failed']]);
    expect(await count('notices')).toBe(1);

    // 送っている途中かもしれないので、すぐには送り直さない
    await run(server.time + MINUTE);
    expect(sent).toHaveLength(2);
    await run(server.time + HOUR);
    expect([sent.length, await count('notices')]).toEqual([3, 1]);
    status = 200;
    await run(server.time + 2 * HOUR);
    await run(server.time + 3 * HOUR);
    expect([sent.length, await count('notices')]).toEqual([4, 0]);

    // 1 人の 1 日の数に達しているので、日を変える
    server.time += 24 * HOUR;
    status = 500;
    await addPasskey(browser, account);
    await run(server.time + 7 * 24 * HOUR);
    expect([sent.length, await count('notices')]).toEqual([5, 0]);
  });

  it('Resend には、送り直しても 1 通になる印を付ける', async () => {
    const sent = captureMail();
    const settings = { APP_ENV: 'development', RESEND_API_KEY: 'k', EMAIL_SENDER: 's@example.com' };
    const { browser, account } = await register(new Server(settings), sent);
    await addPasskey(browser, account);
    expect(sent.map(({ headers }) => headers.has('Idempotency-Key'))).toEqual([false, true]);
  });

  it('引き継ぎのほかの知らせは、日が変わって送り直しても、同じ印のまま', async () => {
    const sent = captureMail();
    const settings = { APP_ENV: 'development', RESEND_API_KEY: 'k', EMAIL_SENDER: 's@example.com' };
    const server = new Server(settings);
    const { browser, account } = await register(server, sent);
    const keys: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      // 運営者への知らせには、印がない
      const key = new Request(input, init).headers.get('Idempotency-Key');
      if (key) keys.push(key);
      return Promise.resolve(new Response(null, { status: keys.length > 1 ? 200 : 500 }));
    });
    await addPasskey(browser, account);
    const notice = await env.DB.prepare('SELECT id FROM notices').first<{ id: string }>();
    await runDaily(server, server.time + 24 * HOUR);
    expect(keys).toEqual([notice?.id, notice?.id]);
  });

  it('許可リストから外したアドレスには送らず、残しもしない', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const removed = new Browser(new Server({ EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED }));
    for (const [name, value] of browser.cookies) removed.cookies.set(name, value);
    await addPasskey(removed, account);
    expect([sent.length, await count('notices')]).toEqual([1, 0]);
  });
});
