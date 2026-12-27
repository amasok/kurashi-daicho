// 鍵の管理を壊しにいく: 要求の形、使えないセッション、メールの失敗、順番と並行
import {
  generateRecoveryKey,
  type RecoveryKey,
  unwrapSecret,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
  wrapSecret,
} from '@torisetsu/crypto';
import {
  passkeyKeyWrapsResponseSchema,
  recoveryKeyWrapResponseSchema,
} from '@torisetsu/contract/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { newNotice } from '../src/contexts/identity/application/notice.ts';
import { sessionStore } from '../src/contexts/identity/infrastructure/session-store.ts';
import { agentsConnected } from '../src/contexts/agent/infrastructure/token-store.ts';
import {
  removeSubscriptions,
  subscribed,
} from '../src/contexts/reminder/infrastructure/reminder-store.ts';
import {
  type Account,
  addPasskey,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  expectError,
  newDevice,
  newPasskey,
  ORIGIN,
  OTHER_ALLOWED,
  passkeyRequest,
  register,
  Server,
  sessionOf,
  signUnlock,
} from './support/client.ts';
import { runDaily } from './support/reset.ts';

const ROOT = '/api/identity';
const PASSKEYS = `${ROOT}/passkeys`;
const REMOVE_PASSKEY = `${ROOT}/passkeys/remove`;
const RECOVERY_KEY = `${ROOT}/recovery-key`;
const REMOVE_DEVICE = `${ROOT}/devices/remove`;
const END_OTHERS = `${ROOT}/sessions/end-others`;
const UNLOCK_AUTH = `${ROOT}/unlock/auth-key`;
const HOUR = 60 * 60_000;

async function setUp() {
  const sent = captureMail();
  const server = new Server();
  return { sent, server, ...(await register(server, sent)) };
}

async function replacement(account: Account, version: number) {
  const { accountId, authKey } = account.request;
  const recoveryKey = generateRecoveryKey();
  const wrap = await wrapSecret(
    await wrappingKeyFromRecoveryKey(recoveryKey),
    { account: accountId, target: accountId, version: version + 1 },
    account.accountKey,
  );
  return { recoveryKey, body: { authKey, version, wrap: base64Url(wrap) } };
}

async function opens(browser: Browser, account: Account, recoveryKey: RecoveryKey) {
  const { version, wrap } = recoveryKeyWrapResponseSchema.parse(
    await (await browser.get(RECOVERY_KEY)).json(),
  );
  const { accountId } = account.request;
  return unwrapSecret(
    await wrappingKeyFromRecoveryKey(recoveryKey),
    { account: accountId, target: accountId, version },
    bytesOf(wrap),
  ).then(
    (accountKey) => String(accountKey) === String(account.accountKey),
    () => false,
  );
}

const statusOf = async (browser: Browser) => (await browser.get(`${ROOT}/session`)).status;

/** 変わってはいけないものの写し */
async function snapshot() {
  const tables = ['passkeys', 'recovery_keys', 'devices', 'sessions', 'notices'];
  const rows = await Promise.all(
    tables.map((table) => env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()),
  );
  return rows.map(({ results }) => results);
}

/** パスキー 1 つと、復旧キーで開いた別の端末がある状態 */
async function twoDevices() {
  const base = await setUp();
  const { sent, server, browser, account } = base;
  const passkey = await addPasskey(browser, account);
  const other = new Browser(server);
  await other.signIn(sent);
  const device = await newDevice();
  await sessionOf(
    await other.post(UNLOCK_AUTH, { authKey: account.request.authKey, device: device.request }),
  );
  const added = await passkeyRequest(account, await newPasskey(), await browser.passkeyChallenge());
  const { authKey } = account.request;
  const changes: [string, object][] = [
    [PASSKEYS, added],
    [REMOVE_PASSKEY, { authKey, passkeyId: passkey.authenticator.id }],
    [RECOVERY_KEY, (await replacement(account, 1)).body],
    [REMOVE_DEVICE, { authKey, deviceId: device.request.id }],
    [END_OTHERS, { authKey }],
  ];
  return { ...base, passkey, other, device, changes };
}

describe('要求の形', () => {
  it('版の境界・余分な項目・長さ違いは 400 で、何も変えず、知らせもしない', async () => {
    const { sent, browser, account, changes } = await twoDevices();
    const before = await snapshot();
    const mails = sent.length;
    const { authKey } = account.request;
    const good = (await replacement(account, 1)).body;
    const badRecovery: unknown[] = [
      ...[0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1, true].map((version) => ({
        ...good,
        version,
      })),
      { ...good, wrap: base64Url(new Uint8Array(60)) },
      { ...good, wrap: base64Url(new Uint8Array(62)) },
      { ...good, wrap: null },
      { ...good, authKey: base64Url(new Uint8Array(31)) },
      { ...good, authKey: `${authKey}=` },
      { ...good, accountId: account.request.accountId },
    ];
    for (const body of badRecovery) {
      await expectError(await browser.post(RECOVERY_KEY, body), 400, 'invalid_request');
    }
    for (const [path, body] of changes) {
      for (const broken of [{ ...body, extra: 1 }, [body], null, {}]) {
        await expectError(await browser.post(path, broken), 400, 'invalid_request');
      }
    }
    for (const passkeyId of ['a', 'a'.repeat(1400), "' OR 1=1 --", 1]) {
      const response = await browser.post(REMOVE_PASSKEY, { authKey, passkeyId });
      expect(response.status).toBe(400);
    }
    for (const deviceId of ['', '%', "' OR 1=1 --", [account.request.device?.id]]) {
      const response = await browser.post(REMOVE_DEVICE, { authKey, deviceId });
      expect(response.status).toBe(400);
    }
    expect(await snapshot()).toEqual(before);
    expect(sent).toHaveLength(mails);
  });

  it('版が大きすぎても、合わない版として断る', async () => {
    const { browser, account } = await setUp();
    const { body } = await replacement(account, 1);
    const huge = { ...body, version: Number.MAX_SAFE_INTEGER };
    await expectError(await browser.post(RECOVERY_KEY, huge), 403, 'proof_rejected');
    expect(await opens(browser, account, account.recoveryKey)).toBe(true);
  });

  it('別のサイトから、または JSON でない書き込みは通らない', async () => {
    const { browser, changes } = await twoDevices();
    const before = await snapshot();
    for (const [path, body] of changes) {
      const foreign = await browser.post(path, body, { Origin: 'https://evil.example' });
      expect(foreign.status).toBeGreaterThanOrEqual(400);
      expect(foreign.status).toBeLessThan(500);
      const plain = await browser.post(path, body, { 'Content-Type': 'text/plain' });
      expect(plain.status).toBeGreaterThanOrEqual(400);
      expect(plain.status).toBeLessThan(500);
      const bare = await browser.send(path, { method: 'POST', body: JSON.stringify(body) });
      expect(bare.status).toBeGreaterThanOrEqual(400);
      expect(bare.status).toBeLessThan(500);
      const huge = await browser.send(path, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, padding: 'a'.repeat(20_000) }),
      });
      expect(huge.status).toBeGreaterThanOrEqual(400);
      expect(huge.status).toBeLessThan(500);
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe('使えないセッション', () => {
  it('authKey が違えば、どの変更も、ほかのセッションを含めて何も変えない', async () => {
    const { sent, browser, changes } = await twoDevices();
    const before = await snapshot();
    const mails = sent.length;
    for (const [path, body] of changes.slice(1)) {
      const wrong = { ...body, authKey: base64Url(new Uint8Array(32)) };
      await expectError(await browser.post(path, wrong), 403, 'proof_rejected');
    }
    expect(await snapshot()).toEqual(before);
    expect(sent).toHaveLength(mails);
  });

  // 要求を読んだ後、書く前に変わったときの守り。HTTP からは順番を作れないので、保存を直接呼ぶ
  it.each([
    ['端末が外れた', 'UPDATE devices SET removed_at = 1'],
    ['アカウントが無効になった', 'UPDATE accounts SET disabled_at = 1'],
    ['セッションが切れた', 'UPDATE sessions SET expires_at = 1'],
    ['セッションが消えた', "DELETE FROM sessions WHERE state = 'open' AND device_id IS NOT NULL"],
  ])('読んだ後に%sら、書く文の条件で断る', async (_why, sql) => {
    const { server, account } = await twoDevices();
    const row = await env.DB.prepare(
      "SELECT token_hash, id, expires_at, device_id FROM sessions WHERE state = 'open' AND device_id = ?",
    )
      .bind(account.request.device?.id)
      .first<{ token_hash: string; id: string; expires_at: number; device_id: string }>();
    const stored = await env.DB.prepare('SELECT auth_key_hash AS hash FROM accounts').first<{
      hash: string;
    }>();
    if (!row || !stored) throw new Error('unexpected');
    await env.DB.prepare(sql).run();
    const before = await snapshot();
    const { accountId } = account.request;
    const changed = await sessionStore(
      env.DB,
      () => [],
      (deviceIds, when) => removeSubscriptions(env.DB, deviceIds, when),
      { agents: agentsConnected, pushes: subscribed },
    ).endOthers({
      session: {
        state: 'open',
        id: row.id,
        tokenHash: row.token_hash,
        expiresAt: row.expires_at,
        accountId,
        deviceId: row.device_id,
        verifiedBy: 'email-code',
        emailVerifiedAt: server.time,
      },
      authKeyHash: stored.hash,
      notice: newNotice('other-sessions-ended', accountId, server.time),
      now: server.time,
    });
    expect(changed).toBe('refused');
    expect(await snapshot()).toEqual(before);
  });

  it.each(['無効にしたアカウント', '期限ちょうど', '外した端末'])(
    '%s では、どの変更も通らず、知らせもしない',
    async (why) => {
      const { sent, server, browser, other, changes, device } = await twoDevices();
      let from = browser;
      if (why === '無効にしたアカウント') {
        await env.DB.prepare('UPDATE accounts SET disabled_at = ?').bind(server.time).run();
      } else if (why === '期限ちょうど') {
        const row = await env.DB.prepare('SELECT max(expires_at) AS at FROM sessions').first<{
          at: number;
        }>();
        server.time = row?.at ?? 0;
      } else {
        // セッションの行が残っていたとしても、外した端末では変えられない
        await env.DB.prepare('UPDATE devices SET removed_at = ? WHERE id = ?')
          .bind(server.time, device.request.id)
          .run();
        from = other;
      }
      const before = await snapshot();
      const mails = sent.length;
      for (const [path, body] of changes) {
        await expectError(await from.post(path, body), 401, 'unauthenticated');
      }
      await expectError(await from.get(`${ROOT}/security`), 401, 'unauthenticated');
      expect(await snapshot()).toEqual(before);
      expect(sent).toHaveLength(mails);
    },
  );

  it('別のアカウントのセッションに、自分の authKey を付けても、どちらも変わらない', async () => {
    const { sent, server, changes } = await twoDevices();
    const stranger = await register(server, sent, OTHER_ALLOWED);
    const before = await snapshot();
    const mails = sent.length;
    for (const [path, body] of changes.slice(1)) {
      const response = await stranger.browser.post(path, body);
      await expectError(response, 403, 'proof_rejected');
    }
    expect(await snapshot()).toEqual(before);
    expect(sent).toHaveLength(mails);
  });

  it('外した端末の ID と鍵は、同じアカウントからも別のアカウントからも登録し直せない', async () => {
    const { sent, server, browser, account, device } = await twoDevices();
    const { authKey } = account.request;
    await browser.post(REMOVE_DEVICE, { authKey, deviceId: device.request.id });
    // 同じアドレスに 10 分で送れるのは 3 通まで
    server.time += HOUR;
    const again = new Browser(server);
    await again.signIn(sent);
    const body = { authKey, device: device.request };
    await expectError(await again.post(UNLOCK_AUTH, body), 403, 'proof_rejected');
    const stranger = await register(server, sent, OTHER_ALLOWED);
    const theirs = new Browser(server);
    await theirs.signIn(sent, OTHER_ALLOWED);
    const stolen = { authKey: stranger.account.request.authKey, device: device.request };
    await expectError(await theirs.post(UNLOCK_AUTH, stolen), 403, 'proof_rejected');
    expect(await count('devices', 'removed_at IS NOT NULL')).toBe(1);
  });
});

describe('メールの送信の失敗', () => {
  it.each([
    ['500', () => new Response('', { status: 500 })],
    ['429', () => new Response('', { status: 429 })],
    [
      'オフライン',
      (): Response => {
        throw new TypeError('offline');
      },
    ],
  ])('%s でも変更は通り、知らせは送り直すために残る', async (_name, respond) => {
    const { sent, server, browser, account } = await setUp();
    const other = new Browser(server);
    await other.signIn(sent);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const passkey = await addPasskey(browser, account);
    captureMail(respond);
    const { authKey } = account.request;
    const next = await replacement(account, 1);
    const statuses = [
      (await browser.post(RECOVERY_KEY, next.body)).status,
      (await browser.post(REMOVE_PASSKEY, { authKey, passkeyId: passkey.authenticator.id })).status,
      (await browser.post(END_OTHERS, { authKey })).status,
    ];
    expect(statuses).toEqual([204, 204, 204]);
    expect(await count('notices')).toBe(3);
    expect(await opens(browser, account, next.recoveryKey)).toBe(true);
  });
});

/** 種を決めた並べ替え。落ちたら、同じ順で再現できる */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 48271) % 2147483647;
    const at = state % (index + 1);
    [result[index], result[at]] = [result[at] as T, result[index] as T];
  }
  return result;
}

describe('順番を替えて、続けてと同時に', () => {
  it.each(
    [1, 2, 3, 4, 5, 6].flatMap((seed) => [
      { seed, parallel: false },
      { seed, parallel: true },
    ]),
  )(
    '有効な復旧キーは 1 つで、控えた復旧キーか残ったパスキーで開ける (seed $seed, 同時 $parallel)',
    async ({ seed, parallel }) => {
      const { sent, server, browser, other, account, device } = await twoDevices();
      const kept = await addPasskey(browser, account);
      const dropped = await addPasskey(browser, account);
      const pending = new Browser(server);
      server.time += HOUR;
      await pending.signIn(sent);
      const { authKey, accountId } = account.request;
      const [mine, theirs] = [await replacement(account, 1), await replacement(account, 1)];
      const added = await passkeyRequest(
        account,
        await newPasskey(),
        await other.passkeyChallenge(),
      );
      const late = await newDevice();
      const operations = {
        mine: () => browser.post(RECOVERY_KEY, mine.body),
        theirs: () => other.post(RECOVERY_KEY, theirs.body),
        add: () => other.addPasskey(added),
        drop: () => browser.post(REMOVE_PASSKEY, { authKey, passkeyId: dropped.authenticator.id }),
        unlock: () => pending.post(UNLOCK_AUTH, { authKey, device: late.request }),
        removeDevice: () => browser.post(REMOVE_DEVICE, { authKey, deviceId: device.request.id }),
        endOthers: () => browser.post(END_OTHERS, { authKey }),
      };
      const order = shuffled(Object.keys(operations) as (keyof typeof operations)[], seed);
      const statuses = new Map<string, number>();
      const run = async (name: keyof typeof operations) => {
        statuses.set(name, (await operations[name]()).status);
      };
      if (parallel) await Promise.all(order.map(run));
      else for (const name of order) await run(name);

      expect([...statuses.values()].filter((status) => status >= 500)).toEqual([]);
      // いまのセッションの操作は、どの順でも通る
      expect([
        statuses.get('drop'),
        statuses.get('removeDevice'),
        statuses.get('endOthers'),
      ]).toEqual([204, 204, 204]);
      const winners = [statuses.get('mine'), statuses.get('theirs')].filter((s) => s === 204);
      expect(winners.length).toBeLessThanOrEqual(1);
      expect(statuses.get('mine') === 204 || statuses.get('theirs') === 204).toBe(true);
      expect(await count('recovery_keys', 'wrap IS NOT NULL')).toBe(1);
      const won = statuses.get('mine') === 204 ? mine : theirs;
      expect(await opens(browser, account, won.recoveryKey)).toBe(true);
      expect(await opens(browser, account, account.recoveryKey)).toBe(false);
      // ほかをすべてログアウトした後に、ほかのセッションは残らない
      // (登録の送り直しのために残る行は、アカウントに結び付いていない)
      expect(await count('sessions', 'account_id IS NOT NULL')).toBe(1);
      expect([await statusOf(browser), await statusOf(other), await statusOf(pending)]).toEqual([
        200, 401, 401,
      ]);

      const { passkeys } = passkeyKeyWrapsResponseSchema.parse(
        await (await browser.get(`${PASSKEYS}/key-wraps`)).json(),
      );
      const ids = passkeys.map((found) => found.id);
      expect(ids).toContain(kept.authenticator.id);
      expect(ids).not.toContain(dropped.authenticator.id);
      const { id } = kept.authenticator;
      const wrap = passkeys.find((found) => found.id === id)?.keyWrap ?? '';
      const context = { account: accountId, target: id, version: 1 };
      expect(
        await unwrapSecret(await wrappingKeyFromPrf(kept.prf), context, bytesOf(wrap)),
      ).toEqual(account.accountKey);
      // 1 人の 1 日の数を超えた知らせは、次の日から届く
      for (const day of [1, 2, 3]) await runDaily(server, server.time + day * 24 * HOUR);
      expect(await count('notices')).toBe(0);
    },
  );
});

describe('消すのと、ログインや「開く」が重なる', () => {
  it.each([0, 1])(
    'パスキーを消すのと、そのパスキーのログインと「開く」が重なっても、そのセッションは残らない (%i)',
    async (first) => {
      const { server, browser, account } = await setUp();
      const { authenticator } = await addPasskey(browser, account);
      const { accountId, authKey } = account.request;
      const pending = new Browser(server);
      expect((await pending.logInWithPasskey(authenticator, accountId)).status).toBe(200);
      const late = new Browser(server);
      const challenge = await late.passkeyLoginChallenge();
      const assertion = await authenticator.assert(challenge, accountId);
      const operations = [
        () => browser.post(REMOVE_PASSKEY, { authKey, passkeyId: authenticator.id }),
        () => late.post(`${PASSKEYS}/login`, { challenge, passkey: assertion }),
        () => pending.post(UNLOCK_AUTH, { authKey, device: null }),
      ];
      const order = first === 0 ? operations : operations.toReversed();
      const responses = await Promise.all(order.map((operation) => operation()));
      expect(responses.filter(({ status }) => status >= 500)).toEqual([]);
      expect(await count('passkeys')).toBe(0);
      expect(await count('sessions', 'passkey_id IS NOT NULL')).toBe(0);
      expect([await statusOf(late), await statusOf(pending)]).toEqual([401, 401]);
    },
  );

  it.each([0, 1])(
    '端末を外すのと、その端末の署名で開くのが重なっても、開いたままにならない (%i)',
    async (first) => {
      const { sent, server, browser, account } = await setUp();
      const { authKey } = account.request;
      const same = new Browser(server);
      const session = await same.signIn(sent);
      const proof = await signUnlock(session, account, await same.unlockChallenge());
      const operations = [
        () => browser.post(REMOVE_DEVICE, { authKey, deviceId: account.request.device?.id }),
        () => same.post(`${ROOT}/unlock/device`, proof),
      ];
      const order = first === 0 ? operations : operations.toReversed();
      const responses = await Promise.all(order.map((operation) => operation()));
      expect(responses.filter(({ status }) => status >= 500)).toEqual([]);
      // 開けていたら、端末と一緒に消える。開けていなければ、鍵待ちのまま中身に触れない
      expect((await same.get(`${ROOT}/security`)).status).toBeGreaterThanOrEqual(401);
      expect(await count('sessions', 'device_id IS NOT NULL')).toBe(0);
    },
  );
});
