// 作り直しと付け戻しを壊しにいくテスト。同時の要求、見るだけのアカウントと鍵待ちの越権、知らせの重なり
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addPasskey,
  Browser,
  captureMail,
  count,
  expectError,
  newDevice,
  newPasskey,
  OTHER_ALLOWED,
  passkeyRequest,
  register,
  Server,
  sessionOf,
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
  RESTORE,
  SELECT,
  STANDING,
  subjects,
  unlock,
} from './support/reset.ts';

const PASSKEYS = '/api/identity/passkeys';
const RECOVERY = '/api/identity/recovery-key';
const REMOVE_DEVICE = '/api/identity/devices/remove';
const CANCELLED = 'くらし台帳の作り直しの申し込みを取り消しました';

const setUp = () => ({ sent: captureMail(), server: new Server() });

/**
 * どのアカウントも、いまの版の復旧キーの包みと、自分の保管庫の包みを持つ。
 * 切り離していないアカウントは、アドレスごとにちょうど 1 つ。
 */
async function expectUsable() {
  const { results: accounts } = await env.DB.prepare(
    `SELECT a.id,
       (SELECT r.wrap IS NOT NULL FROM recovery_keys r WHERE r.account_id = a.id
        ORDER BY r.version DESC LIMIT 1) AS recovery,
       (SELECT count(*) FROM vault_key_wraps w JOIN vaults v ON v.id = w.vault_id
        WHERE w.holder_id = a.id) AS vault
     FROM accounts a`,
  ).all<{ id: string; recovery: number; vault: number }>();
  expect(accounts.length).toBeGreaterThan(0);
  for (const account of accounts) {
    expect(account).toEqual({ id: account.id, recovery: 1, vault: 1 });
  }
  const { results: emails } = await env.DB.prepare(
    'SELECT sum(detached_at IS NULL) AS attached FROM accounts GROUP BY email_hmac',
  ).all<{ attached: number }>();
  for (const email of emails) expect(email.attached).toBe(1);
}

const rotate = <T>(list: readonly T[], by: number) => [...list.slice(by), ...list.slice(0, by)];

/** 作り直した後、新しいほうでもう 1 度、確定できる日まで進める */
async function twiceReady(server: Server, sent: ReturnType<typeof captureMail>) {
  const context = await remake(server, sent);
  await requestReset(server, sent);
  server.time += 7 * DAY;
  const owner = await comeBack(server, sent, context.before.account);
  const browser = await enter(server, sent);
  const next = await resetBody();
  return { ...context, owner, confirm: () => browser.post(CONFIRM, next.body), next };
}

describe('付け戻しと、作り直しの重ね', () => {
  it.each(['restore', 'confirm'] as const)(
    '%s が先に済めば、後の片方は自分の条件で通るか断られ、鍵は残る',
    async (first) => {
      const { sent, server } = setUp();
      const { before, owner, confirm } = await twiceReady(server, sent);
      const restore = () => owner.post(RESTORE, { authKey: before.account.request.authKey });
      if (first === 'restore') {
        expect((await restore()).status).toBe(204);
        // 断り方は、確定に使ったセッションのアカウントが切り離されたかで変わる
        expect([403, 409]).toContain((await confirm()).status);
        expect(await count('accounts')).toBe(2);
      } else {
        expect((await confirm()).status).toBe(200);
        // 最後の切り離しより前のセッションからは戻せない。入り直せば戻せる
        expect((await restore()).status).toBe(403);
        const { account } = before;
        const again = await comeBack(server, sent, account);
        const { authKey } = account.request;
        expect((await again.post(RESTORE, { authKey })).status).toBe(204);
        expect(await count('accounts', "detached_by = 'restore'")).toBe(2);
      }
      await expectUsable();
      await sessionOf(await unlock(await enter(server, sent), before.account));
    },
  );

  it.each([0, 1])('同時に流しても、片方だけが通る (順 %i)', async (by) => {
    const { sent, server } = setUp();
    const { before, owner, confirm } = await twiceReady(server, sent);
    const { accountId, authKey } = before.account.request;
    const work = [() => owner.post(RESTORE, { authKey }), confirm];
    const responses = await Promise.all(rotate(work, by).map((run) => run()));
    const [restored, confirmed] = rotate(responses, by);
    const attached = await count('accounts', `id = '${accountId}' AND detached_at IS NULL`);
    if (restored?.status === 204) {
      expect([403, 409]).toContain(confirmed?.status);
      expect(attached).toBe(1);
    } else {
      expect([restored?.status, confirmed?.status, attached]).toEqual([403, 200, 0]);
    }
    await expectUsable();
  });
});

describe('鍵の変更と端末を、まとめて同時に流す', () => {
  it.each([0, 2, 4, 6])('どのアカウントも、鍵を開けなくならない (順 %i)', async (by) => {
    const { sent, server } = setUp();
    const { browser: old, account } = await register(server, sent);
    const { authenticator } = await addPasskey(old, account);
    const extra = await newDevice();
    await sessionOf(
      await (
        await enter(server, sent)
      ).post(AUTH_KEY, { authKey: account.request.authKey, device: extra.request }),
    );
    await requestReset(server, sent);
    server.time += 7 * DAY;
    await confirmReset(server, sent);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const owner = await comeBack(server, sent, account);
    server.time += 10 * 60_000;
    const confirmer = await enter(server, sent);
    const next = await resetBody();
    const unlocker = await openAccountPending(server, sent, account.request.accountId);
    const added = await newPasskey();
    const addition = await passkeyRequest(account, added, await old.passkeyChallenge());
    const { authKey, recoveryKeyWrap } = account.request;
    const another = await newDevice();

    const work = [
      () => confirmer.post(CONFIRM, next.body),
      () => owner.copy().post(RESTORE, { authKey }),
      () => old.copy().addPasskey(addition),
      () => old.copy().post(`${PASSKEYS}/remove`, { authKey, passkeyId: authenticator.id }),
      () => old.copy().post(RECOVERY, { authKey, version: 1, wrap: recoveryKeyWrap }),
      () => old.copy().post(RECOVERY, { authKey, version: 1, wrap: recoveryKeyWrap }),
      () => old.copy().post(REMOVE_DEVICE, { authKey, deviceId: extra.request.id }),
      () => unlocker.post(AUTH_KEY, { authKey, device: another.request }),
    ];
    const responses = await Promise.all(rotate(work, by).map((run) => run()));
    for (const response of responses) expect(response.status).toBeLessThan(500);
    await expectUsable();
    // 開けていた人は、いまも復旧キーの authKey で開ける
    const reopened = await openAccount(server, sent, account);
    expect((await reopened.get('/api/vault/key-wraps')).status).toBe(200);
  });
});

/** そのアカウントを選んだだけの、鍵待ちのブラウザ */
async function openAccountPending(
  server: Server,
  sent: ReturnType<typeof captureMail>,
  accountId: string,
) {
  const browser = await enter(server, sent);
  await sessionOf(await browser.post(SELECT, { accountId }));
  return browser;
}

describe('越権', () => {
  it('付け戻しで切り離されたほうは、パスキーも端末も変えられず、作り直せない', async () => {
    const { sent, server } = setUp();
    const { before, after } = await remake(server, sent);
    const { authenticator } = await addPasskey(after.browser, after.account);
    const added = await newPasskey();
    const addition = await passkeyRequest(
      after.account,
      added,
      await after.browser.passkeyChallenge(),
    );
    const owner = await comeBack(server, sent, before.account);
    const restored = await owner.post(RESTORE, {
      authKey: before.account.request.authKey,
    });
    expect(restored.status).toBe(204);

    const { authKey, device } = after.account.request;
    await expectError(await after.browser.addPasskey(addition), 403, 'passkey_rejected');
    await expectError(
      await after.browser.post(`${PASSKEYS}/remove`, { authKey, passkeyId: authenticator.id }),
      403,
      'proof_rejected',
    );
    await expectError(
      await after.browser.post(REMOVE_DEVICE, { authKey, deviceId: device?.id }),
      403,
      'proof_rejected',
    );
    expect([await count('passkeys'), await count('devices', 'removed_at IS NOT NULL')]).toEqual([
      1, 0,
    ]);
    // パスキーで入っても、作り直しには進めない
    const passkey = new Browser(server);
    await sessionOf(await passkey.logInWithPasskey(authenticator, after.account.request.accountId));
    await expectError(await passkey.post(RESET), 403, 'reset_refused');
    const refused = await passkey.post(CONFIRM, (await resetBody()).body);
    expect([403, 409]).toContain(refused.status);
    expect(await count('accounts')).toBe(2);
    await expectUsable();
  });

  it('切り離していないアカウントは、付け戻せず、知らせも出ない', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    const { authKey } = account.request;
    await expectError(await browser.post(RESTORE, { authKey }), 403, 'proof_rejected');
    expect(subjects(sent)).toEqual([]);
    expect(await count('accounts', 'detached_at IS NULL AND counterpart_id IS NULL')).toBe(1);
  });

  it('鍵待ちのセッションは、様子・付け戻し・鍵の変更のどれにも届かない', async () => {
    const { sent, server } = setUp();
    const { before } = await remake(server, sent);
    const { accountId, authKey, recoveryKeyWrap, device } = before.account.request;
    const pending = await openAccountPending(server, sent, accountId);
    for (const path of [STANDING, '/api/identity/account', '/api/identity/security', PASSKEYS]) {
      await expectError(await pending.get(path), 403, 'forbidden');
    }
    for (const [path, body] of [
      [RESTORE, { authKey }],
      [RECOVERY, { authKey, version: 1, wrap: recoveryKeyWrap }],
      [REMOVE_DEVICE, { authKey, deviceId: device?.id }],
      ['/api/identity/sessions/end-others', { authKey }],
    ] as const) {
      await expectError(await pending.post(path, body), 403, 'forbidden');
    }
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
  });

  it('パスキーで入った鍵待ちは、同じアドレスの別のアカウントを選べない', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    const { authenticator } = await addPasskey(browser, account);
    await requestReset(server, sent);
    server.time += 7 * DAY;
    const { account: next } = await confirmReset(server, sent);
    const passkey = new Browser(server);
    await sessionOf(await passkey.logInWithPasskey(authenticator, account.request.accountId));
    await expectError(
      await passkey.post(SELECT, { accountId: next.request.accountId }),
      403,
      'forbidden',
    );
    expect((await accountsOf(passkey)).map(({ accountId }) => accountId)).toEqual([
      account.request.accountId,
    ]);
  });

  it('ほかの人の切り離したアカウントは、一覧に出ず、選べない', async () => {
    const { sent, server } = setUp();
    const stranger = await register(server, sent, OTHER_ALLOWED);
    await requestReset(server, sent, OTHER_ALLOWED);
    await register(server, sent);
    server.time += 7 * DAY;
    const remaker = await enter(server, sent, OTHER_ALLOWED);
    await sessionOf(await remaker.post(CONFIRM, (await resetBody()).body));
    const { accountId } = stranger.account.request;
    expect(await count('accounts', `id = '${accountId}' AND detached_by = 'reset'`)).toBe(1);

    const browser = await enter(server, sent);
    expect(await accountsOf(browser)).toHaveLength(1);
    await expectError(await browser.post(SELECT, { accountId }), 403, 'forbidden');
    expect((await browser.get(ACCOUNTS)).status).toBe(200);
  });

  it.each(['前のアカウント', 'ほかの人'])(
    '確定で%sの ID を使い回しても、何も変わらない',
    async (whose) => {
      const { sent, server } = setUp();
      const stranger = await register(server, sent, OTHER_ALLOWED);
      const own = await register(server, sent);
      await requestReset(server, sent);
      server.time += 7 * DAY;
      const target = whose === '前のアカウント' ? own.account : stranger.account;
      const { accountId, vault } = target.request;
      const { body } = await resetBody();
      for (const forged of [
        { ...body, accountId },
        { ...body, vault: { ...body.vault, id: vault.id } },
      ]) {
        const browser = await enter(server, sent);
        const response = await browser.post(CONFIRM, forged);
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.headers.getSetCookie().join()).not.toContain('session');
      }
      expect([
        await count('accounts'),
        await count('accounts', 'detached_at IS NOT NULL'),
        await count('vaults'),
        await count('resets', 'cancelled_at IS NULL'),
      ]).toEqual([2, 0, 2, 1]);
      await expectUsable();
    },
  );
});

describe('知らせと取り消し', () => {
  it('開いた要求と鍵を開く要求が重なっても、取り消しの知らせは 1 通', async () => {
    const { sent, server } = setUp();
    const { browser, account } = await register(server, sent);
    await requestReset(server, sent);
    // 1 つのアドレスへのコードは、10 分に 3 通まで
    server.time += 10 * 60_000;
    const unlockers = [await enter(server, sent), await enter(server, sent)];
    await Promise.all([
      ...unlockers.map((pending) => unlock(pending, account)),
      browser.copy().get('/api/identity/session'),
      browser.copy().get('/api/vault/key-wraps'),
    ]);
    expect(subjects(sent).filter((subject) => subject === CANCELLED)).toHaveLength(1);
    expect(await count('notices')).toBe(0);
  });

  it('送れない間に申し込みを繰り返しても、知らせは 1 つしか残らない', async () => {
    let down = false;
    const sent = captureMail(() => new Response('{}', { status: down ? 429 : 200 }));
    const server = new Server();
    await register(server, sent);
    const browser = await enter(server, sent);
    down = true;
    expect((await browser.post(RESET)).status).toBe(204);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expectError(await browser.post(RESET), 403, 'reset_refused');
    }
    expect(await count('notices', "kind = 'reset-requested'")).toBe(1);
  });

  it('期限の切れた「開いた」セッションでは、取り消さない', async () => {
    const { sent, server } = setUp();
    const { browser } = await register(server, sent);
    server.time += 30 * DAY;
    await requestReset(server, sent);
    expect((await browser.get('/api/identity/session')).status).toBe(401);
    expect(await count('resets', 'cancelled_at IS NULL')).toBe(1);
  });
});
