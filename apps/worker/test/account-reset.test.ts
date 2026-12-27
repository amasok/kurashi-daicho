// 鍵をすべてなくしたときの作り直しと、切り離したアカウントの付け戻し
import { applyD1Migrations, reset as resetStorage } from 'cloudflare:test';
import { signDeviceProof } from '@torisetsu/crypto';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  addPasskey,
  ALLOWED,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  count,
  expectError,
  newDevice,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
  signUnlock,
} from './support/client.ts';
import {
  ACCOUNTS,
  accountsOf,
  AUTH_KEY,
  CONFIRM,
  comeBack,
  confirmReset,
  DAY,
  enter,
  openAccount,
  remake,
  requestReset,
  RESET,
  resetBody,
  resetOf,
  RESTORE,
  rowsOf,
  runDaily,
  SELECT,
  STANDING,
  standingOf,
  statusOf,
  subjects,
  unlock,
} from './support/reset.ts';

const REQUESTED = 'くらし台帳の作り直しの申し込みがありました';
const CANCELLED = 'くらし台帳の作り直しの申し込みを取り消しました';
const REMADE = 'くらし台帳のアカウントを作り直しました';
const RESTORED = 'くらし台帳のアカウントを元に戻しました';
const DEVICE_ADDED = 'くらし台帳に新しい端末を覚えました';

const setUp = (overrides?: ConstructorParameters<typeof Server>[0]) => ({
  sent: captureMail(),
  server: new Server(overrides),
});

describe('申し込む', () => {
  it('知らせを送り、送れた時刻から 7 日後〜14 日後にだけ確定できる', async () => {
    const { sent, server } = setUp();
    await register(server, sent);
    const start = server.time;
    await requestReset(server, sent);
    expect(subjects(sent)).toEqual([REQUESTED]);
    const [confirmableAt, expiresAt] = [start + 7 * DAY, start + 14 * DAY];

    server.time = confirmableAt - 1;
    const early = await enter(server, sent);
    expect(await resetOf(early)).toEqual({ phase: 'waiting', confirmableAt, expiresAt });
    await expectError(await early.post(CONFIRM, (await resetBody()).body), 403, 'reset_refused');

    server.time = expiresAt;
    const late = await enter(server, sent);
    expect(await resetOf(late)).toEqual({ phase: 'available' });
    await expectError(await late.post(CONFIRM, (await resetBody()).body), 403, 'reset_refused');
    expect([await count('accounts'), await count('vaults')]).toEqual([1, 1]);

    for (const at of [confirmableAt, expiresAt - 1]) {
      server.time = at;
      expect(await resetOf(await enter(server, sent))).toEqual({ phase: 'confirmable', expiresAt });
    }
    await confirmReset(server, sent);
    expect(subjects(sent)).toEqual([REQUESTED, REMADE]);
  });

  it('知らせを送れるまで日数を数えず、7 日送れなければ無効にして、申し込み直せる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let down = false;
    const sent = captureMail(() => new Response('{}', { status: down ? 500 : 200 }));
    const server = new Server();
    await register(server, sent);
    const browser = await enter(server, sent);
    down = true;
    expect((await browser.post(RESET)).status).toBe(204);
    expect(await resetOf(browser)).toEqual({ phase: 'requested' });
    await expectError(await browser.post(RESET), 403, 'reset_refused');

    down = false;
    const start = server.time;
    server.time = start + 7 * DAY - 1;
    const waiting = await enter(server, sent);
    expect(await resetOf(waiting)).toEqual({ phase: 'requested' });
    await expectError(await waiting.post(CONFIRM, (await resetBody()).body), 403, 'reset_refused');
    server.time = start + 7 * DAY;
    await runDaily(server);
    const later = await enter(server, sent);
    expect(await resetOf(later)).toEqual({ phase: 'available' });
    expect((await later.post(RESET)).status).toBe(204);
    expect(await resetOf(later)).toMatchObject({
      phase: 'waiting',
      confirmableAt: server.time + 7 * DAY,
    });
  });

  it('1 日 1 回の送り直しで送れたら、そこから数える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let down = false;
    const sent = captureMail(() => new Response('{}', { status: down ? 500 : 200 }));
    const server = new Server();
    await register(server, sent);
    const browser = await enter(server, sent);
    down = true;
    await browser.post(RESET);
    down = false;
    server.time += 2 * DAY;
    await runDaily(server);
    expect(await resetOf(await enter(server, sent))).toMatchObject({
      phase: 'waiting',
      confirmableAt: server.time + 7 * DAY,
    });
  });

  it('並行して申し込んでも、知らせは 1 通だけ', async () => {
    const { sent, server } = setUp();
    await register(server, sent);
    const browsers = [await enter(server, sent), await enter(server, sent)];
    const responses = await Promise.all(browsers.map((browser) => browser.post(RESET)));
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 403]);
    expect(subjects(sent)).toEqual([REQUESTED]);
    expect(await count('resets')).toBe(1);
  });

  it('メールのコードで入った、鍵待ちの人だけができる', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    const { authenticator } = await addPasskey(browser, account);
    const passkey = new Browser(server);
    await passkey.logInWithPasskey(authenticator, account.request.accountId);
    expect(await resetOf(passkey)).toEqual({ phase: 'email-code-required' });
    await expectError(await passkey.post(RESET), 403, 'reset_refused');

    const registering = await enter(server, sent, OTHER_ALLOWED);
    for (const [other, status, error] of [
      [new Browser(server), 401, 'unauthenticated'],
      [registering, 403, 'forbidden'],
      [browser, 403, 'forbidden'],
    ] as const) {
      await expectError(await other.get(RESET), status, error);
      await expectError(await other.post(RESET), status, error);
      await expectError(await other.get(ACCOUNTS), status, error);
      await expectError(
        await other.post(SELECT, { accountId: account.request.accountId }),
        status,
        error,
      );
      await expectError(await other.post(CONFIRM, (await resetBody()).body), status, error);
    }
    expect(await count('resets')).toBe(0);
  });

  it('申し込みがあっても、コードの申し込みと確かめの応答は変わらない', async () => {
    const { sent, server } = setUp();
    const { account } = await register(server, sent);
    await requestReset(server, sent);
    const session = await new Browser(server).signIn(sent);
    expect(Object.keys(session).sort()).toEqual(['accountId', 'expiresAt', 'sessionId', 'state']);
    expect(session).toMatchObject({ accountId: account.request.accountId });
  });
});

describe('取り消す', () => {
  it.each(['/api/identity/session', '/api/identity/security', '/api/vault/key-wraps', '/api/none'])(
    '前から続く「開いた」セッションが %s を 1 度でも呼べば取り消し、30 日は受け付けない',
    async (path) => {
      const { sent, server } = setUp();
      const { browser } = await register(server, sent);
      await requestReset(server, sent);
      server.time += 7 * DAY;
      const attacker = await enter(server, sent);
      expect(await resetOf(attacker)).toMatchObject({ phase: 'confirmable' });
      const cancelledAt = server.time;
      await browser.get(path === '/api/none' ? '/api/identity/none' : path);

      const blockedUntil = cancelledAt + 30 * DAY;
      expect(await resetOf(attacker)).toEqual({ phase: 'cancelled', cancelledAt, blockedUntil });
      await expectError(
        await attacker.post(CONFIRM, (await resetBody()).body),
        403,
        'reset_refused',
      );
      expect(subjects(sent)).toEqual([REQUESTED, CANCELLED]);
      expect((await standingOf(browser)).reset).toEqual({ state: 'cancelled', cancelledAt });

      server.time = blockedUntil - 1;
      const blocked = await enter(server, sent);
      await expectError(await blocked.post(RESET), 403, 'reset_refused');
      server.time = blockedUntil;
      expect((await (await enter(server, sent)).post(RESET)).status).toBe(204);
    },
  );

  it('鍵を開いた時点で取り消す', async () => {
    const { sent, server } = setUp();
    const { account } = await register(server, sent);
    await requestReset(server, sent);
    const owner = await enter(server, sent);
    const device = await newDevice();
    await sessionOf(
      await owner.post(AUTH_KEY, { authKey: account.request.authKey, device: device.request }),
    );
    expect(await count('resets', 'cancelled_at IS NOT NULL')).toBe(1);
    expect(subjects(sent).sort()).toEqual([REQUESTED, DEVICE_ADDED, CANCELLED].sort());
  });

  it('まだ送れていない申し込みも取り消し、その知らせは送らない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let down = false;
    const sent = captureMail(() => new Response('{}', { status: down ? 500 : 200 }));
    const server = new Server();
    const { browser } = await register(server, sent);
    const attacker = await enter(server, sent);
    down = true;
    await attacker.post(RESET);
    down = false;
    const before = sent.length;
    await browser.get('/api/identity/session');
    server.time += DAY;
    await runDaily(server);
    expect(subjects(sent.slice(before))).toEqual([CANCELLED]);
    expect(await resetOf(await enter(server, sent))).toMatchObject({ phase: 'cancelled' });
  });

  it('取り消すものがなければ、何も書かない', async () => {
    const { sent, server } = setUp();
    const { browser } = await register(server, sent);
    const batch = vi.spyOn(env.DB, 'batch');
    await browser.get('/api/identity/session');
    expect(batch).not.toHaveBeenCalled();
  });

  it('並行した要求でも、知らせは 1 通だけ', async () => {
    const { sent, server } = setUp();
    const { browser } = await register(server, sent);
    await requestReset(server, sent);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => browser.copy().get('/api/identity/session')),
    );
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(subjects(sent)).toEqual([REQUESTED, CANCELLED]);
  });

  it('ほかの人の要求では取り消さない', async () => {
    const { sent, server } = setUp();
    await register(server, sent);
    const { browser: other } = await register(server, sent, OTHER_ALLOWED);
    await requestReset(server, sent);
    await other.get('/api/identity/session');
    expect(await resetOf(await enter(server, sent))).toMatchObject({ phase: 'waiting' });
  });
});

describe('確定する', () => {
  it('前のアカウントを切り離し、続いているセッションと中身はそのまま使える', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    const deletedAt = server.time + 30 * DAY;
    expect(await standingOf(after.browser)).toEqual({
      detached: null,
      previousDeletedAt: deletedAt,
      reset: null,
    });
    expect(await standingOf(before.browser)).toEqual({
      detached: { reason: 'reset', deletedAt },
      previousDeletedAt: null,
      reset: null,
    });
    expect((await before.browser.get('/api/vault/key-wraps')).status).toBe(200);
    await addPasskey(before.browser, before.account);
    const email = await before.browser.get('/api/identity/account');
    expect(await email.json()).toEqual({ email: ALLOWED });
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
    // 次にコードで入ると、新しいほうになる
    expect(await new Browser(server).signIn(sent)).toMatchObject({
      accountId: after.account.request.accountId,
    });
  });

  it('応答を捨てて送り直しても、アカウントは 1 つだけできる', async () => {
    const { sent, server } = setUp();
    await register(server, sent);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const browser = await enter(server, sent);
    const { body } = await resetBody();
    await sessionOf(await browser.copy().post(CONFIRM, body));
    server.time += 60_000;
    await sessionOf(await browser.copy().post(CONFIRM, body));
    // 鍵待ちが切れて、コードからやり直しても同じ
    const again = await enter(server, sent);
    expect(await sessionOf(await again.post(CONFIRM, body))).toMatchObject({
      state: 'open',
      accountId: body.accountId,
    });
    expect([await count('accounts'), await count('vaults'), await count('devices')]).toEqual([
      2, 2, 2,
    ]);
    expect(subjects(sent)).toEqual([REQUESTED, REMADE]);
  });

  it('2 台で同時に確定しても、1 台だけが通る', async () => {
    const { sent, server } = setUp();
    await register(server, sent);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const responses = await Promise.all(
      [await enter(server, sent), await enter(server, sent)].map(async (browser) =>
        browser.post(CONFIRM, (await resetBody()).body),
      ),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect([await count('accounts'), await count('vaults')]).toEqual([2, 2]);
  });

  it('自動の取り消しと並行しても、どちらか片方だけが通る', async () => {
    const outcomes = new Set<string>();
    for (const order of ['confirm', 'cancel']) {
      const { sent, server } = setUp();
      await resetStorage();
      await applyD1Migrations(env.DB, env.MIGRATIONS);
      const { browser: owner } = await register(server, sent);
      await requestReset(server, sent);
      server.time += 7 * DAY;
      const attacker = await enter(server, sent);
      const { body } = await resetBody();
      const work = [
        () => attacker.post(CONFIRM, body),
        () => owner.get('/api/identity/session'),
      ] as const;
      const [confirmed, used] =
        order === 'confirm'
          ? await Promise.all([work[0](), work[1]()])
          : await Promise.all([work[1](), work[0]()]).then(([a, b]) => [b, a] as const);
      expect(used.status).toBe(200);
      const cancelled = await count('resets', 'cancelled_at IS NOT NULL');
      const detached = await count('accounts', 'detached_at IS NOT NULL');
      expect([confirmed.status, detached, cancelled]).toEqual(
        confirmed.status === 200 ? [200, 1, 0] : [403, 0, 1],
      );
      outcomes.add(order);
    }
    expect(outcomes.size).toBe(2);
  });

  it('許可リストから外れた人と、無効にしたアカウントは、申し込みも確定もできない', async () => {
    const { sent, server } = setUp();
    const { account } = await register(server, sent);
    const early = await enter(server, sent);
    const removed = new Server({ EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED });
    const outsider = new Browser(removed);
    for (const [name, value] of early.cookies) outsider.cookies.set(name, value);
    await expectError(await outsider.post(RESET), 403, 'reset_refused');

    await requestReset(server, sent);
    server.time += 7 * DAY;
    removed.time = server.time;
    const ready = await enter(server, sent);
    for (const [name, value] of ready.cookies) outsider.cookies.set(name, value);
    const { body } = await resetBody();
    await expectError(await outsider.post(CONFIRM, body), 403, 'reset_refused');
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id = ?')
      .bind(account.request.accountId)
      .run();
    await expectError(await ready.post(CONFIRM, body), 401, 'unauthenticated');
    expect(await count('accounts')).toBe(1);
  });

  it('パスキーで入った鍵待ちのセッションからは確定できない', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    const { authenticator } = await addPasskey(browser, account);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const passkey = new Browser(server);
    await passkey.logInWithPasskey(authenticator, account.request.accountId);
    await expectError(await passkey.post(CONFIRM, (await resetBody()).body), 403, 'reset_refused');
  });
});

describe('切り離したアカウント', () => {
  it('コードで入った人は選べる。ほかの人のものと、残す日数を過ぎたものは選べない', async () => {
    const { sent, server } = setUp();
    const { account: stranger } = await register(server, sent, OTHER_ALLOWED);
    const { before, after } = await remake(server, sent);
    const deletedAt = server.time + 30 * DAY;
    const [oldId, newId] = [before.account.request.accountId, after.account.request.accountId];
    const browser = await enter(server, sent);
    expect(await accountsOf(browser)).toEqual([
      { accountId: newId, detached: null },
      { accountId: oldId, detached: { reason: 'reset', deletedAt } },
    ]);
    await expectError(
      await browser.post(SELECT, { accountId: stranger.request.accountId }),
      403,
      'forbidden',
    );
    expect(await sessionOf(await browser.post(SELECT, { accountId: oldId }))).toMatchObject({
      state: 'key-pending',
      accountId: oldId,
    });
    // 選んだだけでは、中身に触れない
    expect((await browser.get('/api/identity/security')).status).toBe(403);
    expect((await browser.get(STANDING)).status).toBe(403);
    expect(await resetOf(browser)).toEqual({ phase: 'not-applicable' });
    await expectError(await browser.post(RESET), 403, 'reset_refused');
    await expectError(await unlock(browser, after.account), 403, 'proof_rejected');
    await sessionOf(await browser.post(SELECT, { accountId: newId }));

    server.time = deletedAt - 1;
    await sessionOf(await (await enter(server, sent)).post(SELECT, { accountId: oldId }));
    server.time = deletedAt;
    const late = await enter(server, sent);
    expect(await accountsOf(late)).toEqual([{ accountId: newId, detached: null }]);
    await expectError(await late.post(SELECT, { accountId: oldId }), 403, 'forbidden');
  });

  it('メールのコードで入れば、覚えた端末からも復旧キーからも開いて、authKey を示せば付け戻せる', async () => {
    for (const method of ['device', 'recovery-key'] as const) {
      await resetStorage();
      await applyD1Migrations(env.DB, env.MIGRATIONS);
      const { sent, server } = setUp();
      const { browser: old, account } = await register(server, sent);
      await addPasskey(old, account);
      await requestReset(server, sent);
      server.time += 7 * DAY;
      const { browser: remade } = await confirmReset(server, sent);
      // セッションは切れている
      await env.DB.prepare("DELETE FROM sessions WHERE account_id = ? AND state = 'open'")
        .bind(account.request.accountId)
        .run();
      server.time += 30 * DAY - 1;

      const { accountId, authKey } = account.request;
      let browser = new Browser(server);
      if (method === 'recovery-key') {
        browser = await openAccount(server, sent, account);
      } else {
        await browser.signIn(sent);
        const session = await sessionOf(await browser.post(SELECT, { accountId }));
        const proof = await signUnlock(session, account, await browser.unlockChallenge());
        await sessionOf(await browser.post('/api/identity/unlock/device', proof));
      }
      expect((await browser.post(RESTORE, { authKey })).status).toBe(204);
      expect(await standingOf(browser)).toEqual({
        detached: null,
        previousDeletedAt: null,
        reset: null,
      });
      expect(subjects(sent).at(-1)).toBe(RESTORED);
      expect(await new Browser(server).signIn(sent)).toMatchObject({ accountId });
      expect((await standingOf(remade)).detached?.reason).toBe('restore');
    }
  });

  it('なくした端末のパスキーだけでは付け戻せず、本人がメールのコードで入れば戻せる', async () => {
    const { sent, server } = setUp();
    const { browser: old, account } = await register(server, sent);
    const { authenticator } = await addPasskey(old, account);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const { browser: remade, account: current } = await confirmReset(server, sent);
    const { accountId, authKey } = account.request;
    const mails = subjects(sent).length;

    // パスキーでログインし、authKey で開く。端末を覚えさせても、入り直しても同じ
    const thief = new Browser(server);
    await sessionOf(await thief.logInWithPasskey(authenticator, accountId));
    expect(await accountsOf(thief)).toHaveLength(1);
    const device = await newDevice();
    await sessionOf(await thief.post(AUTH_KEY, { authKey, device: device.request }));
    expect(await (await thief.get(RESTORE)).json()).toEqual({ emailCodeRequired: true });
    await expectError(await thief.post(RESTORE, { authKey }), 403, 'proof_rejected');
    const again = new Browser(server);
    const session = await sessionOf(await again.logInWithPasskey(authenticator, accountId));
    const proof = await signUnlock(
      session,
      { ...account, device: device.keys, request: { ...account.request, device: device.request } },
      await again.unlockChallenge(),
    );
    await sessionOf(await again.post('/api/identity/unlock/device', proof));
    await expectError(await again.post(RESTORE, { authKey }), 403, 'proof_rejected');

    expect((await standingOf(remade)).detached).toBeNull();
    // 1 つのアドレスに送れるのは 10 分に 3 通まで
    server.time += 10 * 60_000;
    expect(await new Browser(server).signIn(sent)).toMatchObject({
      accountId: current.request.accountId,
    });
    expect(subjects(sent).slice(mails)).not.toContain(RESTORED);

    const owner = await openAccount(server, sent, account);
    expect(await (await owner.get(RESTORE)).json()).toEqual({ emailCodeRequired: false });
    expect((await owner.post(RESTORE, { authKey })).status).toBe(204);
    expect(await new Browser(server).signIn(sent)).toMatchObject({ accountId });
    await expectError(
      await remade.post(RESTORE, { authKey: current.request.authKey }),
      403,
      'proof_rejected',
    );
  });

  /** 申し込みから 7 日たち、確定を待っている。`old` は、登録から続いているセッション */
  async function waiting() {
    const { sent, server } = setUp();
    const { browser: old, account } = await register(server, sent);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const confirmer = await enter(server, sent);
    const { body } = await resetBody();
    const confirm = async () => sessionOf(await confirmer.post(CONFIRM, body));
    const { accountId, authKey } = account.request;
    const attached = () => count('accounts', `id = '${accountId}' AND detached_at IS NULL`);
    const expectRefused = async (browser: Browser) => {
      expect(await (await browser.get(RESTORE)).json()).toEqual({ emailCodeRequired: true });
      await expectError(await browser.post(RESTORE, { authKey }), 403, 'proof_rejected');
      expect(await attached()).toBe(0);
    };
    const expectRestored = async (browser: Browser) => {
      expect(await (await browser.get(RESTORE)).json()).toEqual({ emailCodeRequired: false });
      expect((await browser.post(RESTORE, { authKey })).status).toBe(204);
      expect(await attached()).toBe(1);
    };
    /** 切り離された後に、覚えた端末で入り直す。次の作り直しまでセッションが続く */
    const comeBackOnDevice = async () => {
      server.time += 10 * 60_000;
      const browser = await enter(server, sent);
      const session = await sessionOf(await browser.post(SELECT, { accountId }));
      const proof = await signUnlock(session, account, await browser.unlockChallenge());
      await sessionOf(await browser.post('/api/identity/unlock/device', proof));
      return browser;
    };
    return {
      sent,
      server,
      old,
      account,
      confirm,
      comeBackOnDevice,
      expectRefused,
      expectRestored,
    };
  }

  it('切り離しより前から開いているセッションからは付け戻せない', async () => {
    const { old, confirm, expectRefused } = await waiting();
    await confirm();
    await expectRefused(old);
  });

  it.each([
    ['1 ミリ秒前', 1, 'refused'],
    ['ちょうど', 0, 'refused'],
    ['1 ミリ秒後', -1, 'restored'],
  ] as const)('コードで入ったのが切り離しの%sのとき', async (_name, gap, expected) => {
    const context = await waiting();
    const { sent, server, account, confirm } = context;
    let browser: Browser;
    if (gap < 0) {
      await confirm();
      server.time -= gap;
      browser = await openAccount(server, sent, account);
    } else {
      browser = await enter(server, sent);
      server.time += gap;
      await confirm();
      // 鍵を開くのが後でも、数えるのはコードで入った日時
      server.time += 60_000;
      await sessionOf(await unlock(browser, account));
    }
    await context[expected === 'refused' ? 'expectRefused' : 'expectRestored'](browser);
  });

  it('切り離しの前に鍵待ちになり、後から端末の署名で開いても付け戻せない', async () => {
    const { sent, server, account, confirm, expectRefused } = await waiting();
    const browser = await enter(server, sent);
    server.time += 1;
    await confirm();
    server.time += 1;
    const { accountId } = account.request;
    // 相手を選び直しても、コードで入った日時は変わらない
    const session = await sessionOf(await browser.post(SELECT, { accountId }));
    const proof = await signUnlock(session, account, await browser.unlockChallenge());
    await sessionOf(await browser.post('/api/identity/unlock/device', proof));
    await expectRefused(browser);
  });

  it('前のコードが作った、入った日時のないセッションからは付け戻せない', async () => {
    const { sent, server, account, confirm, expectRefused } = await waiting();
    await confirm();
    const browser = await comeBack(server, sent, account);
    await env.DB.prepare('UPDATE sessions SET email_verified_at = NULL').run();
    await expectRefused(browser);
  });

  it('付け戻した後にもう一度作り直されたら、前に付け戻したセッションからは戻せない', async () => {
    const context = await waiting();
    const { sent, server, account, confirm, comeBackOnDevice } = context;
    const { expectRefused, expectRestored } = context;
    await confirm();
    const browser = await comeBackOnDevice();
    await expectRestored(browser);
    server.time += 10 * 60_000;
    await requestReset(server, sent);
    server.time += 7 * DAY;
    await confirmReset(server, sent);
    await expectRefused(browser);
    await expectRestored(await comeBack(server, sent, account));
  });

  it('作り直しを重ねたら、最後の切り離しより前から続くセッションからは戻せない', async () => {
    const context = await waiting();
    const { sent, server, account, confirm, comeBackOnDevice } = context;
    await confirm();
    // 元のアカウントの切り離しより後だが、次の切り離しより前
    const browser = await comeBackOnDevice();
    server.time += 10 * 60_000;
    await requestReset(server, sent);
    server.time += 7 * DAY;
    await confirmReset(server, sent);
    await context.expectRefused(browser);
    await context.expectRestored(await comeBack(server, sent, account));
  });

  it('ほかのアドレスの切り離しとは比べない', async () => {
    const { server, confirm, comeBackOnDevice, expectRestored, sent } = await waiting();
    await confirm();
    const { account: other } = await register(server, sent, OTHER_ALLOWED);
    const browser = await comeBackOnDevice();
    await env.DB.prepare("UPDATE accounts SET detached_at = ?, detached_by = 'reset' WHERE id = ?")
      .bind(server.time + 1, other.request.accountId)
      .run();
    await expectRestored(browser);
  });

  it('付け戻しには authKey が要り、2 度は通らない', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    const { authKey } = before.account.request;
    const wrong = after.account.request.authKey;
    const owner = await comeBack(server, sent, before.account);
    await expectError(await owner.post(RESTORE, { authKey: wrong }), 403, 'proof_rejected');
    const responses = await Promise.all([
      owner.copy().post(RESTORE, { authKey }),
      owner.copy().post(RESTORE, { authKey }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 403]);
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
  });

  it('付け戻しで切り離されたほうは、見るだけで、奪い返せない', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    const { authKey } = after.account.request;
    const owner = await comeBack(server, sent, before.account);
    const restored = await owner.post(RESTORE, { authKey: before.account.request.authKey });
    expect(restored.status).toBe(204);
    const mails = subjects(sent).length;

    expect((await standingOf(after.browser)).detached).toEqual({
      reason: 'restore',
      deletedAt: server.time + 30 * DAY,
    });
    expect((await after.browser.get('/api/vault/key-wraps')).status).toBe(200);
    const wrap = after.account.request.recoveryKeyWrap;
    for (const [path, body] of [
      [RESTORE, { authKey }],
      ['/api/identity/recovery-key', { authKey, version: 1, wrap }],
      ['/api/identity/sessions/end-others', { authKey }],
    ] as const) {
      await expectError(await after.browser.post(path, body), 403, 'proof_rejected');
    }
    // 見るために開くことはできるが、端末は覚えられない
    const again = await enter(server, sent);
    await again.post(SELECT, { accountId: after.account.request.accountId });
    const { request: device } = await newDevice();
    await expectError(await again.post(AUTH_KEY, { authKey, device }), 403, 'proof_rejected');
    await sessionOf(await unlock(again, after.account));
    // 切り離された後にメールのコードで入り直しても、同じ
    const back = await comeBack(server, sent, after.account);
    await expectError(await back.post(RESTORE, { authKey }), 403, 'proof_rejected');
    expect(subjects(sent)).toHaveLength(mails);
  });

  it('作り直しを重ねられても、元のアカウントに戻せ、間のものからは奪い返せない', async () => {
    const { sent, server } = setUp();
    const { before, after: middle } = await remake(server, sent);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const last = await confirmReset(server, sent);
    const restore = async ({ account }: typeof before) =>
      (await comeBack(server, sent, account)).post(RESTORE, { authKey: account.request.authKey });
    expect((await restore(before)).status).toBe(204);
    for (const other of [middle, last]) {
      await expectError(await restore(other), 403, 'proof_rejected');
    }
    expect(await count('accounts', "detached_by = 'restore'")).toBe(2);
  });

  it('いまのアカウントを運営者が無効にしていたら、付け戻せない', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    const owner = await comeBack(server, sent, before.account);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id = ?')
      .bind(after.account.request.accountId)
      .run();
    const { authKey } = before.account.request;
    await expectError(await owner.post(RESTORE, { authKey }), 403, 'proof_rejected');
  });

  it('30 日で、保管庫も含めて消える。1 ミリ秒前なら残る', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    await addPasskey(before.browser, before.account);
    server.time += 30 * DAY - 1;
    await runDaily(server);
    expect([await count('accounts'), await count('vaults')]).toEqual([2, 2]);
    server.time += 1;
    expect(await statusOf(before.browser)).toBe(401);
    await runDaily(server);
    const { accountId } = after.account.request;
    for (const [table, column] of [
      ['accounts', 'id'],
      ['recovery_keys', 'account_id'],
      ['devices', 'account_id'],
      ['vault_key_wraps', 'holder_id'],
    ] as const) {
      expect(await count(table, `${column} = '${accountId}'`)).toBe(1);
      expect(await count(table)).toBe(1);
    }
    expect([await count('passkeys'), await count('vaults')]).toEqual([0, 1]);
  });

  it('付け戻しと削除が重なっても、どちらか片方だけが通る', async () => {
    const { sent, server } = setUp();
    const { before } = await remake(server, sent);
    const { authKey, accountId } = before.account.request;
    server.time += 30 * DAY - 1;
    const browser = await openAccount(server, sent, before.account);
    // 要求は期限の直前に届き、片付けは期限を過ぎてから動く
    const [restored] = await Promise.all([
      browser.post(RESTORE, { authKey }),
      runDaily(server, server.time + 1),
    ]);
    const left = [
      await count('accounts', `id = '${accountId}' AND detached_at IS NULL`),
      await count('vault_key_wraps', `holder_id = '${accountId}'`),
    ];
    expect(left).toEqual(restored.status === 204 ? [1, 1] : [0, 0]);
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
  });
});

it('覚えた端末は、セッションが切れた後も、署名で様子を聞ける', async () => {
  const { sent, server } = setUp();
  const { account } = await register(server, sent);
  const { accountId, device } = account.request;
  const ask = async (extra: object) => {
    const browser = new Browser(server);
    const challenge = await browser.statusChallenge();
    const deviceId = device?.id ?? '';
    const signature = await signDeviceProof(account.device.privateKey, {
      purpose: 'device-status',
      account: accountId,
      device: deviceId,
      challenge: bytesOf(challenge),
    });
    const body = { accountId, deviceId, challenge, signature: base64Url(signature), ...extra };
    return (await browser.post('/api/identity/device-status', body)).json();
  };
  await requestReset(server, sent);
  // 頼まない 1 つ前の画面には、前と同じ形で返す
  expect(await ask({})).toEqual({ status: 'active' });
  const nothing = { detached: null, previousDeletedAt: null };
  expect(await ask({ withStanding: true })).toEqual({
    status: 'active',
    standing: { ...nothing, reset: { state: 'requested' } },
  });
  // 聞くだけでは、取り消さない
  expect(await resetOf(await enter(server, sent))).toMatchObject({ phase: 'waiting' });
  server.time += 7 * DAY;
  await confirmReset(server, sent);
  expect(await ask({ withStanding: true })).toMatchObject({
    standing: { detached: { reason: 'reset' }, reset: null },
  });
});

describe('新しい端末の知らせ', () => {
  it('覚えたときだけ送る。はじめの登録・覚えない端末・送り直しでは送らない', async () => {
    const { sent, server } = setUp();
    const { account } = await register(server, sent);
    const { authKey } = account.request;
    expect(subjects(sent)).toEqual([]);
    await sessionOf(await unlock(await enter(server, sent), account));
    expect(subjects(sent)).toEqual([]);

    const { request: device } = await newDevice();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const browser = await enter(server, sent);
      server.time += 10 * 60_000;
      await sessionOf(await browser.post(AUTH_KEY, { authKey, device }));
      expect(subjects(sent)).toEqual([DEVICE_ADDED]);
    }
    expect(await count('notices')).toBe(0);
    const wrong = { authKey: base64Url(new Uint8Array(32)), device: (await newDevice()).request };
    await expectError(
      await (await enter(server, sent)).post(AUTH_KEY, wrong),
      403,
      'proof_rejected',
    );
    expect(subjects(sent)).toEqual([DEVICE_ADDED]);
  });
});

describe('0003 のマイグレーション', () => {
  const TABLES = [
    'accounts',
    'recovery_keys',
    'devices',
    'passkeys',
    'sessions',
    'vaults',
    'vault_key_wraps',
    'notices',
  ];

  it('前からある行をすべて残し、1 つ前のコードの書き込みも通す', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    await addPasskey(browser, account);
    await env.DB.prepare("INSERT INTO notices VALUES ('n', ?, 'passkey-added', 1, 2, NULL, NULL)")
      .bind(account.request.accountId)
      .run();
    const current = await rowsOf(TABLES);
    // 0002 までの DB に同じ行を入れてから、残りを流す
    await resetStorage();
    await applyD1Migrations(env.DB, env.MIGRATIONS.slice(0, 2));
    const added = [
      'email_verified_at',
      'detached_at',
      'detached_by',
      'counterpart_id',
      'agent_access',
      'agent_people',
    ];
    const insert = async (table: string, row: object) => {
      const columns = Object.entries(row).filter(
        ([name]) => !added.includes(name) && !(table === 'notices' && name.startsWith('email_')),
      );
      await env.DB.prepare(
        `INSERT INTO ${table} (${columns.map(([name]) => name).join()}) VALUES (${columns.map(() => '?').join()})`,
      )
        .bind(...columns.map(([, value]) => value as string))
        .run();
    };
    for (const [table, rows] of Object.entries(current)) {
      for (const row of rows) await insert(table, row as object);
    }
    await applyD1Migrations(env.DB, env.MIGRATIONS);

    for (const rows of Object.values(current)) expect(rows.length).toBeGreaterThan(0);
    // 前からあるセッションには、コードで入った日時がない
    const sessions = current.sessions?.map((row) => ({
      ...(row as object),
      email_verified_at: null,
    }));
    expect(await rowsOf(TABLES)).toEqual({ ...current, sessions });
    await sessionOf(await browser.get('/api/identity/session'));
    const [row] = current.accounts ?? [];
    await insert('accounts', { ...(row as object), id: 'old-code', email_hmac: 'other' });
    await expect(insert('accounts', { ...(row as object), id: 'same-email' })).rejects.toThrow(
      'UNIQUE',
    );
  });
});
