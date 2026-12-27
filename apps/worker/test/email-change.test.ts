// メールアドレスの変更
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addPasskey,
  ALLOWED,
  base64Url,
  Browser,
  captureMail,
  count,
  DENIED,
  expectError,
  newAccount,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
} from './support/client.ts';
import { askChange, change, CHANGE, CHANGE_CODES, CHECK } from './support/email-change.ts';
import { Library } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import {
  comeBack,
  enter,
  remake,
  requestReset,
  RESTORE,
  runDaily,
  statusOf,
  unlock,
} from './support/reset.ts';

const CHANGED = 'くらし台帳のメールアドレスを変えました';
const PASSKEY_ADDED = 'くらし台帳にパスキーを追加しました';
const MINUTE = 60_000;

const setUp = async (overrides?: ConstructorParameters<typeof Server>[0]) => {
  const sent = captureMail();
  const server = new Server(overrides);
  return { sent, server, ...(await register(server, sent)) };
};

const emailOf = async (browser: Browser) =>
  (await (await browser.get('/api/identity/account')).json<{ email: string }>()).email;

/** 応答のすべて。申し込みの ID だけは毎回違う */
const shapeOf = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers].filter(([name]) => name !== 'content-length'),
  body: (await response.text()).replace(/[0-9a-f-]{36}/, 'id'),
});

describe('変える', () => {
  it('前のアドレスに知らせ、これからは新しいアドレスだけで、同じ製品が開ける', async () => {
    const { sent, server, browser, account } = await setUp();
    const library = new Library(browser, account);
    const product = await library.add();
    const passkey = await addPasskey(browser, account);
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const requested = await askChange(browser, sent);
    expect(sent.at(-1)?.to).toBe(OTHER_ALLOWED);
    expect((await browser.post(CHECK, requested)).status).toBe(204);
    expect((await change(browser, account, requested)).status).toBe(204);

    expect(sent.at(-1)).toMatchObject({ to: ALLOWED, body: { subject: CHANGED } });
    // メールは、だれが送ったかを問わず転送されうるので、新しいアドレスは書かない
    expect(JSON.stringify(sent.at(-1)?.body)).not.toContain(OTHER_ALLOWED);
    // 開いているセッションは、そのまま使える
    for (const open of [browser, other]) {
      expect(await emailOf(open)).toBe(OTHER_ALLOWED);
      expect(await new Library(open, account).find(product)).toBeDefined();
    }
    const again = await enter(server, sent, OTHER_ALLOWED);
    await sessionOf(await unlock(again, account));
    expect(await new Library(again, account).find(product)).toBeDefined();
    const byPasskey = await new Browser(server).logInWithPasskey(
      passkey.authenticator,
      account.request.accountId,
    );
    expect(byPasskey.status).toBe(200);
    // 前のアドレスは、だれのものでもない
    const session = await new Browser(server).signIn(sent, ALLOWED);
    expect(session.state).toBe('registration');
    expect(await count('notices')).toBe(0);
  });

  it('authKey が違えば変えず、コードはもう一度使える', async () => {
    const { sent, browser, account } = await setUp();
    const requested = await askChange(browser, sent);
    const authKey = base64Url(new Uint8Array(32));
    await expectError(
      await browser.post(CHANGE, { ...requested, email: OTHER_ALLOWED, authKey }),
      403,
      'proof_rejected',
    );
    expect(await emailOf(browser)).toBe(ALLOWED);
    expect((await change(browser, account, requested)).status).toBe(204);
    // 使い終わったコードは使えない
    await expectError(await change(browser, account, requested), 400, 'code_rejected');
  });

  it('鍵を開いていないセッションではできない', async () => {
    const { sent, server, account } = await setUp();
    const pending = await enter(server, sent);
    const input = { requestId: crypto.randomUUID(), code: '123456' };
    const { authKey } = account.request;
    for (const [path, body] of [
      [CHANGE_CODES, { email: OTHER_ALLOWED }],
      [CHECK, input],
      [CHANGE, { ...input, email: OTHER_ALLOWED, authKey }],
    ] as const) {
      await expectError(await pending.post(path, body), 403, 'forbidden');
      await expectError(await new Browser(server).post(path, body), 401, 'unauthenticated');
    }
    expect(sent.every(({ to }) => to === ALLOWED)).toBe(true);
  });

  it('コードを申し込んだセッションと、申し込んだアドレスでだけ使える', async () => {
    const { sent, server, browser, account } = await setUp();
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const requested = await askChange(browser, sent);
    await expectError(await change(other, account, requested), 400, 'code_rejected');
    await expectError(await change(browser, account, requested, DENIED), 400, 'code_rejected');
    expect(await emailOf(browser)).toBe(ALLOWED);
  });

  it('ログインのコードとは、互いに使えない', async () => {
    const { sent, server, browser, account } = await setUp();
    const stranger = new Browser(server);
    const requestId = await stranger.requestCode(OTHER_ALLOWED);
    const login = { requestId, code: sent.at(-1)?.code ?? '' };
    await expectError(await change(browser, account, login), 400, 'code_rejected');
    const requested = await askChange(browser, sent);
    await expectError(
      await stranger.verify(requested.requestId, requested.code),
      400,
      'code_rejected',
    );
  });

  it('5 回間違えるか、期限を過ぎたら、正しいコードでも断る', async () => {
    const { sent, server, browser, account } = await setUp();
    const first = await askChange(browser, sent);
    const wrong = { ...first, code: first.code === '000000' ? '000001' : '000000' };
    for (let attempt = 0; attempt < 5; attempt++) {
      // 確かめるだけの API でも、変える API でも、同じ回数に数える
      await expectError(
        attempt % 2 ? await browser.post(CHECK, wrong) : await change(browser, account, wrong),
        400,
        'code_rejected',
      );
    }
    await expectError(await change(browser, account, first), 400, 'code_rejected');
    const second = await askChange(browser, sent);
    server.time += 10 * MINUTE;
    await expectError(await change(browser, account, second), 400, 'code_rejected');
  });

  it('申し込み直したら、前のコードは使えない', async () => {
    const { sent, browser, account } = await setUp();
    const first = await askChange(browser, sent);
    const second = await askChange(browser, sent);
    await expectError(await change(browser, account, first), 400, 'code_rejected');
    expect((await change(browser, account, second)).status).toBe(204);
  });
});

describe('外から分からないようにする', () => {
  it('許可のないアドレス、使われているアドレス、上限の後でも、申し込みの応答は同じ', async () => {
    const { sent, server, browser, account } = await setUp();
    await register(server, sent, OTHER_ALLOWED);
    const before = sent.length;
    const free = await shapeOf(await browser.post(CHANGE_CODES, { email: DENIED }));
    expect(sent.length).toBe(before);
    const used = [];
    for (let round = 0; round < 4; round++) {
      used.push(await shapeOf(await browser.post(CHANGE_CODES, { email: OTHER_ALLOWED })));
    }
    expect(free.status).toBe(202);
    for (const response of used) expect(response).toEqual(free);
    // 許可のないアドレスは、どのコードでも、間違えたときと同じ
    const denied = await askChange(browser, [], DENIED);
    await expectError(
      await browser.post(CHECK, { ...denied, code: '123456' }),
      400,
      'code_rejected',
    );
    await expectError(
      await change(browser, account, { ...denied, code: '123456' }, DENIED),
      400,
      'code_rejected',
    );
  });

  it('使われていることは、そのアドレスのコードを入れた人にだけ伝える', async () => {
    const { sent, server, browser, account } = await setUp();
    await register(server, sent, OTHER_ALLOWED);
    const requested = await askChange(browser, sent);
    const wrong = { ...requested, code: requested.code === '000000' ? '000001' : '000000' };
    await expectError(await browser.post(CHECK, wrong), 400, 'code_rejected');
    await expectError(await browser.post(CHECK, requested), 409, 'already_registered');
    await expectError(await change(browser, account, requested), 409, 'already_registered');
    expect(await count('accounts')).toBe(2);
  });

  it('コードを送った後に許可から外れたら、断る', async () => {
    const { sent, browser, account } = await setUp();
    const requested = await askChange(browser, sent);
    browser.server.env.EMAIL_RECIPIENT_ALLOWLIST = ALLOWED;
    await expectError(await browser.post(CHECK, requested), 400, 'code_rejected');
    await expectError(await change(browser, account, requested), 400, 'code_rejected');
  });

  it('だれでも書ける API と同じ 1 日の上限に数える', async () => {
    const { browser } = await setUp({ ANONYMOUS_CODE_DAILY_LIMIT: '2' });
    expect((await browser.post(CHANGE_CODES, { email: DENIED })).status).toBe(202);
    for (const email of [DENIED, OTHER_ALLOWED]) {
      await expectError(await browser.post(CHANGE_CODES, { email }), 429, 'daily_limit_reached');
    }
  });
});

describe('重なったとき', () => {
  it('同じアカウントの 2 つの変更は、1 つだけ通る', async () => {
    const third = 'third@example.com';
    const { sent, server, browser, account } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: [ALLOWED, OTHER_ALLOWED, third].join(),
    });
    const other = await enter(server, sent);
    await sessionOf(await unlock(other, account));
    const [first, second] = [await askChange(browser, sent), await askChange(other, sent, third)];
    const statuses = await Promise.all([
      change(browser, account, first),
      change(other, account, second, third),
    ]);
    expect(statuses.filter(({ status }) => status === 204)).toHaveLength(1);
    expect(sent.filter(({ body }) => body.subject === CHANGED)).toHaveLength(1);
    const now = await emailOf(browser);
    // 遅れたほうを送り直しても、変わらない
    await change(browser, account, first);
    await change(other, account, second, third);
    expect(await emailOf(browser)).toBe(now);
  });

  it('2 人が同じアドレスに変えても、1 人だけ通る', async () => {
    const third = 'third@example.com';
    const { sent, server, browser, account } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: [ALLOWED, OTHER_ALLOWED, third].join(),
    });
    const rival = await register(server, sent, third);
    const [first, second] = [await askChange(browser, sent), await askChange(rival.browser, sent)];
    const responses = await Promise.all([
      change(browser, account, first),
      change(rival.browser, rival.account, second),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409]);
  });

  it('コードを確かめた後に、ほかの人が登録したら断る。逆なら、登録を断る', async () => {
    const { sent, server, browser, account } = await setUp();
    const requested = await askChange(browser, sent);
    expect((await browser.post(CHECK, requested)).status).toBe(204);
    const rival = new Browser(server);
    await rival.signIn(sent, OTHER_ALLOWED);
    const late = new Browser(server);
    await late.signIn(sent, OTHER_ALLOWED);
    await sessionOf(
      await rival.post('/api/registration', (await newAccount(OTHER_ALLOWED)).request),
    );
    await expectError(await change(browser, account, requested), 409, 'already_registered');
    expect(await emailOf(browser)).toBe(ALLOWED);
  });

  it('登録の途中のアドレスに変えたら、その登録は断る', async () => {
    const { sent, server, browser, account } = await setUp();
    const rival = new Browser(server);
    await rival.signIn(sent, OTHER_ALLOWED);
    expect((await change(browser, account, await askChange(browser, sent))).status).toBe(204);
    await expectError(
      await rival.post('/api/registration', (await newAccount(OTHER_ALLOWED)).request),
      409,
      'already_registered',
    );
    expect(await emailOf(browser)).toBe(OTHER_ALLOWED);
  });
});

describe('アカウントの様子による', () => {
  it('作り直しの申し込み中なら、開いた要求で取り消してから変える', async () => {
    const { sent, server, browser, account } = await setUp();
    const requested = await askChange(browser, sent);
    await requestReset(server, sent);
    expect((await change(browser, account, requested)).status).toBe(204);
    expect(await count('resets', 'cancelled_at IS NULL')).toBe(0);
  });

  it('前のアドレスのコードで入った鍵待ちは切れ、作り直しを申し込めない', async () => {
    const { sent, server, browser, account } = await setUp();
    const pending = await enter(server, sent);
    expect((await change(browser, account, await askChange(browser, sent))).status).toBe(204);
    expect(await statusOf(pending)).toBe(401);
    expect(await count('resets')).toBe(0);
  });

  it('切り離したアカウントのアドレスは変えられない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const old = await comeBack(server, sent, before.account);
    await expectError(
      await change(old, before.account, await askChange(old, sent)),
      403,
      'proof_rejected',
    );
    // いまのアカウントは変えられる。前のものは前のアドレスに残り、付け戻せる
    const { browser, account } = after;
    expect((await change(browser, account, await askChange(browser, sent))).status).toBe(204);
    const { authKey } = before.account.request;
    expect((await old.post(RESTORE, { authKey })).status).toBe(204);
    expect([await emailOf(old), await emailOf(browser)]).toEqual([ALLOWED, OTHER_ALLOWED]);
    expect(await count('accounts', 'detached_at IS NULL')).toBe(2);
  });

  it('切り離して残しているアドレスには、ほかの人が変えられない', async () => {
    const { sent, server } = await setUp();
    await env.DB.prepare('UPDATE accounts SET detached_at = ?, detached_by = ?')
      .bind(server.time, 'reset')
      .run();
    const rival = await register(server, sent, OTHER_ALLOWED);
    const requested = await askChange(rival.browser, sent, ALLOWED);
    await expectError(
      await change(rival.browser, rival.account, requested, ALLOWED),
      409,
      'already_registered',
    );
  });

  it('無効にしたアカウントでは、何もできない', async () => {
    const { sent, browser, account } = await setUp();
    const requested = await askChange(browser, sent);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1').run();
    await expectError(await change(browser, account, requested), 401, 'unauthenticated');
  });
});

describe('知らせ', () => {
  it('送れなかった知らせは、変える前のものも含めて、前のアドレスに送り直す', async () => {
    let broken = false;
    const sent = captureMail(() =>
      broken ? new Response('', { status: 500 }) : Response.json({ id: 'mail' }),
    );
    const server = new Server();
    const { browser, account } = await register(server, sent);
    const requested = await askChange(browser, sent);
    broken = true;
    await addPasskey(browser, account);
    expect((await change(browser, account, requested)).status).toBe(204);
    expect(await count('notices', 'email_ciphertext IS NOT NULL')).toBe(2);
    broken = false;
    sent.length = 0;
    server.time += 60 * MINUTE;
    await runDaily(server);
    expect(sent.map(({ to, body }) => [to, body.subject]).sort()).toEqual(
      [
        [ALLOWED, PASSKEY_ADDED],
        [ALLOWED, CHANGED],
      ].sort(),
    );
    expect(await count('notices')).toBe(0);
  });
});

// tools/deploy/config.test.ts と docs/cost.md の数
it('書く行は、申し込みで 7 行、切り替えで 11 行 (送った知らせを数える 3 行を含む)', async () => {
  const { DB, written } = meteredD1(env.DB);
  const { sent, server, browser, account } = await setUp({ DB });
  await enter(server, sent);
  await askChange(browser, sent, DENIED);
  const start = written();
  const requested = await askChange(browser, sent);
  const asked = written() - start;
  expect((await change(browser, account, requested)).status).toBe(204);
  expect([asked, written() - start - asked]).toEqual([7, 11]);
});
