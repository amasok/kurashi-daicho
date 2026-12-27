// 鍵の管理: パスキーの削除、復旧キーの作り直し、端末を外す、ほかのログアウト
import {
  generateRecoveryKey,
  type RecoveryKey,
  signDeviceProof,
  unwrapSecret,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
  wrapSecret,
} from '@torisetsu/crypto';
import {
  passkeyKeyWrapsResponseSchema,
  recoveryKeyWrapResponseSchema,
  securityResponseSchema,
} from '@torisetsu/contract/identity';
import { MAX_PASSKEYS } from '@torisetsu/domain/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  type Account,
  addPasskey,
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  expectError,
  newDevice,
  newPasskey,
  OTHER_ALLOWED,
  type Passkey,
  passkeyRequest,
  register,
  Server,
  sessionOf,
  signUnlock,
} from './support/client.ts';

const ROOT = '/api/identity';
const REMOVE_PASSKEY = `${ROOT}/passkeys/remove`;
const RECOVERY_KEY = `${ROOT}/recovery-key`;
const REMOVE_DEVICE = `${ROOT}/devices/remove`;
const END_OTHERS = `${ROOT}/sessions/end-others`;
const HOUR = 60 * 60_000;
const DEVICE_ADDED = 'くらし台帳に新しい端末を覚えました';

async function setUp() {
  const sent = captureMail();
  const server = new Server();
  return { sent, server, ...(await register(server, sent)) };
}

/** 復旧キーで開いた、別の端末 */
async function openElsewhere(
  server: Server,
  sent: Parameters<Browser['signIn']>[0],
  account: Account,
  { remember = true, email = ALLOWED } = {},
) {
  const browser = new Browser(server);
  await browser.signIn(sent, email);
  const device = await newDevice();
  const { authKey } = account.request;
  const body = { authKey, device: remember ? device.request : null };
  await sessionOf(await browser.post(`${ROOT}/unlock/auth-key`, body));
  return { browser, device };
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

const latestWrap = async (browser: Browser) =>
  recoveryKeyWrapResponseSchema.parse(await (await browser.get(RECOVERY_KEY)).json());

/** 復旧キーで、いまの包みを開けるか */
async function opens(browser: Browser, account: Account, recoveryKey: RecoveryKey) {
  const { version, wrap } = await latestWrap(browser);
  const { accountId } = account.request;
  const context = { account: accountId, target: accountId, version };
  const wrappingKey = await wrappingKeyFromRecoveryKey(recoveryKey);
  return unwrapSecret(wrappingKey, context, bytesOf(wrap)).then(
    (accountKey) => String(accountKey) === String(account.accountKey),
    () => false,
  );
}

const securityOf = async (browser: Browser) =>
  securityResponseSchema.parse(await (await browser.get(`${ROOT}/security`)).json());
const statusOf = async (browser: Browser) => (await browser.get(`${ROOT}/session`)).status;
const deviceIdOf = (account: Account) => account.request.device?.id ?? '';
const subjects = (sent: { body: Record<string, unknown> }[]) =>
  sent.map(({ body }) => body.subject).filter((subject) => subject !== 'くらし台帳の確認コード');

describe('パスキーを消す', () => {
  it('最後の 1 つも消せ、包みと、それで始めたセッションも消えて、知らせる', async () => {
    const { sent, server, browser, account } = await setUp();
    const { authenticator } = await addPasskey(browser, account);
    const pending = new Browser(server);
    const opened = new Browser(server);
    const { accountId, authKey } = account.request;
    for (const other of [pending, opened]) {
      expect((await other.logInWithPasskey(authenticator, accountId)).status).toBe(200);
    }
    await sessionOf(await opened.post(`${ROOT}/unlock/auth-key`, { authKey, device: null }));

    const response = await browser.post(REMOVE_PASSKEY, { authKey, passkeyId: authenticator.id });
    expect(response.status).toBe(204);
    expect(await count('passkeys')).toBe(0);
    expect([await statusOf(pending), await statusOf(opened), await statusOf(browser)]).toEqual([
      401, 401, 200,
    ]);
    expect(subjects(sent)).toEqual([
      'くらし台帳にパスキーを追加しました',
      'くらし台帳のパスキーを消しました',
    ]);
    expect(await count('notices')).toBe(0);
    const login = await new Browser(server).logInWithPasskey(authenticator, accountId);
    await expectError(login, 403, 'passkey_rejected');
    expect(await opens(browser, account, account.recoveryKey)).toBe(true);
  });

  it('いまのログインに使ったパスキーを消すと、いまのセッションも消える', async () => {
    const { server, browser, account } = await setUp();
    const { authenticator } = await addPasskey(browser, account);
    const { accountId, authKey } = account.request;
    const other = new Browser(server);
    await other.logInWithPasskey(authenticator, accountId);
    await sessionOf(await other.post(`${ROOT}/unlock/auth-key`, { authKey, device: null }));
    const response = await other.post(REMOVE_PASSKEY, { authKey, passkeyId: authenticator.id });
    expect(response.status).toBe(204);
    expect(await statusOf(other)).toBe(401);
  });

  it('数の上限まで足せ、並行して足しても超えない。1 つ消せば、また足せる', async () => {
    const { sent, server, browser, account } = await setUp();
    let first: Passkey | undefined;
    for (let index = 0; index < MAX_PASSKEYS - 1; index += 1) {
      const added = await addPasskey(browser, account);
      first ??= added;
    }
    // 足し始められる 1 日の数も、同じなので、日を変える
    server.time += 24 * HOUR;
    const bodies = [];
    for (let index = 0; index < 3; index += 1) {
      const challenge = await browser.passkeyChallenge();
      bodies.push(await passkeyRequest(account, await newPasskey(), challenge));
    }
    const statuses = (await Promise.all(bodies.map((body) => browser.addPasskey(body)))).map(
      ({ status }) => status,
    );
    expect(statuses.sort()).toEqual([204, 403, 403]);
    // 断ったものの知らせはない
    const notices = (await count('notices')) + subjects(sent).length;
    expect([await count('passkeys'), notices]).toEqual([MAX_PASSKEYS, MAX_PASSKEYS]);
    const { authKey } = account.request;
    await browser.post(REMOVE_PASSKEY, { authKey, passkeyId: first?.authenticator.id });
    await addPasskey(browser, account);
  });
});

describe('復旧キーを作り直す', () => {
  it('新しいほうだけで開け、前の版は番号だけが残る', async () => {
    const { sent, server, browser, account } = await setUp();
    server.time += HOUR;
    const next = await replacement(account, 1);
    expect((await browser.post(RECOVERY_KEY, next.body)).status).toBe(204);
    expect(await opens(browser, account, next.recoveryKey)).toBe(true);
    expect(await opens(browser, account, account.recoveryKey)).toBe(false);
    const { results } = await env.DB.prepare(
      'SELECT version, wrap FROM recovery_keys ORDER BY version',
    ).all();
    expect(results).toEqual([
      { version: 1, wrap: null },
      { version: 2, wrap: next.body.wrap },
    ]);
    expect((await securityOf(browser)).recoveryKey.createdAt).toBe(server.time);
    expect(subjects(sent)).toEqual(['くらし台帳の復旧キーを作り直しました']);
  });

  it('2 台で同時なら 1 台だけが通り、もう 1 台は何も変えない', async () => {
    const { sent, server, browser, account } = await setUp();
    const { browser: other } = await openElsewhere(server, sent, account);
    const both = [await replacement(account, 1), await replacement(account, 1)] as const;
    const responses = await Promise.all([
      browser.post(RECOVERY_KEY, both[0].body),
      other.post(RECOVERY_KEY, both[1].body),
    ]);
    const statuses = responses.map(({ status }) => status);
    expect(statuses.toSorted()).toEqual([204, 403]);
    const [won, lost] = statuses[0] === 204 ? both : [both[1], both[0]];
    expect(await opens(browser, account, won.recoveryKey)).toBe(true);
    expect(await opens(browser, account, lost.recoveryKey)).toBe(false);
    expect(await count('recovery_keys', 'wrap IS NOT NULL')).toBe(1);
    expect(subjects(sent)).toEqual([DEVICE_ADDED, 'くらし台帳の復旧キーを作り直しました']);
  });

  it.each([2, 7])('いまの版と違う版 (%i) を付けたら断る', async (version) => {
    const { browser, account } = await setUp();
    const { body } = await replacement(account, version);
    await expectError(await browser.post(RECOVERY_KEY, body), 403, 'proof_rejected');
    expect(await opens(browser, account, account.recoveryKey)).toBe(true);
  });

  it('同じ要求を送り直しても、2 度目は何も変えない', async () => {
    const { browser, account } = await setUp();
    const next = await replacement(account, 1);
    await browser.post(RECOVERY_KEY, next.body);
    await expectError(await browser.post(RECOVERY_KEY, next.body), 403, 'proof_rejected');
    expect(await opens(browser, account, next.recoveryKey)).toBe(true);
  });
});

describe('端末', () => {
  it('一覧に出し、外すとすぐに使えなくなり、聞かれたら「外された」と答える', async () => {
    const { sent, server, browser, account } = await setUp();
    server.time += HOUR;
    const { browser: other, device } = await openElsewhere(server, sent, account);
    expect((await securityOf(browser)).devices).toEqual([
      { id: device.request.id, label: 'iphone', lastUsedAt: server.time, signedIn: true },
      { id: deviceIdOf(account), label: 'iphone', lastUsedAt: server.time - HOUR, signedIn: true },
    ]);
    // 同じ端末の、鍵待ちのセッションからも開けなくなる
    const pending = new Browser(server);
    const session = await pending.signIn(sent);
    const challenge = await pending.unlockChallenge();
    const lost = {
      ...account,
      device: device.keys,
      request: { ...account.request, device: device.request },
    };
    const proof = await signUnlock(session, lost, challenge);

    const { authKey, accountId } = account.request;
    const response = await browser.post(REMOVE_DEVICE, { authKey, deviceId: device.request.id });
    expect(response.status).toBe(204);
    expect([await statusOf(other), await statusOf(browser)]).toEqual([401, 200]);
    expect((await securityOf(browser)).devices.map(({ id }) => id)).toEqual([deviceIdOf(account)]);
    await expectError(await pending.post(`${ROOT}/unlock/device`, proof), 403, 'proof_rejected');
    const again = { authKey, device: device.request };
    await expectError(await pending.post(`${ROOT}/unlock/auth-key`, again), 403, 'proof_rejected');
    const next = await replacement(account, 1);
    await expectError(await other.post(RECOVERY_KEY, next.body), 401, 'unauthenticated');

    const status = await other.statusChallenge();
    const signature = await signDeviceProof(device.keys.privateKey, {
      purpose: 'device-status',
      account: accountId,
      device: device.request.id,
      challenge: bytesOf(status),
    });
    const asked = await other.post(`${ROOT}/device-status`, {
      accountId,
      deviceId: device.request.id,
      challenge: status,
      signature: base64Url(signature),
    });
    expect(await asked.json()).toEqual({ status: 'removed' });
    expect(subjects(sent)).toEqual([DEVICE_ADDED, 'くらし台帳から端末を外しました']);
  });

  it('ログアウトした端末は、ログインしていないと分かる', async () => {
    const { sent, server, browser, account } = await setUp();
    const { browser: other, device } = await openElsewhere(server, sent, account);
    await other.post(`${ROOT}/logout`);
    const { devices } = await securityOf(browser);
    expect(Object.fromEntries(devices.map(({ id, signedIn }) => [id, signedIn]))).toEqual({
      [device.request.id]: false,
      [deviceIdOf(account)]: true,
    });
  });
});

it('ほかをすべてログアウトすると、鍵待ちと覚えない端末も消え、いまのセッションと他人のものは残る', async () => {
  const { sent, server, browser, account } = await setUp();
  const { browser: remembered } = await openElsewhere(server, sent, account);
  const { browser: shared } = await openElsewhere(server, sent, account, { remember: false });
  // 同じアドレスに 10 分で送れるのは 3 通まで
  server.time += HOUR;
  const pending = new Browser(server);
  await pending.signIn(sent);
  const stranger = await register(server, sent, OTHER_ALLOWED);
  const { authKey } = account.request;
  expect((await browser.post(END_OTHERS, { authKey })).status).toBe(204);
  const statuses = await Promise.all(
    [remembered, shared, pending, browser, stranger.browser].map(statusOf),
  );
  expect(statuses).toEqual([401, 401, 401, 200, 200]);
  expect(await count('devices', 'removed_at IS NOT NULL')).toBe(0);
  expect(subjects(sent)).toEqual([DEVICE_ADDED, 'くらし台帳のほかの端末をログアウトしました']);
});

describe('断る', () => {
  /** 4 つの操作の、正しい要求 */
  async function requests(account: Account, passkey: Passkey, deviceId: string) {
    const { authKey } = account.request;
    return [
      [REMOVE_PASSKEY, { authKey, passkeyId: passkey.authenticator.id }],
      [RECOVERY_KEY, (await replacement(account, 1)).body],
      [REMOVE_DEVICE, { authKey, deviceId }],
      [END_OTHERS, { authKey }],
    ] as const;
  }

  async function victim() {
    const base = await setUp();
    const { sent, server, browser, account } = base;
    const passkey = await addPasskey(browser, account);
    const { browser: other, device } = await openElsewhere(server, sent, account);
    const all = await requests(account, passkey, device.request.id);
    const mails = sent.length;
    const unchanged = async () => {
      expect([
        await count('passkeys'),
        await count('recovery_keys'),
        await count('devices', 'removed_at IS NOT NULL'),
        await statusOf(other),
        await count('notices'),
        sent.length,
      ]).toEqual([1, 1, 0, 200, 0, mails]);
    };
    return { ...base, other, all, unchanged };
  }

  it('セッションなし・鍵待ち・authKey なし・違う authKey', async () => {
    const { server, all, sent, browser, unchanged, account } = await victim();
    for (const [path, body] of all) {
      await expectError(await new Browser(server).post(path, body), 401, 'unauthenticated');
      const without = { ...body, authKey: undefined };
      await expectError(await browser.post(path, without), 400, 'invalid_request');
      const wrong = { ...body, authKey: base64Url(new Uint8Array(32)) };
      await expectError(await browser.post(path, wrong), 403, 'proof_rejected');
    }
    await unchanged();
    const pending = new Browser(server);
    await pending.signIn(sent);
    for (const [path, body] of all) {
      await expectError(await pending.post(path, body), 403, 'forbidden');
    }
    await expectError(await pending.get(`${ROOT}/security`), 403, 'forbidden');
    expect(await opens(browser, account, account.recoveryKey)).toBe(true);
  });

  it('別のアカウントのパスキー・端末は、その人の authKey でも自分の authKey でも変えられない', async () => {
    const { server, sent, all, account } = await victim();
    const stranger = await register(server, sent, OTHER_ALLOWED);
    const mails = sent.length;
    for (const authKey of [account.request.authKey, stranger.account.request.authKey]) {
      for (const [path, body] of [all[0], all[2]]) {
        const response = await stranger.browser.post(path, { ...body, authKey });
        await expectError(response, 403, 'proof_rejected');
      }
    }
    expect([await count('passkeys'), sent.length]).toEqual([1, mails]);
    expect(await count('devices', 'removed_at IS NOT NULL')).toBe(0);
  });

  it('要求を読んだ後に端末が外れても、書かない', async () => {
    const { all, other, browser } = await victim();
    const [, , [path, body]] = all;
    // 外すのと同時に、外される端末からほかの操作を送る
    const [removed, ...rest] = await Promise.all([
      browser.post(path, body),
      other.post(...all[0]),
      other.post(...all[1]),
    ]);
    expect(removed.status).toBe(204);
    for (const { status } of rest) expect([204, 401, 403]).toContain(status);
    expect(await statusOf(other)).toBe(401);
    expect(await count('recovery_keys', 'wrap IS NOT NULL')).toBe(1);
    expect((await browser.post(...all[3])).status).toBe(204);
    expect(await statusOf(browser)).toBe(200);
  });
});

it('同時に何を流しても、有効な復旧キーが 1 つ残り、控えた復旧キーか残ったパスキーで開ける', async () => {
  const { sent, server, browser, account } = await setUp();
  const kept = await addPasskey(browser, account);
  const dropped = await addPasskey(browser, account);
  const { browser: second, device } = await openElsewhere(server, sent, account);
  const pending = new Browser(server);
  await pending.signIn(sent);
  const { authKey, accountId } = account.request;
  const [mine, theirs] = [await replacement(account, 1), await replacement(account, 1)];
  const added = await passkeyRequest(account, await newPasskey(), await second.passkeyChallenge());
  const responses = await Promise.all([
    second.post(RECOVERY_KEY, theirs.body),
    browser.post(REMOVE_PASSKEY, { authKey, passkeyId: dropped.authenticator.id }),
    second.addPasskey(added),
    pending.post(`${ROOT}/unlock/auth-key`, { authKey, device: (await newDevice()).request }),
    browser.post(REMOVE_DEVICE, { authKey, deviceId: device.request.id }),
    browser.post(RECOVERY_KEY, mine.body),
  ]);
  expect(responses.map(({ status }) => status).filter((status) => status >= 500)).toEqual([]);
  const winners = [responses[0], responses[5]].filter(({ status }) => status === 204);
  expect(winners).toHaveLength(1);
  const [won] = responses[5].status === 204 ? [mine] : [theirs];
  expect(await count('recovery_keys', 'wrap IS NOT NULL')).toBe(1);
  expect(await opens(browser, account, won.recoveryKey)).toBe(true);

  const { passkeys } = passkeyKeyWrapsResponseSchema.parse(
    await (await browser.get(`${ROOT}/passkeys/key-wraps`)).json(),
  );
  const { id } = kept.authenticator;
  const wrap = passkeys.find((passkey) => passkey.id === id)?.keyWrap ?? '';
  const context = { account: accountId, target: id, version: 1 };
  const opened = await unwrapSecret(await wrappingKeyFromPrf(kept.prf), context, bytesOf(wrap));
  expect(opened).toEqual(account.accountKey);
  expect(passkeys.map((passkey) => passkey.id)).not.toContain(dropped.authenticator.id);
});
