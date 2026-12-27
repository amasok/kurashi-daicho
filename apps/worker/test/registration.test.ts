// 登録から、覚えた端末と復旧キーでの再ログインまで
import {
  deriveAuthKey,
  unwrapSecret,
  wrappingKeyFromAccountKey,
  wrappingKeyFromRecoveryKey,
} from '@torisetsu/crypto';
import { recoveryKeyWrapResponseSchema } from '@torisetsu/contract/identity';
import { vaultKeyWrapsResponseSchema } from '@torisetsu/contract/vault';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  expectError,
  newAccount,
  newDevice,
  openHousehold,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
  sessionOf,
  signUnlock,
} from './support/client.ts';

const TABLES = ['accounts', 'recovery_keys', 'devices', 'vaults', 'vault_key_wraps'];
const HOUR = 3_600_000;

describe('登録', () => {
  it('アカウント・復旧キーの包み・保管庫・端末を書き、開いたセッションになる', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    expect(await browser.signIn(sent)).toEqual({
      state: 'registration',
      expiresAt: server.time + 15 * 60_000,
    });
    expect(await count('accounts')).toBe(0);
    const before = browser.cookies.get(SESSION_COOKIE);
    const { request } = await newAccount();

    const session = await sessionOf(await browser.post('/api/registration', request));

    expect(session).toMatchObject({
      state: 'open',
      accountId: request.accountId,
      deviceId: request.device?.id,
      expiresAt: server.time + 30 * 24 * HOUR,
    });
    expect(browser.cookies.get(SESSION_COOKIE)).not.toBe(before);
    for (const table of TABLES) expect([table, await count(table)]).toEqual([table, 1]);
    expect(await sessionOf(await browser.get('/api/identity/session'))).toEqual(session);
  });

  it('覚えない端末は登録せず、12 時間で切れ、ブラウザを閉じると消える Cookie にする', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    await browser.signIn(sent);
    const { request } = await newAccount();

    const response = await browser.post('/api/registration', { ...request, device: null });

    const cookie = response.headers.getSetCookie().join();
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).not.toMatch(/max-age|expires/i);
    expect(await sessionOf(response)).toMatchObject({
      deviceId: null,
      expiresAt: server.time + 12 * HOUR,
    });
    expect(await count('devices')).toBe(0);
    server.time += 12 * HOUR;
    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
  });

  it('応答を捨てて何度送り直しても、アカウントは 1 つだけできる', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    await browser.signIn(sent);
    const { request } = await newAccount();
    const lost = [browser.copy(), browser.copy(), browser.copy()];

    const parallel = await Promise.all(lost.map((b) => b.post('/api/registration', request)));
    for (const response of parallel) await sessionOf(response);
    const session = await sessionOf(await browser.post('/api/registration', request));

    expect(session).toMatchObject({ state: 'open', accountId: request.accountId });
    for (const table of TABLES) expect([table, await count(table)]).toEqual([table, 1]);
    // ログアウトすると、届かなかったセッションも残らない
    expect((await browser.post('/api/identity/logout')).status).toBe(204);
    expect(await count('sessions', "state = 'open'")).toBe(0);
  });

  it('同じアドレスで、別の内容の登録は断る', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    await browser.signIn(sent);
    const { request } = await newAccount();
    const retry = browser.copy();
    await sessionOf(await browser.post('/api/registration', request));
    const other = (await newAccount()).request;

    for (const changed of [
      other,
      { ...request, registrationId: other.registrationId },
      { ...request, authKey: other.authKey },
      { ...request, accountId: other.accountId },
      { ...request, device: other.device },
      { ...request, device: null },
    ]) {
      await expectError(
        await retry.copy().post('/api/registration', changed),
        409,
        'already_registered',
      );
    }
    for (const table of TABLES) expect([table, await count(table)]).toEqual([table, 1]);
  });

  it('書けた後に D1 の応答だけが失われても、成功を返す', async () => {
    const sent = captureMail();
    let lost = false;
    const flaky = new Proxy(env.DB, {
      get(target, name) {
        if (name !== 'batch') return (Reflect.get(target, name) as () => unknown).bind(target);
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          lost ||= statements.length > 4;
          if (lost) throw new Error('connection lost');
          return results;
        };
      },
    });
    const browser = new Browser(new Server({ DB: flaky }));
    await browser.signIn(sent);
    const { request } = await newAccount();

    await sessionOf(await browser.post('/api/registration', request));

    expect(lost).toBe(true);
    await sessionOf(await browser.get('/api/identity/session'));
    expect(await count('accounts')).toBe(1);
  });

  it('登録用のセッションが切れたら、送り直しも受け付けない', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    await browser.signIn(sent);
    const { request } = await newAccount();
    await browser.copy().post('/api/registration', request);
    server.time += 15 * 60_000;

    await expectError(await browser.post('/api/registration', request), 401, 'unauthenticated');
  });

  it('batch の途中で失敗したら、何も残らない', async () => {
    const sent = captureMail();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { account } = await register(new Server(), sent);
    const browser = new Browser(new Server());
    await browser.signIn(sent, OTHER_ALLOWED);
    const { request } = await newAccount(OTHER_ALLOWED);

    // 最後の文 (保管庫) が、ほかの人の保管庫の ID とぶつかる
    const vault = { ...request.vault, id: account.request.vault.id };
    const response = await browser.post('/api/registration', { ...request, vault });

    expect(response.status).toBe(500);
    for (const table of TABLES) expect([table, await count(table)]).toEqual([table, 1]);
    // 同じセッションで、やり直せる
    await sessionOf(await browser.post('/api/registration', request));
  });

  it('確かめていないアドレスと、許可リストから外れたアドレスを断る', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    await browser.signIn(sent);
    const { request } = await newAccount();

    for (const email of [OTHER_ALLOWED, 'stranger@example.com', 'broken']) {
      const response = await browser.post('/api/registration', { ...request, email });
      await expectError(response, 403, 'forbidden');
    }
    Object.assign(server.env, { EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED });
    await expectError(await browser.post('/api/registration', request), 403, 'forbidden');
    expect(await count('accounts')).toBe(0);
  });
});

describe('自分のアカウント', () => {
  it('メールアドレスは、鍵を開いた本人にだけ返す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser } = await register(server, sent);

    const response = await browser.get('/api/identity/account');
    expect([response.status, await response.json()]).toEqual([200, { email: ALLOWED }]);

    await expectError(
      await new Browser(server).get('/api/identity/account'),
      401,
      'unauthenticated',
    );
    const pending = new Browser(server);
    await pending.signIn(sent);
    await expectError(await pending.get('/api/identity/account'), 403, 'forbidden');
    const other = await register(server, sent, OTHER_ALLOWED);
    expect(await (await other.browser.get('/api/identity/account')).json()).toEqual({
      email: OTHER_ALLOWED,
    });
  });
});

describe('ログイン', () => {
  it('覚えた端末は、メールのコードと端末の署名だけで開く', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, sent);
    server.time += 31 * 24 * HOUR;
    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');

    const pending = await browser.signIn(sent);
    expect(pending).toMatchObject({ state: 'key-pending', accountId: account.request.accountId });
    const proof = await signUnlock(pending, account, await browser.unlockChallenge());
    const old = browser.copy();
    const opened = await sessionOf(await browser.post('/api/identity/unlock/device', proof));

    expect(opened).toMatchObject({ state: 'open', deviceId: account.request.device?.id });
    // 前のセッションは使えない
    await expectError(await old.get('/api/identity/session'), 401, 'unauthenticated');
    expect(await count('devices', `last_used_at = ${String(server.time)}`)).toBe(1);
  });

  it('家族の保管庫の包みがあっても、自分だけの保管庫の包みだけを返す', async () => {
    const sent = captureMail();
    const { browser, account } = await register(new Server(), sent);
    await openHousehold(account.request.accountId);
    const { vaults } = vaultKeyWrapsResponseSchema.parse(
      await (await browser.get('/api/vault/key-wraps')).json(),
    );
    expect(vaults.map(({ id }) => id)).toEqual([account.request.vault.id]);
  });

  it('新しい端末は、復旧キーで AK と VK を開き、authKey を送って端末を登録する', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const { accountId } = account.request;
    const browser = new Browser(server);
    await browser.signIn(sent);

    const recovery = recoveryKeyWrapResponseSchema.parse(
      await (await browser.get('/api/identity/recovery-key')).json(),
    );
    const accountKey = await unwrapSecret(
      await wrappingKeyFromRecoveryKey(account.recoveryKey),
      { account: accountId, target: accountId, version: recovery.version },
      bytesOf(recovery.wrap),
    );
    const { vaults } = vaultKeyWrapsResponseSchema.parse(
      await (await browser.get('/api/vault/key-wraps')).json(),
    );
    const vault = vaults[0] ?? expect.fail('保管庫がない');
    const vaultKey = await unwrapSecret(
      await wrappingKeyFromAccountKey(accountKey),
      { account: accountId, target: vault.id, version: vault.keyVersion },
      bytesOf(vault.keyWrap),
    );
    expect(base64Url(vaultKey)).toBe(base64Url(account.vaultKey));

    const device = await newDevice();
    const authKey = base64Url(await deriveAuthKey(accountKey));
    const opened = await sessionOf(
      await browser.post('/api/identity/unlock/auth-key', { authKey, device: device.request }),
    );
    expect(opened).toMatchObject({ state: 'open', deviceId: device.request.id });

    // 登録した端末で、次からは署名だけで開く
    const pending = await browser.signIn(sent);
    const proof = await signUnlock(
      pending,
      { ...account, device: device.keys, request: { ...account.request, device: device.request } },
      await browser.unlockChallenge(),
    );
    await sessionOf(await browser.post('/api/identity/unlock/device', proof));
  });

  it('覚えない端末は、authKey だけで開き、12 時間で切れる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { account } = await register(server, sent);
    const browser = new Browser(server);
    await browser.signIn(sent);
    const { authKey } = account.request;

    const opened = await sessionOf(
      await browser.post('/api/identity/unlock/auth-key', { authKey, device: null }),
    );

    expect(opened).toMatchObject({ deviceId: null, expiresAt: server.time + 12 * HOUR });
    expect(await count('devices')).toBe(1);
  });

  it('違う authKey では開かず、端末も登録しない', async () => {
    const sent = captureMail();
    const server = new Server();
    await register(server, sent);
    const { account: other } = await register(server, sent, OTHER_ALLOWED);
    const browser = new Browser(server);
    await browser.signIn(sent);

    const response = await browser.post('/api/identity/unlock/auth-key', {
      authKey: other.request.authKey,
      device: (await newDevice()).request,
    });

    await expectError(response, 403, 'proof_rejected');
    expect(await count('devices')).toBe(2);
    expect(await sessionOf(await browser.get('/api/identity/session'))).toMatchObject({
      state: 'key-pending',
    });
  });

  it('無効にしたアカウントは入れず、続いているセッションも止まる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser } = await register(server, sent);
    const second = new Browser(server);
    await second.signIn(sent);
    await env.DB.exec('UPDATE accounts SET disabled_at = 1');

    await expectError(await browser.get('/api/identity/session'), 401, 'unauthenticated');
    await expectError(await second.get('/api/vault/key-wraps'), 401, 'unauthenticated');
    const requestId = await second.requestCode(ALLOWED);
    await expectError(
      await second.verify(requestId, sent.at(-1)?.code ?? ''),
      400,
      'code_rejected',
    );
  });
});
