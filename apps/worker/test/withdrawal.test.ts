// 退会と、その取り消し
import { env } from 'cloudflare:workers';
import { deviceStatusResponseSchema } from '@torisetsu/contract/identity';
import { signDeviceProof } from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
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
  newAccount,
  newDevice,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
  signUnlock,
} from './support/client.ts';
import { listTokens, newToken, TOKENS } from './support/agent.ts';
import { askChange, change, withdraw, WITHDRAW } from './support/email-change.ts';
import { expectCovered, Files, stored } from './support/files.ts';
import { expectExactUsage, Library } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import {
  accountsOf,
  AUTH_KEY,
  comeBack,
  DAY,
  enter,
  remake,
  requestReset,
  RESET,
  resetOf,
  RESTORE,
  runDaily,
  SELECT,
  standingOf,
  statusOf,
  subjects,
  unlock,
} from './support/reset.ts';

const WITHDRAWN = 'くらし台帳の退会を受け付けました';
const CANCELLED = 'くらし台帳の退会を取り消しました';

const setUp = async (overrides?: ConstructorParameters<typeof Server>[0]) => {
  const sent = captureMail();
  const server = new Server(overrides);
  return { sent, server, ...(await register(server, sent)) };
};

type Account = Awaited<ReturnType<typeof setUp>>['account'];

const cancel = (browser: Browser, { request }: Account) =>
  browser.post(AUTH_KEY, { authKey: request.authKey, device: null, cancelWithdrawal: true });

/** 時計を進めずに入り直すと、送信の上限に当たることがある */
const comeIn = (server: Server, sent: Parameters<typeof enter>[1], email = ALLOWED) => {
  server.time += 10 * 60_000;
  return enter(server, sent, email);
};

describe('申し込む', () => {
  it('すぐに、すべてのセッション・端末・パスキー・エージェントが使えなくなる', async () => {
    const { sent, server, browser, account } = await setUp();
    const passkey = await addPasskey(browser, account);
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const pending = await enter(server, sent);
    const token = await newToken(account);
    expect((await browser.post(TOKENS, token.body)).status).toBe(204);
    sent.length = 0;

    expect((await withdraw(browser, account)).status).toBe(204);
    expect(subjects(sent)).toEqual([WITHDRAWN]);
    // 30 日後の日付 (日本時間) を書く
    expect(sent[0]?.body.text).toContain('2027年1月25日');
    expect([...browser.cookies.keys()]).toEqual([]);
    for (const gone of [other, pending]) expect(await statusOf(gone)).toBe(401);
    expect(await count('sessions', 'account_id IS NOT NULL')).toBe(0);
    const mcp = await server.fetch('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.text}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(401);
    expect(await count('vault_key_wraps', "holder_kind = 'agent'")).toBe(0);
    const login = await new Browser(server).logInWithPasskey(
      passkey.authenticator,
      account.request.accountId,
    );
    await expectError(login, 403, 'passkey_rejected');

    // 覚えた端末には、外されたと答える。鍵を消すのは、この答えを見たときだけ
    const visitor = new Browser(server);
    const challenge = await visitor.statusChallenge();
    const { accountId, device } = account.request;
    const signature = await signDeviceProof(account.device.privateKey, {
      purpose: 'device-status',
      account: accountId,
      device: device?.id ?? '',
      challenge: bytesOf(challenge),
    });
    const status = await visitor.post('/api/identity/device-status', {
      accountId,
      deviceId: device?.id,
      challenge,
      signature: base64Url(signature),
    });
    expect(deviceStatusResponseSchema.parse(await status.json()).status).toBe('removed');
  });

  it('authKey が違うか、鍵を開いていなければ、何も変えない', async () => {
    const { sent, server, browser, account } = await setUp();
    const authKey = base64Url(new Uint8Array(32));
    await expectError(await browser.post(WITHDRAW, { authKey }), 403, 'proof_rejected');
    const pending = await enter(server, sent);
    await expectError(await withdraw(pending, account), 403, 'forbidden');
    await expectError(await withdraw(new Browser(server), account), 401, 'unauthenticated');
    expect(await statusOf(browser)).toBe(200);
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
  });

  it('2 つの端末から同時に送っても、知らせは 1 通', async () => {
    const { sent, server, browser, account } = await setUp();
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const responses = await Promise.all([withdraw(browser, account), withdraw(other, account)]);
    expect(responses.filter(({ status }) => status === 204)).toHaveLength(1);
    expect(subjects(sent)).toEqual([WITHDRAWN]);
  });

  it('アドレスの変更と重なっても、片方だけが通る', async () => {
    const { sent, server, browser, account } = await setUp();
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const requested = await askChange(other, sent);
    await Promise.all([withdraw(browser, account), change(other, account, requested)]);
    const { results } = await env.DB.prepare('SELECT detached_by FROM accounts').all();
    expect(results).toEqual([{ detached_by: 'withdrawal' }]);
    // 取り消せるのは、変わっていれば新しいアドレス、いなければ前のアドレスから
    const mails = sent.filter(({ body }) => body.subject === WITHDRAWN);
    expect(mails).toHaveLength(1);
  });

  it('切り離したアカウントでは断る。作り直しの申し込み中なら、取り消してから退会する', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const old = await comeBack(server, sent, before.account);
    await expectError(await withdraw(old, before.account), 403, 'proof_rejected');
    server.time += 10 * 60_000;
    await requestReset(server, sent);
    expect((await withdraw(after.browser, after.account)).status).toBe(204);
    expect(await count('resets', 'cancelled_at IS NULL')).toBe(0);
  });
});

describe('取り消す', () => {
  it('メールのコードで入って鍵を開くと、前のとおりに戻る', async () => {
    const { sent, server, browser, account } = await setUp();
    const product = await new Library(browser, account).add();
    const passkey = await addPasskey(browser, account);
    const token = await newToken(account);
    await browser.post(TOKENS, token.body);
    const withdrawnAt = server.time;
    await withdraw(browser, account);

    server.time += 29 * DAY;
    const back = await enter(server, sent);
    const { accountId } = account.request;
    const detached = { reason: 'withdrawal', deletedAt: withdrawnAt + 30 * DAY };
    expect(await accountsOf(back)).toEqual([{ accountId, detached }]);
    // 取り消すと言わなければ開かない。古い画面も、ここで止まる
    await expectError(await unlock(back, account), 403, 'proof_rejected');
    expect(await count('accounts', 'detached_at IS NULL')).toBe(0);
    sent.length = 0;
    await sessionOf(await cancel(back, account));
    expect(subjects(sent)).toEqual([CANCELLED]);
    expect((await standingOf(back)).detached).toBeNull();
    expect(await new Library(back, account).find(product)).toBeDefined();
    // 止めたエージェントは、戻さない
    expect((await listTokens(back)).tokens).toEqual([]);
    const login = await new Browser(server).logInWithPasskey(passkey.authenticator, accountId);
    expect(login.status).toBe(200);
    // 消す日を過ぎても、消えない
    server.time += 40 * DAY;
    await runDaily(server);
    expect(await count('accounts')).toBe(1);
  });

  it('違う鍵、前からのセッション、覚えていた端末の署名では取り消せない', async () => {
    const { sent, server, browser, account } = await setUp();
    await withdraw(browser, account);
    const back = await comeIn(server, sent);
    const authKey = base64Url(new Uint8Array(32));
    await expectError(
      await back.post(AUTH_KEY, { authKey, device: null, cancelWithdrawal: true }),
      403,
      'proof_rejected',
    );
    const session = await sessionOf(await back.get('/api/identity/session'));
    const proof = await signUnlock(session, account, await back.unlockChallenge());
    await expectError(await back.post('/api/identity/unlock/device', proof), 403, 'proof_rejected');
    expect(await count('accounts', 'detached_at IS NULL')).toBe(0);
  });

  it('外された端末を付けて断られたら、退会も取り消さない。新しい端末なら開ける', async () => {
    const { sent, server, browser, account } = await setUp();
    await withdraw(browser, account);
    const back = await comeIn(server, sent);
    const { authKey, device } = account.request;
    const open = (body: object | null) =>
      back.post(AUTH_KEY, { authKey, device: body, cancelWithdrawal: true });
    await expectError(await open(device), 403, 'proof_rejected');
    expect(await count('accounts', 'detached_at IS NULL')).toBe(0);
    await sessionOf(await open((await newDevice()).request));
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
  });

  it('ふつうのアカウントを開くときに付けても、知らせず、ただ開く', async () => {
    const { sent, server, account } = await setUp();
    const again = await enter(server, sent);
    await sessionOf(await cancel(again, account));
    expect(subjects(sent)).toEqual([]);
  });

  it('30 日を過ぎたら取り消せず、同じアドレスで新しく登録できる', async () => {
    const { sent, server, browser, account } = await setUp();
    await withdraw(browser, account);
    const start = server.time;
    server.time = start + 30 * DAY - 1;
    const back = await enter(server, sent);
    server.time = start + 30 * DAY;
    await expectError(await cancel(back, account), 401, 'unauthenticated');
    // 片付けの前でも、登録に進める
    const next = new Browser(server);
    expect((await next.signIn(sent)).state).toBe('registration');
    await sessionOf(await next.post('/api/registration', (await newAccount()).request));
  });

  it('無効にしたら、取り消せない', async () => {
    const { sent, server, browser, account } = await setUp();
    await withdraw(browser, account);
    const back = await comeIn(server, sent);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1').run();
    await expectError(await cancel(back, account), 401, 'unauthenticated');
  });
});

describe('退会中のアドレス', () => {
  it('新しく登録できず、作り直しも申し込めない', async () => {
    const { sent, server, browser, account } = await setUp();
    await withdraw(browser, account);
    const back = await comeIn(server, sent);
    expect(await resetOf(back)).toEqual({ phase: 'not-applicable' });
    await expectError(await back.post(RESET), 403, 'reset_refused');
    await expectError(
      await back.post('/api/registration', (await newAccount()).request),
      403,
      'forbidden',
    );
    expect(await count('accounts')).toBe(1);
  });

  it('登録の応答が届かなかった要求を退会の後に送り直しても、鍵なしで開けない', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    await browser.signIn(sent);
    const account = await newAccount();
    const lost = browser.copy();
    await sessionOf(await browser.post('/api/registration', account.request));
    await withdraw(browser, account);
    const response = await lost.post('/api/registration', account.request);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await count('sessions', "state = 'open'")).toBe(0);
  });

  it('ほかの人は、そのアドレスに変えられない', async () => {
    const { sent, server, browser, account } = await setUp();
    const rival = await register(server, sent, OTHER_ALLOWED);
    await withdraw(browser, account);
    const requested = await askChange(rival.browser, sent, ALLOWED);
    await expectError(
      await change(rival.browser, rival.account, requested, ALLOWED),
      409,
      'already_registered',
    );
  });

  it('作り直す前のアカウントを付け戻したら、退会したほうは取り消せない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    await withdraw(after.browser, after.account);
    const old = await comeIn(server, sent);
    expect((await accountsOf(old)).length).toBe(2);
    await sessionOf(await old.post(SELECT, { accountId: before.account.request.accountId }));
    await sessionOf(await unlock(old, before.account));
    const { authKey } = before.account.request;
    expect((await old.post(RESTORE, { authKey })).status).toBe(204);
    expect(await count('accounts', "detached_by = 'restore'")).toBe(1);
    const back = await comeIn(server, sent);
    await back.post(SELECT, { accountId: after.account.request.accountId });
    await cancel(back, after.account);
    expect(await count('accounts', 'detached_at IS NULL')).toBe(1);
    expect((await standingOf(old)).detached).toBeNull();
  });
});

describe('30 日後', () => {
  it('製品・ファイル・アドレス・鍵がすべて消え、使用量が合い、ほかの人のものは残る', async () => {
    const { sent, server, browser, account } = await setUp();
    const rival = await register(server, sent, OTHER_ALLOWED);
    const upload = async (from: Browser, owner: Account) => {
      const library = new Library(from, owner);
      const file = await new Files(library).upload();
      await library.add({ fileIds: [file] });
      return file;
    };
    await upload(browser, account);
    const kept = await upload(rival.browser, rival.account);
    await addPasskey(browser, account);
    await withdraw(browser, account);

    server.time += 30 * DAY - 60_000;
    await runDaily(server);
    expect([await count('accounts'), (await stored()).length]).toEqual([2, 2]);
    server.time += 60_000;
    await runDaily(server);
    // ファイルは、消す印を付けてから、次の回までに消える
    server.time += DAY;
    await runDaily(server);
    expect((await stored()).map(({ key }) => key)).toEqual([`${kept}/0`]);
    const { accountId, vault } = account.request;
    const rows = await dump();
    for (const trace of [accountId, vault.id]) expect(rows).not.toContain(trace);
    for (const table of ['accounts', 'vaults', 'products', 'files', 'recovery_keys']) {
      expect([table, await count(table)]).toEqual([table, 1]);
    }
    await expectExactUsage();
    await expectCovered();
  });
});

// tools/deploy/config.test.ts と docs/cost.md の数
it('書く行は、退会で 8 行、取り消して開くと 9 行 (どちらも、送った知らせを数える 3 行を含む)', async () => {
  const { DB, written } = meteredD1(env.DB);
  const { sent, server, browser, account } = await setUp({ DB });
  const start = written();
  expect((await withdraw(browser, account)).status).toBe(204);
  const left = written() - start;
  const back = await comeIn(server, sent);
  const before = written();
  await sessionOf(await cancel(back, account));
  expect([left, written() - before]).toEqual([8, 9]);
});

// tools/deploy/config.test.ts と docs/cost.md の数。送った知らせを数える 3 行 (3 通で 9 行) は、別に見込む
it('新しい端末を覚えて取り消し、また退会しても、知らせを数える分のほかに 16 行まで', async () => {
  const { DB, written } = meteredD1(env.DB);
  const { sent, server, browser, account } = await setUp({ DB });
  expect((await withdraw(browser, account)).status).toBe(204);
  const back = await comeIn(server, sent);
  const start = written();
  const { authKey } = account.request;
  const device = (await newDevice()).request;
  await sessionOf(await back.post(AUTH_KEY, { authKey, device, cancelWithdrawal: true }));
  expect((await withdraw(back, account)).status).toBe(204);
  expect(written() - start - 3 * 3).toBeLessThanOrEqual(16);
});
