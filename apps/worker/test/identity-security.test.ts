import { generateDeviceKeyPair, signDeviceProof } from '@torisetsu/crypto';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  CODE_COOKIE,
  count,
  dump,
  expectError,
  newAccount,
  newDevice,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
  sessionOf,
  signUnlock,
} from './support/client.ts';

const POSTS = [
  '/api/identity/email-codes',
  '/api/identity/email-codes/verify',
  '/api/identity/logout',
  '/api/identity/unlock/challenges',
  '/api/identity/unlock/device',
  '/api/identity/unlock/auth-key',
  '/api/identity/device-status/challenges',
  '/api/identity/device-status',
  '/api/registration',
];

describe('要求の形', () => {
  it.each(POSTS)(
    '%s は、違う Origin・JSON 以外・大きすぎる本文・形の違う本文を断る',
    async (path) => {
      const browser = new Browser(new Server());
      for (const origin of [
        'https://evil.example',
        'https://sub.torisetsu.example',
        'http://torisetsu.example',
        'https://torisetsu.example:8443',
        'null',
        '',
      ]) {
        await expectError(await browser.post(path, {}, { Origin: origin }), 403, 'forbidden');
      }
      const noOrigin = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
      await expectError(await browser.send(path, { ...noOrigin, body: '{}' }), 403, 'forbidden');
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp']) {
        const response = await browser.post(path, {}, { 'Content-Type': type });
        await expectError(response, 415, 'unsupported_media_type');
      }
      const huge = { padding: 'a'.repeat(9000) };
      await expectError(await browser.post(path, huge), 413, 'payload_too_large');
      for (const body of [[], null, { unknown: 1 }]) {
        await expectError(await browser.post(path, body), 400, 'invalid_request');
      }
      const headers = { Origin: 'https://torisetsu.example', 'Content-Type': 'application/json' };
      const broken = await browser.send(path, { method: 'POST', headers, body: '{' });
      await expectError(broken, 400, 'invalid_request');
    },
  );

  it('長さを書かずに流した本文も、大きすぎれば断る', async () => {
    const chunk = new TextEncoder().encode('a'.repeat(1024));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 100) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const response = await new Browser(new Server()).send('/api/registration', {
      method: 'POST',
      headers: { Origin: 'https://torisetsu.example', 'Content-Type': 'application/json' },
      body,
    });
    await expectError(response, 413, 'payload_too_large');
    expect(sent).toBeLessThan(20);
  });

  it('接続元ごとの上限を超えたら、DB に触る前に断る', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const server = new Server({ ANONYMOUS_WRITE_LIMITER: { limit } });
    const browser = new Browser(server);
    const ip = { 'CF-Connecting-IP': '2001:db8:0:1:2:3:4:5' };
    const response = await browser.post('/api/identity/email-codes', { email: ALLOWED }, ip);
    await expectError(response, 429, 'too_many_requests');
    expect(limit).toHaveBeenCalledWith({ key: '2001:db8:0:1' });
    expect(await count('email_codes')).toBe(0);

    const blocked = new Browser(new Server({ API_LIMITER: { limit }, DB: undefined }));
    for (const path of POSTS) await expectError(await blocked.post(path), 429, 'too_many_requests');
    for (const path of ['/api/identity/session', '/api/vault/key-wraps']) {
      await expectError(await blocked.get(path), 429, 'too_many_requests');
    }
  });

  it.each(['false', '', undefined, 'TRUE'])(
    'スイッチが %j なら、API がないのと同じ',
    async (value) => {
      const browser = new Browser(new Server({ IDENTITY_ENABLED: value, DB: undefined }));
      for (const path of POSTS) await expectError(await browser.post(path), 404, 'not_found');
      await expectError(await browser.get('/api/identity/session'), 404, 'not_found');
      await expectError(await browser.get('/api/vault/key-wraps'), 404, 'not_found');
    },
  );
});

describe('セッションの状態', () => {
  const withoutSession = [
    ['GET', '/api/identity/session'],
    ['GET', '/api/identity/recovery-key'],
    ['GET', '/api/vault/key-wraps'],
    ['POST', '/api/identity/unlock/challenges'],
    ['GET', '/api/identity/passkeys'],
    ['GET', '/api/identity/passkeys/key-wraps'],
    ['POST', '/api/identity/passkeys/challenges'],
  ] as const;

  it.each(withoutSession)('セッションがなければ %s %s は 401', async (method, path) => {
    const browser = new Browser(new Server());
    const call = () => (method === 'GET' ? browser.get(path) : browser.post(path));
    await expectError(await call(), 401, 'unauthenticated');
    browser.cookies.set(SESSION_COOKIE, base64Url(new Uint8Array(32)));
    await expectError(await call(), 401, 'unauthenticated');
  });

  it('登録用のセッションでは、登録のほかは何もできない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const browser = new Browser(server);
    await browser.signIn(sent, OTHER_ALLOWED);

    await expectError(await browser.get('/api/identity/recovery-key'), 403, 'forbidden');
    await expectError(await browser.get('/api/vault/key-wraps'), 403, 'forbidden');
    await expectError(await browser.post('/api/identity/unlock/challenges'), 403, 'forbidden');
    const { authKey } = account.request;
    const unlock = { authKey, device: null };
    await expectError(
      await browser.post('/api/identity/unlock/auth-key', unlock),
      403,
      'forbidden',
    );
    const zeros = base64Url(new Uint8Array(32));
    const proof = {
      deviceId: account.request.device?.id,
      challenge: zeros,
      signature: base64Url(new Uint8Array(64)),
    };
    await expectError(await browser.post('/api/identity/unlock/device', proof), 403, 'forbidden');
  });

  it('鍵待ちと開いたセッションでは、登録できない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser: open } = await register(server, sent);
    const pending = new Browser(server);
    await pending.signIn(sent);
    const { request } = await newAccount();
    for (const browser of [open, pending]) {
      await expectError(await browser.post('/api/registration', request), 403, 'forbidden');
    }
    // 開いたセッションから、もう一度開く操作もできない
    await expectError(await open.post('/api/identity/unlock/challenges'), 403, 'forbidden');
  });

  it('自分の包みだけを受け取れる', async () => {
    const sent = captureMail();
    const server = new Server();
    const first = await register(server, sent);
    const second = await register(server, sent, OTHER_ALLOWED);
    for (const { browser, account } of [first, second]) {
      const wraps = await (await browser.get('/api/vault/key-wraps')).json();
      expect(wraps).toEqual({
        vaults: [
          {
            id: account.request.vault.id,
            kind: 'personal',
            keyVersion: 1,
            keyWrap: account.request.vault.keyWrap,
          },
        ],
      });
      expect(await (await browser.get('/api/identity/recovery-key')).json()).toEqual({
        version: 1,
        wrap: account.request.recoveryKeyWrap,
      });
    }
  });

  it('ログアウトすると、写した Cookie も使えない。セッションがなくても成功する', async () => {
    const sent = captureMail();
    const { browser } = await register(new Server(), sent);
    const stolen = browser.copy();
    const response = await browser.post('/api/identity/logout');
    expect(response.status).toBe(204);
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
    await expectError(await stolen.get('/api/identity/session'), 401, 'unauthenticated');
    expect((await browser.post('/api/identity/logout')).status).toBe(204);
  });

  it('ログアウトしても、ほかの端末のセッションは残る', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const other = new Browser(server);
    await other.signIn(sent);
    const { authKey } = account.request;
    await sessionOf(await other.post('/api/identity/unlock/auth-key', { authKey, device: null }));
    await other.post('/api/identity/logout');
    await sessionOf(await browser.get('/api/identity/session'));
  });

  it('Cookie は __Host- で、画面のコードと別のサイトから使えない', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    const lines: string[] = [];
    const response = await browser.post('/api/identity/email-codes', { email: ALLOWED });
    lines.push(...response.headers.getSetCookie());
    const { requestId } = await response.json<{ requestId: string }>();
    const verified = await browser.verify(requestId, sent[0]?.code ?? '');
    lines.push(...verified.headers.getSetCookie());

    expect(lines.map((line) => line.split('=')[0])).toEqual([
      CODE_COOKIE,
      CODE_COOKIE,
      SESSION_COOKIE,
    ]);
    for (const line of lines) {
      expect(line).toMatch(/^__Host-/);
      for (const attribute of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']) {
        expect(line).toContain(attribute);
      }
      expect(line).not.toMatch(/domain/i);
    }
  });
});

describe('覚えた端末の署名', () => {
  it('ほかのアカウント・端末・セッション・用途の値を混ぜた署名を断る', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const { account: other } = await register(server, sent, OTHER_ALLOWED);
    const browser = new Browser(server);
    const session = await browser.signIn(sent);
    const elsewhere = new Browser(server);
    const otherSession = await elsewhere.signIn(sent, OTHER_ALLOWED);
    if (otherSession.state !== 'key-pending') throw new Error('unexpected');

    const attempts = [
      async () =>
        signUnlock(session, account, await browser.unlockChallenge(), {
          account: other.request.accountId,
        }),
      async () =>
        signUnlock(session, account, await browser.unlockChallenge(), {
          device: other.request.device?.id ?? '',
        }),
      async () =>
        signUnlock(session, account, await browser.unlockChallenge(), {
          session: otherSession.sessionId,
        }),
      // ほかのセッションが受け取った使い捨ての値
      async () => signUnlock(session, account, await elsewhere.unlockChallenge()),
      // 端末の状態を聞くための使い捨ての値
      async () => signUnlock(session, account, await browser.statusChallenge()),
      // サーバーが出していない値
      async () => signUnlock(session, account, base64Url(new Uint8Array(32))),
      // ほかの人の端末と、その正しい署名
      async () => signUnlock(session, other, await browser.unlockChallenge()),
      // 自分の端末の ID と、ほかの鍵の署名
      async () =>
        signUnlock(
          session,
          { ...account, device: await generateDeviceKeyPair() },
          await browser.unlockChallenge(),
        ),
    ];
    for (const [index, attempt] of attempts.entries()) {
      const response = await browser.post('/api/identity/unlock/device', await attempt());
      expect([index, response.status, await response.json()]).toEqual([
        index,
        403,
        { error: 'proof_rejected' },
      ]);
    }
    expect(await count('sessions', "state = 'key-pending'")).toBe(2);
  });

  it('使い捨ての値は、失敗しても 1 回で消え、5 分で切れる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const browser = new Browser(server);
    const session = await browser.signIn(sent);
    const proof = await signUnlock(session, account, await browser.unlockChallenge());
    const forged = { ...proof, signature: base64Url(new Uint8Array(64)) };
    for (const body of [forged, proof]) {
      const response = await browser.post('/api/identity/unlock/device', body);
      await expectError(response, 403, 'proof_rejected');
    }
    const late = await signUnlock(session, account, await browser.unlockChallenge());
    server.time += 5 * 60_000;
    await expectError(
      await browser.post('/api/identity/unlock/device', late),
      403,
      'proof_rejected',
    );
  });

  it('同じ署名を並行して送っても、開くのは 1 つだけ', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const browser = new Browser(server);
    const session = await browser.signIn(sent);
    const proofs = [
      await signUnlock(session, account, await browser.unlockChallenge()),
      await signUnlock(session, account, await browser.unlockChallenge()),
    ];
    const responses = await Promise.all(
      [...proofs, ...proofs].map((proof) =>
        browser.copy().post('/api/identity/unlock/device', proof),
      ),
    );
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
    // 登録のときのものと合わせて 2 つ
    expect(await count('sessions', "state = 'open'")).toBe(2);
  });

  it('ほかの人の端末の ID では登録できず、その行も変わらない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const { account: other } = await register(server, sent, OTHER_ALLOWED);
    const browser = new Browser(server);
    await browser.signIn(sent);
    const before = await env.DB.prepare('SELECT * FROM devices ORDER BY id').all();

    const device = { ...(await newDevice()).request, id: other.request.device?.id };
    const { authKey } = account.request;
    const response = await browser.post('/api/identity/unlock/auth-key', { authKey, device });

    await expectError(response, 403, 'proof_rejected');
    const after = await env.DB.prepare('SELECT * FROM devices ORDER BY id').all();
    expect(after.results).toEqual(before.results);
  });
});

describe('端末が外されたかの確認', () => {
  it('セッションなしで聞け、外されたときだけ removed を返す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const { accountId, device } = account.request;
    if (!device) throw new Error('unexpected');
    const anonymous = new Browser(server);
    const ask = async (
      overrides: { account?: string; device?: string } = {},
      challengeFrom: () => Promise<string> = () => anonymous.statusChallenge(),
    ) => {
      const challenge = await challengeFrom();
      const signed = {
        purpose: 'device-status',
        account: accountId,
        device: device.id,
        challenge: bytesOf(challenge),
        ...overrides,
      } as const;
      return anonymous.post('/api/identity/device-status', {
        accountId: signed.account,
        deviceId: signed.device,
        challenge,
        signature: base64Url(await signDeviceProof(account.device.privateKey, signed)),
      });
    };

    expect(await (await ask()).json()).toEqual({ status: 'active' });
    await env.DB.exec('UPDATE devices SET removed_at = 1');
    expect(await (await ask()).json()).toEqual({ status: 'removed' });
    // 外した端末のセッションは使えず、署名でも開けない
    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
    const session = await anonymous.signIn(sent);
    const proof = await signUnlock(session, account, await anonymous.unlockChallenge());
    const unlock = await anonymous.post('/api/identity/unlock/device', proof);
    await expectError(unlock, 403, 'proof_rejected');

    // 知らない端末やアカウントを、外されたとは答えない
    const unknown = crypto.randomUUID();
    await expectError(await ask({ device: unknown }), 403, 'proof_rejected');
    await expectError(await ask({ account: unknown }), 403, 'proof_rejected');
    const wrongPurpose = await ask({}, () => anonymous.unlockChallenge());
    await expectError(wrongPurpose, 403, 'proof_rejected');
  });
});

describe('漏らさない', () => {
  it('DB に、アドレス・コード・トークン・authKey をそのまま置かない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    await browser.copy().requestCode(ALLOWED);
    const stored = await dump();

    expect(stored).toContain(account.request.accountId);
    for (const secret of [
      'example.com',
      ...sent.map(({ code }) => `"${code}"`),
      ...browser.cookies.values(),
      account.request.authKey,
    ]) {
      expect(stored).not.toContain(secret);
    }
  });

  it('成功しても失敗しても、ログには決まった文しか出さない', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    await browser.post('/api/registration', { ...account.request, authKey: 'broken' });
    await browser.verify(crypto.randomUUID(), '123456');
    expect(logs.flatMap((spy) => spy.mock.calls)).toEqual([]);

    const broken = new Browser(new Server({ DB: undefined }));
    broken.cookies.set(SESSION_COOKIE, base64Url(new Uint8Array(32)));
    for (const path of POSTS) {
      await expectError(await broken.post(path, account.request), 500, 'internal_error');
    }
    const calls = logs.flatMap((spy) => spy.mock.calls);
    expect(calls).toHaveLength(POSTS.length);
    expect(new Set(calls.map(String))).toEqual(new Set(['unhandled_error']));
  });
});
