// セキュリティレビューの直しを壊しにいくテスト。付け戻しを許すセッションと、だれでも書ける API の上限
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addPasskey,
  ALLOWED,
  Browser,
  captureMail,
  count,
  DENIED,
  dump,
  expectError,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
  sessionOf,
  signUnlock,
} from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import {
  AUTH_KEY,
  confirmReset,
  DAY,
  openAccount,
  remake,
  requestReset,
  RESTORE,
  runDaily,
  unlock,
} from './support/reset.ts';

const CODES = '/api/identity/email-codes';
const DEVICE_STATUS = '/api/identity/device-status';
const CHALLENGES = [`${DEVICE_STATUS}/challenges`, '/api/identity/passkeys/login/challenges'];

/** 登録済みのアカウントを、メールだけを使って作り直す */
async function remakeRegistered(server: Server, sent: ReturnType<typeof captureMail>) {
  await requestReset(server, sent);
  server.time += 7 * DAY;
  return confirmReset(server, sent);
}

describe('付け戻しは、パスキーで入ったセッションからは通らない', () => {
  /** パスキーを持つアカウントを作り直し、そのパスキーだけを持つ人が開くところまで */
  async function stolen() {
    const sent = captureMail();
    const server = new Server();
    const { browser: old, account } = await register(server, sent);
    const { authenticator } = await addPasskey(old, account);
    await remakeRegistered(server, sent);
    const { accountId, authKey } = account.request;
    const thief = new Browser(server);
    await sessionOf(await thief.logInWithPasskey(authenticator, accountId));
    await sessionOf(await thief.post(AUTH_KEY, { authKey, device: null }));
    // 1 つのアドレスに送れるのは 10 分に 3 通まで
    server.time += 10 * 60_000;
    return { sent, server, account, authenticator, thief, authKey, accountId };
  }

  it('本人のメールのセッションが開いていて、同時に送っても、本人の 1 つだけが通る', async () => {
    const { sent, server, account, thief, authKey, accountId } = await stolen();
    const owner = await openAccount(server, sent, account);
    const responses = await Promise.all([
      ...Array.from({ length: 4 }, () => thief.copy().post(RESTORE, { authKey })),
      owner.post(RESTORE, { authKey }),
      ...Array.from({ length: 4 }, () => thief.copy().post(RESTORE, { authKey })),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([
      403, 403, 403, 403, 204, 403, 403, 403, 403,
    ]);
    expect(await count('accounts', `id = '${accountId}' AND detached_at IS NULL`)).toBe(1);
  });

  it('ほかのアドレスの、自分のメールのセッションの Cookie と混ぜても通らず、何も書かない', async () => {
    const { sent, server, thief, authKey } = await stolen();
    const { browser: mine } = await register(server, sent, OTHER_ALLOWED);
    const tokens = [mine, thief].map((browser) => browser.cookies.get(SESSION_COOKIE) ?? '');
    const before = await dump();
    for (const order of [tokens, [...tokens].reverse()]) {
      const cookie = order.map((token) => `${SESSION_COOKIE}=${token}`).join('; ');
      const response = await new Browser(server).post(RESTORE, { authKey }, { Cookie: cookie });
      expect(response.status).toBe(403);
    }
    expect(await dump()).toBe(before);
  });

  it('メールのセッションが残るブラウザでパスキーで入り直すと、引き継がずに断る', async () => {
    const { sent, server, account, authenticator, authKey, accountId } = await stolen();
    const browser = await openAccount(server, sent, account);
    const emailSession = browser.copy();
    await sessionOf(await browser.logInWithPasskey(authenticator, accountId));
    await sessionOf(await browser.post(AUTH_KEY, { authKey, device: null }));
    expect(await (await browser.get(RESTORE)).json()).toEqual({ emailCodeRequired: true });
    await expectError(await browser.post(RESTORE, { authKey }), 403, 'proof_rejected');
    // 前のメールのセッションは、入り直しで終わっている
    expect((await emailSession.post(RESTORE, { authKey })).status).toBe(401);

    // 逆に、パスキーのセッションが残るブラウザでも、メールのコードで入れば戻せる
    server.time += 10 * 60_000;
    await browser.signIn(sent);
    await sessionOf(await browser.post('/api/identity/accounts/select', { accountId }));
    await sessionOf(await unlock(browser, account));
    expect((await browser.post(RESTORE, { authKey })).status).toBe(204);
  });

  it('メールで入ったときに覚えた端末でも、パスキーで入ると付け戻せない', async () => {
    const sent = captureMail();
    const server = new Server();
    // 登録で覚えた端末と、そのパスキー
    const { browser: old, account } = await register(server, sent);
    const { authenticator } = await addPasskey(old, account);
    await remakeRegistered(server, sent);
    const { accountId, authKey } = account.request;
    const thief = new Browser(server);
    const session = await sessionOf(await thief.logInWithPasskey(authenticator, accountId));
    const proof = await signUnlock(session, account, await thief.unlockChallenge());
    await sessionOf(await thief.post('/api/identity/unlock/device', proof));
    await expectError(await thief.post(RESTORE, { authKey }), 403, 'proof_rejected');
  });

  it('パスキーを消すと、そのセッションは終わる。メールのセッションには変わらない', async () => {
    const { sent, server, account, authenticator, thief, authKey } = await stolen();
    const owner = await openAccount(server, sent, account);
    const removed = await owner.post('/api/identity/passkeys/remove', {
      authKey,
      passkeyId: authenticator.id,
    });
    expect(removed.status).toBe(204);
    expect((await thief.post(RESTORE, { authKey })).status).toBe(401);
  });

  it('作り直した直後の本人は、メールのコードで入れば戻せる', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before } = await remake(server, sent);
    server.time += 10 * 60_000;
    const owner = await openAccount(server, sent, before.account);
    const { authKey } = before.account.request;
    expect((await owner.post(RESTORE, { authKey })).status).toBe(204);
  });
});

function setUp(codes: number, challenges: number) {
  const { DB, written } = meteredD1(env.DB);
  const server = new Server({
    DB,
    ANONYMOUS_CODE_DAILY_LIMIT: String(codes),
    ANONYMOUS_CHALLENGE_DAILY_LIMIT: String(challenges),
  });
  return { sent: captureMail(), server, written };
}

/** 流した文と、渡した値を控える D1 */
function logged() {
  const queries: unknown[] = [];
  const DB = {
    prepare(query: string) {
      const statement = env.DB.prepare(query);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        queries.push([query, values]);
        return bind(...values);
      };
      return statement;
    },
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  } as unknown as D1Database;
  return { DB, queries };
}

describe('だれでも書ける API の、1 日の上限', () => {
  it('達した後に DB に流す文と値は、許可の有無や前の申し込みによらず同じ', async () => {
    const { DB, queries } = logged();
    captureMail();
    const server = new Server({ DB, ANONYMOUS_CODE_DAILY_LIMIT: '1' });
    const known = new Browser(server);
    await known.requestCode(ALLOWED);
    const asked = [];
    for (const [browser, email] of [
      [new Browser(server), ALLOWED],
      [new Browser(server), DENIED],
      [known, ALLOWED],
      [known, DENIED],
    ] as const) {
      queries.length = 0;
      expect((await browser.post(CODES, { email })).status).toBe(429);
      asked.push(structuredClone(queries));
    }
    expect(asked[0]).toHaveLength(1);
    for (const one of asked) expect(one).toEqual(asked[0]);
  });

  it('3 つの API に同時に送っても、数は上限で止まり、断った分は 1 行も書かない', async () => {
    const one = setUp(100, 100);
    // 区切りごとの行を作っておく
    await new Browser(one.server).post(CODES, { email: DENIED });
    await new Browser(one.server).post(CHALLENGES[0] ?? '');
    const codeStart = one.written();
    await new Browser(one.server).post(CODES, { email: 'a@example.com' });
    const perCode = one.written() - codeStart;
    await new Browser(one.server).post(CHALLENGES[0] ?? '');
    const perChallenge = one.written() - codeStart - perCode;

    const { server, written } = setUp(4, 4);
    const start = written();
    const before = await count('challenges');
    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        i % 3 === 2
          ? new Browser(server).post(CODES, { email: `b${String(i)}@example.com` })
          : new Browser(server).post(CHALLENGES[i % 3] ?? ''),
      ),
    );
    // 前の組で 2 回ずつ数えたので、残りは 2 回ずつ
    expect(responses.filter(({ ok }) => ok)).toHaveLength(4);
    expect((await count('challenges')) - before).toBe(2);
    expect(written() - start).toBe(2 * perCode + 2 * perChallenge);
  });

  it('日付の境目は UTC の 0 時。時刻が前に戻っても、前の日の数は使い切ったまま', async () => {
    const { server } = setUp(1, 1);
    const midnight = Date.UTC(2026, 11, 27);
    const post = async () => [
      (await new Browser(server).post(CODES, { email: DENIED })).status,
      (await new Browser(server).post(CHALLENGES[0] ?? '')).status,
    ];
    server.time = midnight - 2;
    expect(await post()).toEqual([202, 200]);
    // 日が変わる直前の片付けは、その日の数を消さない
    await runDaily(server, midnight - 1);
    server.time = midnight - 1;
    expect(await post()).toEqual([429, 429]);
    server.time = midnight;
    expect(await post()).toEqual([202, 200]);
    server.time = midnight - 1;
    expect(await post()).toEqual([429, 429]);
    server.time = midnight;
    expect(await post()).toEqual([429, 429]);
  });
});

describe('1 回で書く行は、片付けまで入れて 20 行・3 行まで', () => {
  const NIGHT = Date.UTC(2026, 11, 26, 23, 59);

  /**
   * 区切りごとの行を先に作り、続く要求が増やした行を、片付けまで数える。
   * 同じ区切りの行は前の組のテストの分と分けるため、毎回空の DB で始める (setup.ts)。
   */
  async function cost(
    start: number,
    act: (server: Server) => Promise<void>,
  ): Promise<(written: number) => number> {
    const { server, written } = setUp(100, 100);
    server.time = start;
    await new Browser(server).post(CODES, { email: DENIED });
    await new Browser(server).post(CHALLENGES[0] ?? '');
    const from = written();
    await act(server);
    await runDaily(server, start + 70 * DAY);
    const total = written() - from;
    return (baseline) => total - baseline;
  }

  /** 何も要求しないときの、片付けだけで書く行 */
  async function baseline(start: number): Promise<number> {
    const of = await cost(start, () => Promise.resolve());
    const rows = of(0);
    for (const table of ['email_sends', 'email_codes', 'challenges']) {
      expect(await count(table)).toBe(0);
    }
    return rows;
  }

  /** コードを申し込み、`later` だけ後に、上限を超えるまで間違える */
  const guess = (later: number) => async (server: Server) => {
    const browser = new Browser(server);
    const requestId = await browser.requestCode('target@example.com');
    server.time += later;
    await Promise.all(Array.from({ length: 12 }, () => browser.copy().verify(requestId, '000000')));
  };

  it.each([
    ['日の途中', Date.UTC(2026, 11, 26, 3)],
    ['月の終わりの日の途中', Date.UTC(2026, 11, 31, 3)],
  ])('%s: 間違いを同時に送っても 19 行まで', async (_name, start) => {
    const empty = await baseline(start);
    const of = await cost(start, guess(1000));
    expect(of(empty)).toBeLessThanOrEqual(19);
  });

  it('同じブラウザから送り直して、そのたびに間違えても、1 回あたり 19 行まで', async () => {
    const start = Date.UTC(2026, 11, 26, 3);
    const empty = await baseline(start);
    const of = await cost(start, async (server) => {
      const browser = new Browser(server);
      for (const email of ['first@example.com', 'second@example.com']) {
        const requestId = await browser.requestCode(email);
        for (let attempt = 0; attempt < 7; attempt++) await browser.verify(requestId, '000000');
      }
    });
    expect(of(empty)).toBeLessThanOrEqual(2 * 19);
  });

  it('日が変わってから間違えると、数える行が 1 つ増えて 20 行まで', async () => {
    const empty = await baseline(NIGHT);
    const of = await cost(NIGHT, guess(2 * 60_000));
    expect(of(empty)).toBeLessThanOrEqual(20);
  });

  it('使い捨ての値は、使おうとして失敗しても、同時に何度使っても 3 行まで', async () => {
    const empty = await baseline(NIGHT);
    const of = await cost(NIGHT, async (server) => {
      const challenge = await new Browser(server).statusChallenge();
      const body = {
        accountId: crypto.randomUUID(),
        deviceId: crypto.randomUUID(),
        challenge,
        signature: 'A'.repeat(86),
      };
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => new Browser(server).post(DEVICE_STATUS, body)),
      );
      expect(responses.map(({ status }) => status)).toEqual(Array(6).fill(403));
    });
    expect(of(empty)).toBeLessThanOrEqual(3);
  });
});
