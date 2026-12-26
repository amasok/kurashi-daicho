// パスキーを壊しにいく側のテスト: 同時実行、途中の失敗、壊れた本文、知らせの枠、マイグレーション
import { passkeysResponseSchema } from '@torisetsu/contract/identity';
import { applyD1Migrations, createScheduledController, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/app/index.ts';
import {
  addPasskey,
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  expectError,
  newPasskey,
  OTHER_ALLOWED,
  passkeyRequest,
  register,
  Server,
  SESSION_COOKIE,
  sessionOf,
} from './support/client.ts';

const PASSKEYS = '/api/identity/passkeys';
const LOGIN = `${PASSKEYS}/login`;
const HOUR = 60 * 60_000;

const run = (scheduledTime: number, overrides: Partial<Record<keyof Env, unknown>> = {}) =>
  worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), {
    ...env,
    EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    ...overrides,
  } as Env);

/** batch が `size` 個そろうまで待たせて、読んだ後・書く前で必ず重ならせる */
function lockstep() {
  let size = 0;
  let waiting: (() => void)[] = [];
  const db = new Proxy(env.DB, {
    get(target, name) {
      if (name !== 'batch') return (Reflect.get(target, name) as () => unknown).bind(target);
      return async (statements: D1PreparedStatement[]) => {
        if (size > 0) {
          const { promise, resolve } = Promise.withResolvers<undefined>();
          waiting.push(() => {
            resolve(undefined);
          });
          if (waiting.length === size) {
            for (const release of waiting) release();
            [size, waiting] = [0, []];
          }
          await promise;
        }
        return target.batch(statements);
      };
    },
  });
  return {
    db,
    arm: (next: number) => {
      size = next;
    },
  };
}

const failOn = (event: string) =>
  env.DB.prepare(
    `CREATE TRIGGER broken BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'broken'); END`,
  ).run();

describe('同時に送る', () => {
  it('同じ使い捨ての値で別々のパスキーを足しても、足せるのは 1 つで、知らせも 1 通', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const mails = sent.length;
    const challenge = await browser.passkeyChallenge();
    const bodies = await Promise.all(
      Array.from({ length: 4 }, async () => passkeyRequest(account, await newPasskey(), challenge)),
    );
    const statuses = await Promise.all(
      bodies.map(async (body) => (await browser.addPasskey(body)).status),
    );
    expect(statuses.sort()).toEqual([204, 403, 403, 403]);
    expect([await count('passkeys'), await count('notices'), sent.length - mails]).toEqual([
      1, 0, 1,
    ]);
  });

  it('同じ認証器を別々の値で同時に足しても、行は 1 つ', async () => {
    const { db, arm } = lockstep();
    const { browser, account } = await register(new Server({ DB: db }), captureMail());
    const passkey = await newPasskey();
    const first = await passkeyRequest(account, passkey, await browser.passkeyChallenge());
    const second = await passkeyRequest(account, passkey, await browser.passkeyChallenge());
    arm(2);
    const statuses = await Promise.all(
      [first, second].map(async (body) => (await browser.addPasskey(body)).status),
    );
    expect(statuses.sort()).toEqual([204, 403]);
    expect(await count('passkeys')).toBe(1);
  });

  it('署名の回数が同じ応答を別々の値で同時に送ると、書く直前に重なっても 1 つだけ通る', async () => {
    const { db, arm } = lockstep();
    const server = new Server({ DB: db });
    const { browser, account } = await register(server, captureMail());
    const { authenticator } = await addPasskey(browser, account, 3);
    const clients = [new Browser(server), new Browser(server), new Browser(server)];
    const bodies: unknown[] = [];
    for (const client of clients) {
      const challenge = await client.passkeyLoginChallenge();
      const passkey = await authenticator.assert(challenge, account.request.accountId, {
        signCount: 4,
      });
      bodies.push({ challenge, passkey });
    }
    const before = await count('sessions');
    arm(3);
    const statuses = await Promise.all(
      clients.map(async (client, index) => (await client.post(LOGIN, bodies[index])).status),
    );
    expect(statuses.sort()).toEqual([200, 403, 403]);
    expect(await count('sessions')).toBe(before + 1);
    expect(await count('passkeys', 'sign_count = 4')).toBe(1);
  });

  it('追加とログアウトを同時に送ると、足せたときだけ行が残る', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    const [added, loggedOut] = await Promise.all([
      browser.copy().addPasskey(body),
      browser.copy().post('/api/identity/logout'),
    ]);
    expect(loggedOut.status).toBe(204);
    expect([204, 401, 403]).toContain(added.status);
    expect(await count('passkeys')).toBe(added.status === 204 ? 1 : 0);
    expect(await count('notices')).toBe(0);
  });
});

describe('途中で書けない・状態が変わる', () => {
  it('知らせが書けなければ、パスキーも残らない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { browser, account } = await register(new Server(), captureMail());
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    await failOn('INSERT ON notices');
    expect((await browser.addPasskey(body)).status).toBe(500);
    expect([await count('passkeys'), await count('notices')]).toEqual([0, 0]);
  });

  it.each(['UPDATE ON passkeys', 'DELETE ON sessions'])(
    'ログインの batch が %s で失敗したら、新しいセッションを残さず、前のセッションも残る',
    async (event) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { browser, account } = await register(new Server(), captureMail());
      const { authenticator } = await addPasskey(browser, account, 1);
      const [sessions, cookie] = [await count('sessions'), browser.cookies.get(SESSION_COOKIE)];
      await failOn(event);
      const response = await browser.logInWithPasskey(authenticator, account.request.accountId, {
        signCount: 2,
      });
      expect(response.status).toBe(500);
      expect([await count('sessions'), await count('passkeys', 'sign_count = 1')]).toEqual([
        sessions,
        1,
      ]);
      expect(browser.cookies.get(SESSION_COOKIE)).toBe(cookie);
      await sessionOf(await browser.get('/api/identity/session'));
    },
  );

  it.each(['DELETE FROM passkeys', 'UPDATE accounts SET disabled_at = 1'])(
    'ログインを確かめている間に状態が変わったら、セッションを作らない (%s)',
    async (change) => {
      let armed = false;
      const db = new Proxy(env.DB, {
        get(target, name) {
          if (name !== 'batch') return (Reflect.get(target, name) as () => unknown).bind(target);
          return async (statements: D1PreparedStatement[]) => {
            if (armed) await env.DB.prepare(change).run();
            return target.batch(statements);
          };
        },
      });
      const server = new Server({ DB: db });
      const { browser, account } = await register(server, captureMail());
      const { authenticator } = await addPasskey(browser, account);
      armed = true;
      const other = new Browser(server);
      await expectError(
        await other.logInWithPasskey(authenticator, account.request.accountId),
        403,
        'passkey_rejected',
      );
      expect(other.cookies.has(SESSION_COOKIE)).toBe(false);
      expect(await count('sessions', 'passkey_id IS NOT NULL')).toBe(0);
    },
  );
});

describe('おかしな本文', () => {
  const garbage = () => base64Url(crypto.getRandomValues(new Uint8Array(200)));

  it('中身が壊れた追加とログインは、500 にせず断る', async () => {
    const server = new Server();
    const { browser, account } = await register(server, captureMail());
    const { authenticator } = await addPasskey(browser, account);
    for (const field of ['clientDataJSON', 'attestationObject'] as const) {
      const body = await passkeyRequest(
        account,
        await newPasskey(),
        await browser.passkeyChallenge(),
      );
      body.passkey[field] = garbage();
      await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');
    }
    const fields = ['clientDataJSON', 'authenticatorData', 'signature', 'userHandle'] as const;
    for (const field of fields) {
      const challenge = await browser.passkeyLoginChallenge();
      const passkey = await authenticator.assert(challenge, account.request.accountId);
      passkey[field] = field === 'userHandle' ? base64Url(new Uint8Array(36)) : garbage();
      await expectError(
        await new Browser(server).post(LOGIN, { challenge, passkey }),
        403,
        'passkey_rejected',
      );
    }
    expect(await count('passkeys')).toBe(1);
  });

  it('知らない署名の種類の鍵は足せない', async () => {
    const { browser, account } = await register(new Server(), captureMail());
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    const bytes = bytesOf(body.passkey.attestationObject);
    // COSE の {1: 2, 3: -7, -1: 1} の -7 を、使わない番号にする
    const at = bytes.findIndex(
      (byte, index) => byte === 0x03 && bytes[index + 1] === 0x26 && bytes[index + 2] === 0x20,
    );
    expect(at).toBeGreaterThan(0);
    bytes[at + 1] = 0x25;
    body.passkey.attestationObject = base64Url(bytes);
    await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');
  });

  it('知らない種類・余分な項目・長さ違いは 400、大きすぎる本文は 413 で、何も書かない', async () => {
    const { browser, account } = await register(new Server(), captureMail());
    const body = await passkeyRequest(
      account,
      await newPasskey(),
      await browser.passkeyChallenge(),
    );
    for (const broken of [
      { ...body, label: 'toaster' },
      { ...body, accountId: account.request.accountId },
      { ...body, keyWrap: base64Url(new Uint8Array(60)) },
      { ...body, keyWrap: base64Url(new Uint8Array(62)) },
      { ...body, passkey: { ...body.passkey, id: base64Url(new Uint8Array(15)) } },
      { ...body, passkey: { ...body.passkey, id: "x' OR '1'='1' --aaaaaaaa" } },
      [body],
      null,
    ]) {
      await expectError(await browser.post(PASSKEYS, broken), 400, 'invalid_request');
    }
    const huge = { ...body, padding: 'a'.repeat(9000) };
    await expectError(await browser.post(PASSKEYS, huge), 413, 'payload_too_large');
    await expectError(await browser.post(LOGIN, huge), 413, 'payload_too_large');
    expect(await count('passkeys')).toBe(0);
    // ここまでで使い捨ての値は使っていない
    expect((await browser.addPasskey(body)).status).toBe(204);
  });

  it('ログインの値の発行は、だれでも行を書ける側の上限で止まる', async () => {
    const limiter = { limit: () => Promise.resolve({ success: false }) };
    const browser = new Browser(new Server({ ANONYMOUS_WRITE_LIMITER: limiter }));
    await expectError(await browser.post(`${LOGIN}/challenges`), 429, 'too_many_requests');
    expect(await count('challenges')).toBe(0);
  });

  it('ほかのアカウントのパスキーは、一覧にも包みにも登録済みの ID にも出ない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    await addPasskey(browser, account);
    const { browser: other } = await register(server, sent, OTHER_ALLOWED);
    const listed = passkeysResponseSchema.parse(await (await other.get(PASSKEYS)).json());
    expect(listed.passkeys).toEqual([]);
    expect(await (await other.get(`${PASSKEYS}/key-wraps`)).json()).toMatchObject({
      passkeys: [],
    });
    expect(await (await other.post(`${PASSKEYS}/challenges`)).json()).toMatchObject({
      registeredIds: [],
    });
  });
});

describe('知らせの枠と送り直し', () => {
  it('枠がない間は送らずに残し、次の日に 1 度だけ送る。コードの数は増えない', async () => {
    const sent = captureMail();
    const server = new Server({ EMAIL_NOTICE_DAILY_LIMIT: '1' });
    const { browser, account } = await register(server, sent);
    await addPasskey(browser, account);
    await addPasskey(browser, account);
    const codes = async () =>
      (
        await env.DB.prepare(
          "SELECT scope, period, sent FROM email_sends WHERE scope <> 'notice'",
        ).all()
      ).results;
    const before = await codes();
    const limit = { EMAIL_NOTICE_DAILY_LIMIT: '1' };
    await run(server.time + HOUR, limit);
    expect([sent.length, await count('notices')]).toEqual([2, 1]);
    // 期限の切れた行は cron が消すので、残った行が増えていないことを見る
    expect(before).toEqual(expect.arrayContaining(await codes()));
    await run(server.time + 24 * HOUR, limit);
    await run(server.time + 48 * HOUR, limit);
    expect([sent.length, await count('notices')]).toEqual([3, 0]);
  });

  it('月の枠を使い切ると、日が変わっても送らない', async () => {
    const sent = captureMail();
    const limit = { EMAIL_NOTICE_MONTHLY_LIMIT: '1' };
    const server = new Server(limit);
    server.time = Date.UTC(2026, 11, 10);
    const { browser, account } = await register(server, sent);
    await addPasskey(browser, account);
    await addPasskey(browser, account);
    await run(server.time + 48 * HOUR, limit);
    expect([sent.length, await count('notices')]).toEqual([2, 1]);
  });

  it('1 通が失敗しても、ほかの人の分は送る', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let down = false;
    const sent = captureMail(() => new Response('{}', { status: down ? 429 : 200 }));
    const server = new Server();
    const first = await register(server, sent);
    const second = await register(server, sent, OTHER_ALLOWED);
    down = true;
    await addPasskey(first.browser, first.account);
    server.time += 1;
    await addPasskey(second.browser, second.account);
    down = false;
    // 古いほうは、宛先の暗号文が壊れていて開けない
    await env.DB.prepare("UPDATE accounts SET email_ciphertext = 'AAAA' WHERE id = ?")
      .bind(first.account.request.accountId)
      .run();
    const mails = sent.length;
    await run(server.time + HOUR);
    expect(sent.slice(mails).map(({ to }) => to)).toEqual([OTHER_ALLOWED]);
    expect(await count('notices')).toBe(1);
  });

  it('残っている間に許可リストから外れたら、送らずに消す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let status = 200;
    const sent = captureMail(() => new Response('{}', { status }));
    const server = new Server();
    const { browser, account } = await register(server, sent);
    status = 500;
    await addPasskey(browser, account);
    const mails = sent.length;
    await run(server.time + HOUR, { EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED });
    expect([sent.length, await count('notices')]).toEqual([mails, 0]);
  });
});

describe('0002 のマイグレーション', () => {
  it('前からあるセッションと端末とアカウントが残り、そのまま使える', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const tables = ['accounts', 'devices', 'sessions', 'recovery_keys'];
    const rows = async () => {
      const found = [];
      for (const table of tables) {
        found.push((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results);
      }
      return found;
    };
    // 0001 だけの DB を作り、登録した行を写してから、残りを流す
    const before = await rows();
    await reset();
    await applyD1Migrations(env.DB, env.MIGRATIONS.slice(0, 1));
    for (const [index, table] of tables.entries()) {
      for (const row of before[index] ?? []) {
        const added = [
          'passkey_id',
          'email_verified_at',
          'detached_at',
          'detached_by',
          'counterpart_id',
        ];
        const columns = Object.entries(row).filter(([name]) => !added.includes(name));
        await env.DB.prepare(
          `INSERT INTO ${table} (${columns.map(([name]) => name).join()}) VALUES (${columns.map(() => '?').join()})`,
        )
          .bind(...columns.map(([, value]) => value))
          .run();
      }
    }
    await env.DB.prepare(
      "INSERT INTO challenges (value, purpose, session_id, expires_at) VALUES ('old', 'device-status', NULL, 1)",
    ).run();
    await applyD1Migrations(env.DB, env.MIGRATIONS);

    const kept = before[2]?.length ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect([await count('sessions', 'passkey_id IS NULL'), await count('devices')]).toEqual([
      kept,
      1,
    ]);
    await sessionOf(await browser.get('/api/identity/session'));
    const { authenticator } = await addPasskey(browser, account);
    await sessionOf(await browser.logInWithPasskey(authenticator, account.request.accountId));
  });

  it('パスキーのセッションには、メールのコードで入った日時を置けない', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const { authenticator } = await addPasskey(browser, account);
    await browser.logInWithPasskey(authenticator, account.request.accountId);
    await expect(
      env.DB.prepare(
        'UPDATE sessions SET email_verified_at = 1 WHERE passkey_id IS NOT NULL',
      ).run(),
    ).rejects.toThrow('CHECK');
  });

  it('登録用のセッションにはパスキーを結べない', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    const { authenticator } = await addPasskey(browser, account);
    await expect(
      env.DB.prepare(
        "UPDATE sessions SET passkey_id = ?, state = 'registration', account_id = NULL, device_id = NULL, email_hmac = 'x'",
      )
        .bind(authenticator.id)
        .run(),
    ).rejects.toThrow('CHECK');
  });
});

it('断った追加は、同じミリ秒でも知らせを残さない', async () => {
  const { browser, account } = await register(new Server(), captureMail());
  const passkey = await addPasskey(browser, account);
  const before = await count('notices');
  const body = await passkeyRequest(account, passkey, await browser.passkeyChallenge());
  await expectError(await browser.addPasskey(body), 403, 'passkey_rejected');
  expect(await count('notices')).toBe(before);
});
