// 壊しにいく側のテスト: 区切りの境目、途中で状態が変わる、batch の途中の失敗、外への送信の失敗
import { signDeviceProof } from '@torisetsu/crypto';
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/app/index.ts';
import {
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  DENIED,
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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REGISTERED = ['accounts', 'recovery_keys', 'devices', 'vaults', 'vault_key_wraps'];

const wrongCodes = (howMany: number, correct: string) =>
  Array.from({ length: howMany + 1 }, (_, index) => String(index).padStart(6, '0'))
    .filter((code) => code !== correct)
    .slice(0, howMany);

/** 確かめ終わってから、batch で書くまでの間に、ほかの出来事を割り込ませる DB */
function beforeBatch(event: () => Promise<unknown>): D1Database {
  return new Proxy(env.DB, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== 'function') return value;
      const method = value.bind(target) as (...args: unknown[]) => unknown;
      if (name !== 'batch') return method;
      return async (...args: unknown[]) => {
        await event();
        return method(...args);
      };
    },
  });
}

const sql = (statement: string) => env.DB.prepare(statement).run();

/** 指定した表への挿入・更新・削除を失敗させる。文には、漏れたら分かる目印を入れる */
const breakOn = (operation: 'INSERT' | 'UPDATE' | 'DELETE', table: string) =>
  sql(
    `CREATE TRIGGER broken BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT, 'secret-in-db-error'); END`,
  );
const repair = () => sql('DROP TRIGGER broken');

function silenceLogs() {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  return () => spies.flatMap((spy) => spy.mock.calls);
}

describe('区切りの境目と、複数の申し込み', () => {
  it('複数の申し込みを同時に使っても、アドレスの 1 日の間違いが 20 回に達したら通らない', async () => {
    const sent = captureMail();
    const server = new Server();
    // 10 分の区切りの前後で、まだ切れていないコードを 6 つ作る
    server.time += 10 * MINUTE - 1;
    const requests: { browser: Browser; requestId: string; code: string }[] = [];
    for (let index = 0; index < 6; index++) {
      if (index === 3) server.time += 1;
      const browser = new Browser(server);
      const requestId = await browser.requestCode(ALLOWED);
      requests.push({ browser, requestId, code: sent.at(-1)?.code ?? '' });
    }
    expect(sent).toHaveLength(6);
    const last = requests.pop() ?? expect.fail('申し込みがない');

    const tries = requests
      .slice(0, 4)
      .flatMap(({ browser, requestId, code }) =>
        wrongCodes(5, code).map((other) => browser.copy().verify(requestId, other)),
      );
    for (const response of await Promise.all(tries)) expect(response.status).toBe(400);

    await expectError(await last.browser.verify(last.requestId, last.code), 400, 'code_rejected');
    expect(await count('sessions')).toBe(0);
    expect(await count('email_codes', 'used = 1')).toBe(0);
  });

  it('10 分の区切りをまたいで並行して申し込んでも、区切りごとに 3 通、1 日に 10 通まで', async () => {
    const sent = captureMail();
    const server = new Server();
    server.time += 10 * MINUTE - 1;
    const burst = () =>
      Promise.all(Array.from({ length: 10 }, () => new Browser(server).requestCode(ALLOWED)));
    const totals = [];
    for (const step of [0, 1, 10 * MINUTE, 10 * MINUTE, 10 * MINUTE]) {
      server.time += step;
      await burst();
      totals.push(sent.length);
    }
    expect(totals).toEqual([3, 6, 9, 10, 10]);
  });

  it('全体の 1 か月の上限は、年の変わり目の 1 ミリ秒前まで続き、次の月で戻る', async () => {
    const sent = captureMail();
    const emails = Array.from({ length: 8 }, (_, index) => `user${String(index)}@example.com`);
    const server = new Server({
      EMAIL_RECIPIENT_ALLOWLIST: emails.join(),
      EMAIL_DAILY_LIMIT: '100',
      EMAIL_MONTHLY_LIMIT: '2',
    });
    const requestAll = () =>
      Promise.all(emails.map((email) => new Browser(server).requestCode(email)));
    server.time = Date.UTC(2027, 0, 1) - 1;
    await requestAll();
    await requestAll();
    expect(sent).toHaveLength(2);
    server.time += 1;
    await requestAll();
    expect(sent).toHaveLength(4);
  });
});

describe('上限に達した後も、許可の有無が分からない', () => {
  /** 表ごとの行の数と、数えた値の合計 */
  const written = async () => ({
    codes: await count('email_codes'),
    sends: await count('email_sends'),
    sessions: await count('sessions'),
    ...(await env.DB.prepare(
      'SELECT total(sent) AS sent, total(failures) AS failures FROM email_sends',
    ).first()),
  });

  const difference = (after: Record<string, unknown>, before: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(after).map((key) => [key, Number(after[key]) - Number(before[key])]),
    );

  const observe = async (server: Server, email: string, correct: string) => {
    const before = await written();
    const browser = new Browser(server);
    const requested = await browser.post('/api/identity/email-codes', { email });
    const { requestId } = await requested.json<{ requestId: string }>();
    const middle = await written();
    const answers = [];
    for (const code of wrongCodes(6, correct)) {
      const response = await browser.verify(requestId, code);
      answers.push([response.status, [...response.headers], await response.text()]);
    }
    return {
      status: requested.status,
      headers: [...requested.headers.keys()],
      request: difference(middle, before),
      verify: difference(await written(), middle),
      answers,
    };
  };

  it.each([
    ['アドレスの 10 分の上限', { EMAIL_DAILY_LIMIT: '1000' }, 3, 0],
    ['アドレスの 1 日の間違いの上限', { EMAIL_DAILY_LIMIT: '1000' }, 3, 5],
    ['全体の 1 日の上限 (ほかの人が使い切った)', { EMAIL_DAILY_LIMIT: '1' }, 0, 0],
  ])('%s', async (_name, settings, requests, failures) => {
    const sent = captureMail();
    const results = [];
    for (const email of [ALLOWED, DENIED]) {
      await sql('DELETE FROM email_sends');
      await sql('DELETE FROM email_codes');
      const server = new Server(settings);
      if (requests === 0) await new Browser(server).requestCode(OTHER_ALLOWED);
      // 上限を超える回数だけ申し込み、間違える。間違いの上限は区切りをまたいで 20 回にする
      const rounds = failures === 0 ? 1 : 2;
      for (let round = 0; round < rounds; round++) {
        for (let request = 0; request < requests; request++) {
          const browser = new Browser(server);
          const requestId = await browser.requestCode(email);
          for (const code of wrongCodes(failures, sent.at(-1)?.code ?? '')) {
            await browser.verify(requestId, code);
          }
        }
        server.time += 10 * MINUTE;
      }
      if (failures === 0) server.time -= 10 * MINUTE;
      const mails = sent.length;
      results.push(await observe(server, email, sent.at(-1)?.code ?? ''));
      // 10 分の区切りをまたいだ場合を除き、上限の後は 1 通も送らない
      if (failures === 0) expect(sent).toHaveLength(mails);
    }
    expect(results[0]).toEqual(results[1]);
  });
});

describe('メールの送信の失敗', () => {
  it.each([
    ['オフライン', () => Promise.reject(new TypeError(`network down ${ALLOWED}`))],
    ['400', () => Promise.resolve(new Response(ALLOWED, { status: 400 }))],
    ['500', () => Promise.resolve(new Response(ALLOWED, { status: 500 }))],
    [
      '転送',
      () =>
        Promise.resolve(
          new Response(null, { status: 307, headers: { Location: 'https://evil.example/' } }),
        ),
    ],
  ])('%s でも応答は同じで、決まった文だけをログに出し、送り直さない', async (_name, respond) => {
    const logged = silenceLogs();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond);
    const browser = new Browser(new Server({ APP_ENV: 'production', ...MAIL }));

    const response = await browser.post('/api/identity/email-codes', { email: ALLOWED });

    expect(response.status).toBe(202);
    expect(Object.keys(await response.json<object>())).toEqual(['requestId']);
    expect(logged()).toEqual([['mail_failed']]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });
});

const MAIL = { RESEND_API_KEY: 'test-key', EMAIL_SENDER: 'torisetsu@example.com' };

describe('登録の途中の失敗と競争', () => {
  const signedIn = async (server = new Server()) => {
    const sent = captureMail();
    const browser = new Browser(server);
    await browser.signIn(sent);
    return { sent, server, browser, request: (await newAccount()).request };
  };

  it.each([...REGISTERED, 'sessions'])(
    '%s への書き込みで失敗したら何も残らず、中身を出さず、同じセッションでやり直せる',
    async (table) => {
      const { browser, request } = await signedIn();
      const logged = silenceLogs();
      await breakOn('INSERT', table);

      const response = await browser.post('/api/registration', request);

      expect(response.headers.getSetCookie()).toEqual([]);
      await expectError(response, 500, 'internal_error');
      expect(logged()).toEqual([['unhandled_error']]);
      for (const name of REGISTERED) expect([name, await count(name)]).toEqual([name, 0]);
      expect(await count('sessions', "state = 'open'")).toBe(0);
      await repair();
      await sessionOf(await browser.post('/api/registration', request));
    },
  );

  it('別のブラウザ 2 つから同じアドレスで同時に登録すると、片方だけが通る', async () => {
    const { sent, server, browser, request } = await signedIn();
    const other = new Browser(server);
    await other.signIn(sent);
    const second = (await newAccount()).request;

    const responses = await Promise.all([
      browser.post('/api/registration', request),
      other.post('/api/registration', second),
    ]);

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    for (const table of REGISTERED) expect([table, await count(table)]).toEqual([table, 1]);
    expect(await count('sessions', "state = 'open'")).toBe(1);
  });

  it.each([
    ['登録用のセッションが消えた', 'DELETE FROM sessions'],
    ['登録用のセッションが切れた', 'UPDATE sessions SET expires_at = 0'],
  ])('確かめた後、書く前に%sら、何も書かない', async (_name, statement) => {
    const server = new Server();
    const { browser, request } = await signedIn(server);
    silenceLogs();
    Object.assign(server.env, { DB: beforeBatch(() => sql(statement)) });

    const response = await browser.post('/api/registration', request);

    expect(response.status).not.toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    for (const table of REGISTERED) expect([table, await count(table)]).toEqual([table, 0]);
    expect(await count('sessions', "state = 'open'")).toBe(0);
  });

  it.each([
    ['アカウントを無効にした', 'UPDATE accounts SET disabled_at = 1'],
    ['端末を外した', 'UPDATE devices SET removed_at = 1'],
  ])('%s後の送り直しは、成功にしない', async (_name, statement) => {
    const { browser, request } = await signedIn();
    const retry = browser.copy();
    await sessionOf(await browser.post('/api/registration', request));
    const before = await count('sessions');
    await sql(statement);

    const response = await retry.post('/api/registration', request);

    await expectError(response, 409, 'already_registered');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await count('sessions')).toBe(before);
  });
});

describe('開いている途中で、状態が変わる', () => {
  /** 覚えた端末を持つアカウントで、鍵待ちになったブラウザ */
  async function pending() {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const browser = new Browser(server);
    const session = await browser.signIn(sent);
    const byDevice = async () =>
      browser.post(
        '/api/identity/unlock/device',
        await signUnlock(session, account, await browser.unlockChallenge()),
      );
    const byAuthKey = (device: unknown) =>
      browser.post('/api/identity/unlock/auth-key', {
        authKey: account.request.authKey,
        device,
      });
    return { sent, server, browser, account, byDevice, byAuthKey };
  }

  const events: [string, string][] = [
    ['アカウントが無効になった', 'UPDATE accounts SET disabled_at = 1'],
    ['鍵待ちのセッションが消えた', "DELETE FROM sessions WHERE state = 'key-pending'"],
    [
      '鍵待ちのセッションが切れた',
      "UPDATE sessions SET expires_at = 0 WHERE state = 'key-pending'",
    ],
  ];

  it.each([
    ...events,
    ['端末が外された', 'UPDATE devices SET removed_at = 1'],
    ['端末の公開鍵が替わった', "UPDATE devices SET public_key = 'x'"],
  ])('端末の署名: 確かめた後、書く前に%sら、開かない', async (_name, statement) => {
    const { server, byDevice } = await pending();
    Object.assign(server.env, { DB: beforeBatch(() => sql(statement)) });

    await expectError(await byDevice(), 403, 'proof_rejected');
    // 残るのは、登録のときのセッションだけ
    expect(await count('sessions', "state = 'open'")).toBe(1);
  });

  it.each([...events, ['authKey が替わった', "UPDATE accounts SET auth_key_hash = 'x'"]])(
    'authKey: 確かめた後、書く前に%sら、開かず端末も足さない',
    async (_name, statement) => {
      const { server, byAuthKey } = await pending();
      const device = (await newDevice()).request;
      Object.assign(server.env, { DB: beforeBatch(() => sql(statement)) });

      await expectError(await byAuthKey(device), 403, 'proof_rejected');
      expect(await count('sessions', "state = 'open'")).toBe(1);
      expect(await count('devices')).toBe(1);
    },
  );

  it('外した端末の ID と鍵を送り直しても、authKey で戻せない', async () => {
    const { account, byAuthKey } = await pending();
    await sql('UPDATE devices SET removed_at = 1');

    await expectError(await byAuthKey(account.request.device), 403, 'proof_rejected');
    expect(await count('devices', 'removed_at = 1')).toBe(1);
  });

  it('同じ鍵待ちから、違う端末で同時に開くと、開くのも端末が増えるのも 1 つだけ', async () => {
    const { byAuthKey } = await pending();
    const devices = await Promise.all([newDevice(), newDevice(), newDevice()]);

    const responses = await Promise.all(devices.map(({ request }) => byAuthKey(request)));

    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(await count('devices')).toBe(2);
    expect(await count('sessions', "state = 'open'")).toBe(2);
  });

  it.each([
    ['INSERT', 'devices'],
    ['INSERT', 'sessions'],
    ['DELETE', 'sessions'],
  ] as const)(
    '%s ON %s で失敗したら、端末も開いたセッションも残らない',
    async (operation, table) => {
      const { browser, byAuthKey } = await pending();
      const logged = silenceLogs();
      await breakOn(operation, table);

      await expectError(await byAuthKey((await newDevice()).request), 500, 'internal_error');

      expect(logged()).toEqual([['unhandled_error']]);
      expect(await count('devices')).toBe(1);
      expect(await count('sessions', "state = 'open'")).toBe(1);
      await repair();
      expect(await sessionOf(await browser.get('/api/identity/session'))).toMatchObject({
        state: 'key-pending',
      });
    },
  );

  it('鍵待ちは、期限ちょうどで使えなくなる', async () => {
    const { server, browser, byAuthKey } = await pending();
    server.time += 15 * MINUTE - 1;
    await sessionOf(await browser.get('/api/identity/session'));
    server.time += 1;
    await expectError(await byAuthKey(null), 401, 'unauthenticated');
  });

  it('覚えた端末の「開いた」は、30 日の期限の直前まで使える', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser } = await register(server, sent);
    server.time += 30 * DAY - 1;
    await sessionOf(await browser.get('/api/identity/session'));
    server.time += 1;
    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
  });

  it('コードで入り直すと、前のセッションの Cookie は使えなくなる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser } = await register(server, sent);
    const before = browser.copy();

    await browser.signIn(sent);

    await expectError(await before.get('/api/identity/session'), 401, 'unauthenticated');
  });

  it.each(["' OR 1=1 --", '%00', '%E0%A4%A', 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(4000)])(
    '形のおかしいセッションの Cookie (%#) は 401',
    async (value) => {
      const logged = silenceLogs();
      const browser = new Browser(new Server());
      browser.cookies.set(SESSION_COOKIE, value);
      await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
      expect((await browser.post('/api/identity/logout')).status).toBe(204);
      expect(logged()).toEqual([]);
    },
  );
});

describe('漏らさない (正常な流れの応答)', () => {
  it('応答の本文に、アドレス・コード・トークン・authKey を入れない', async () => {
    const sent = captureMail();
    const server = new Server();
    const bodies: string[] = [];
    const original = server.fetch.bind(server);
    server.fetch = async (path, init) => {
      const response = await original(path, init);
      bodies.push(await response.clone().text());
      return response;
    };
    const { browser, account } = await register(server, sent);
    const tokens = [...browser.cookies.values()];
    await browser.signIn(sent);
    tokens.push(...browser.cookies.values());
    await browser.get('/api/identity/recovery-key');
    await browser.get('/api/vault/key-wraps');
    await browser.post('/api/identity/unlock/auth-key', {
      authKey: account.request.authKey,
      device: null,
    });
    tokens.push(...browser.cookies.values());

    const all = bodies.join('\n');
    for (const secret of [
      'example.com',
      account.request.authKey,
      ...tokens,
      ...sent.map(({ code }) => `"${code}"`),
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(await dump()).not.toContain(ALLOWED);
    expect(await dump()).not.toContain(OTHER_ALLOWED);
  });
});

describe('片付けの境界', () => {
  const run = (scheduledTime: number) =>
    worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), env);

  it('期限ちょうどの行は消し、1 回で消すのは表ごとに 10,000 行まで', async () => {
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10002)
       INSERT INTO challenges SELECT 'v' || i, 'device-status', NULL, CASE WHEN i = 10002 THEN 1001 ELSE 1000 END FROM n`,
    ).run();

    await run(1000);
    expect(await count('challenges')).toBe(2);
    await run(1000);
    expect(await count('challenges')).toBe(1);
  });

  it('消せなくても例外を外に出さず、決まった文だけをログに出す', async () => {
    const logged = silenceLogs();
    await sql("INSERT INTO challenges VALUES ('v', 'device-status', NULL, 1)");
    await breakOn('DELETE', 'challenges');

    await run(1000);

    expect(logged()).toEqual([['unhandled_error']]);
  });
});

describe('二重の守りが、片方ずつでも効く', () => {
  it('送らなかった印の申し込みは、コードが合っていても通らない', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    const requestId = await browser.requestCode(ALLOWED);
    await sql('UPDATE email_codes SET sent = 0');

    await expectError(await browser.verify(requestId, sent[0]?.code ?? ''), 400, 'code_rejected');
  });

  it('ほかの人の端末の ID と公開鍵を知っていても、自分のセッションに結び付けられない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const { account: victim } = await register(server, sent, OTHER_ALLOWED);
    const browser = new Browser(server);
    await browser.signIn(sent);

    const response = await browser.post('/api/identity/unlock/auth-key', {
      authKey: account.request.authKey,
      device: victim.request.device,
    });

    await expectError(response, 403, 'proof_rejected');
    expect(await count('sessions', `device_id = '${victim.request.device?.id ?? ''}'`)).toBe(1);
  });

  it('端末の状態は、知っている端末の ID だけでは聞けない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const { account: other } = await register(server, sent, OTHER_ALLOWED);
    const { accountId, device } = account.request;
    if (!device) throw new Error('unexpected');
    const anonymous = new Browser(server);

    for (const removed of ['NULL', '1']) {
      await sql(`UPDATE devices SET removed_at = ${removed}`);
      const challenge = await anonymous.statusChallenge();
      const statement = {
        purpose: 'device-status',
        account: accountId,
        device: device.id,
        challenge: bytesOf(challenge),
      } as const;
      // ほかの端末の鍵の署名
      const signature = await signDeviceProof(other.device.privateKey, statement);
      const response = await anonymous.post('/api/identity/device-status', {
        accountId,
        deviceId: device.id,
        challenge,
        signature: base64Url(signature),
      });
      await expectError(response, 403, 'proof_rejected');
    }
  });

  it('覚えない端末の送り直しでも、アカウントの ID が違えば断る', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    await browser.signIn(sent);
    const request = { ...(await newAccount()).request, device: null };
    const retry = browser.copy();
    await sessionOf(await browser.post('/api/registration', request));

    const changed = { ...request, accountId: crypto.randomUUID() };
    await expectError(await retry.post('/api/registration', changed), 409, 'already_registered');
  });

  it('送り直しで、端末の ID が同じでも公開鍵が違えば断る', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    await browser.signIn(sent);
    const { request } = await newAccount();
    const retry = browser.copy();
    await sessionOf(await browser.post('/api/registration', request));
    const { publicKey } = (await newDevice()).request;

    const changed = { ...request, device: request.device && { ...request.device, publicKey } };
    await expectError(await retry.post('/api/registration', changed), 409, 'already_registered');
  });
});
