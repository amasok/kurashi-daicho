// ログインした後の、小さな書き込みの 1 日の上限と、書く行の数 (docs/cost.md)
import { generateRecoveryKey, wrappingKeyFromRecoveryKey, wrapSecret } from '@torisetsu/crypto';
import { OWN_WRITES_PER_DAY, PENDING_WRITES } from '@torisetsu/domain/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { newToken, TOKENS } from './support/agent.ts';
import {
  type Account,
  addPasskey,
  base64Url,
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  newDevice,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
} from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import { ACCOUNTS, DAY, enter, remake, runDaily, SELECT, unlock } from './support/reset.ts';

const RECOVERY_KEY = '/api/identity/recovery-key';
const END_OTHERS = '/api/identity/sessions/end-others';
const REMOVE_DEVICE = '/api/identity/devices/remove';
const REMOVE_PASSKEY = '/api/identity/passkeys/remove';
const PASSKEY_CHALLENGES = '/api/identity/passkeys/challenges';
const UNLOCK_CHALLENGES = '/api/identity/unlock/challenges';
/** 片付けのたびに、R2 の見回りが書く行 */
const AUDIT = 2;

async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const { DB, written } = meteredD1(env.DB);
  const sent = captureMail();
  const server = new Server({ DB, ...overrides });
  const mine = await register(server, sent);
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = written();
    await action();
    return written() - before;
  };
  return { sent, server, rowsOf, ...mine };
}

async function replace(browser: Browser, account: Account, version: number) {
  const { accountId, authKey } = account.request;
  const wrap = await wrapSecret(
    await wrappingKeyFromRecoveryKey(generateRecoveryKey()),
    { account: accountId, target: accountId, version: version + 1 },
    account.accountKey,
  );
  return browser.post(RECOVERY_KEY, { authKey, version, wrap: base64Url(wrap) });
}

/** 断り、1 行も書かず、1 通も送らない */
async function expectNothingWritten(
  { sent, rowsOf }: Pick<Awaited<ReturnType<typeof setUp>>, 'sent' | 'rowsOf'>,
  action: () => Promise<Response>,
  [status, error]: [number, string] = [429, 'daily_limit_reached'],
) {
  const [before, mails] = [await dump(), sent.length];
  const rows = await rowsOf(async () => {
    await expectError(await action(), status, error);
  });
  expect([rows, await dump(), sent.length]).toEqual([0, before, mails]);
}

describe('復旧キーの作り直し', () => {
  it('何度作り直しても、1 回に書く行は増えない。1 日の数に達したら断り、次の日にはまたできる', async () => {
    const at = await setUp();
    const { server, rowsOf, browser, account } = at;
    const perDay = OWN_WRITES_PER_DAY['recovery-key'];
    const rows: number[] = [];
    let version = 1;
    for (let day = 0; day < 4; day += 1) {
      for (let index = 0; index < perDay; index += 1) {
        rows.push(
          await rowsOf(async () => {
            expect((await replace(browser, account, version)).status).toBe(204);
          }),
        );
        version += 1;
      }
      await expectNothingWritten(at, () => replace(browser, account, version));
      server.time += DAY;
    }
    // 数える・知らせを書いて消す・足す・前の版を消す、の 5 行と、送った知らせを数える 3 行
    expect(Math.max(...rows)).toBe(8);
    expect(rows.slice(-perDay)).toEqual(rows.slice(0, perDay));
    expect(await count('recovery_keys', 'wrap IS NOT NULL')).toBe(1);
  });

  it('達していても、合わない版と違う authKey は、いつもの断り方をする', async () => {
    const at = await setUp({ KEY_CHANGE_DAILY_LIMIT: '1' });
    const { browser, account } = at;
    expect((await replace(browser, account, 1)).status).toBe(204);
    const refused: [number, string] = [403, 'proof_rejected'];
    await expectNothingWritten(at, () => replace(browser, account, 1), refused);
    const stranger = { ...account, request: { ...account.request, authKey: 'A'.repeat(43) } };
    await expectNothingWritten(at, () => replace(browser, stranger, 2), refused);
  });

  it('同時に送っても、アプリ全体の数を超えない', async () => {
    const { sent, server, browser, account } = await setUp({ KEY_CHANGE_DAILY_LIMIT: '3' });
    const other = await register(server, sent, OTHER_ALLOWED);
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        (index % 2 === 0 ? browser : other.browser).post(PASSKEY_CHALLENGES),
      ),
    );
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(3);
    await expectError(await replace(browser, account, 1), 429, 'daily_limit_reached');
  });
});

describe('パスキーを足し始める', () => {
  it('1 人の数に達したら断る。ほかの人は足せて、復旧キーも作り直せる', async () => {
    const at = await setUp();
    const { sent, server, browser, account } = at;
    for (let index = 0; index < OWN_WRITES_PER_DAY['passkey-challenge']; index += 1) {
      await browser.passkeyChallenge();
    }
    await expectNothingWritten(at, () => browser.post(PASSKEY_CHALLENGES));
    expect((await replace(browser, account, 1)).status).toBe(204);
    const other = await register(server, sent, OTHER_ALLOWED);
    await addPasskey(other.browser, other.account);
    server.time += DAY;
    await browser.passkeyChallenge();
  });

  // tools/deploy/config.test.ts と docs/cost.md の数。送った知らせを数える分は、別に見込む
  it('足して消して片付けるまで、11 行', async () => {
    const { server, rowsOf, browser, account } = await setUp();
    const { authKey } = account.request;
    const rows = await rowsOf(async () => {
      const { authenticator } = await addPasskey(browser, account);
      const passkeyId = authenticator.id;
      expect((await browser.post(REMOVE_PASSKEY, { authKey, passkeyId })).status).toBe(204);
    });
    expect(rows - 2 * 3).toBe(10);
    // 鍵を足した数の 1 行と、知らせの数の行 (日と宛先) と、登録のときのコードの行
    await env.DB.prepare("DELETE FROM email_sends WHERE scope NOT LIKE 'key-change:%'").run();
    await env.DB.batch(
      ['sessions', 'email_codes'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
    expect(await rowsOf(() => runDaily(server, server.time + 2 * DAY))).toBe(1 + AUDIT);
  });
});

describe('パスキーで入る', () => {
  it('1 日の数に達したら断る。ほかの人は入れ、本人もメールのコードで入れて、次の日にはまた入れる', async () => {
    const at = await setUp();
    const { sent, server, browser, account } = at;
    const { authenticator } = await addPasskey(browser, account);
    const { accountId } = account.request;
    const logIn = () => new Browser(server).logInWithPasskey(authenticator, accountId);
    for (let index = 0; index < OWN_WRITES_PER_DAY['passkey-login']; index += 1) {
      expect((await logIn()).status).toBe(200);
    }
    await expectError(await logIn(), 429, 'daily_limit_reached');
    expect(await count('sessions', 'passkey_id IS NOT NULL')).toBe(
      OWN_WRITES_PER_DAY['passkey-login'],
    );
    const other = await register(server, sent, OTHER_ALLOWED);
    const theirs = await addPasskey(other.browser, other.account);
    const entered = await new Browser(server).logInWithPasskey(
      theirs.authenticator,
      other.account.request.accountId,
    );
    expect(entered.status).toBe(200);
    await sessionOf(await unlock(await enter(server, sent), account));
    server.time += DAY;
    expect((await logIn()).status).toBe(200);
  });

  // 使い捨ての値の 3 行と、知らせを送った数は、別に見込む
  it('新しい端末を覚えて開き、その端末を外して、片付けるまで、1 回 16 行まで', async () => {
    const { server, rowsOf, browser, account } = await setUp({ EMAIL_NOTICE_DAILY_LIMIT: '1' });
    const { authenticator } = await addPasskey(browser, account);
    const { accountId, authKey } = account.request;
    const times = 5;
    const rows = await rowsOf(async () => {
      for (let index = 0; index < times; index += 1) {
        const entered = new Browser(server);
        await entered.logInWithPasskey(authenticator, accountId);
        const device = (await newDevice()).request;
        const path = '/api/identity/unlock/auth-key';
        await sessionOf(await entered.post(path, { authKey, device }));
        const removed = await browser.post(REMOVE_DEVICE, { authKey, deviceId: device.id });
        expect(removed.status).toBe(204);
      }
    });
    const waiting = await count('notices');
    expect(waiting).toBe(2 * times);
    // 後で、2 つの知らせを 1 行ずつ消す。セッションは、端末と一緒に消えている
    expect(rows / times - 3 + 2).toBeLessThanOrEqual(16);
  });
});

describe('鍵を開く前', () => {
  const most = Math.floor(PENDING_WRITES.limit / PENDING_WRITES['unlock-challenge']);

  it('コードで入ったら、セッションごとに数える。達しても、復旧キーでは開け、入り直せば署名でも開ける', async () => {
    const at = await setUp();
    const { sent, server, rowsOf, account } = at;
    const greedy = await enter(server, sent);
    const rows = await rowsOf(async () => {
      for (let index = 0; index < most; index += 1) {
        const challenge = await greedy.unlockChallenge();
        // 使っても、数は戻らない
        const proof = {
          deviceId: account.request.device?.id,
          challenge,
          signature: 'A'.repeat(86),
        };
        await expectError(
          await greedy.post('/api/identity/unlock/device', proof),
          403,
          'proof_rejected',
        );
      }
    });
    expect(rows).toBe(PENDING_WRITES.limit);
    await expectNothingWritten(at, () => greedy.post(UNLOCK_CHALLENGES));
    // メールだけを読める人が使い切っても、本人は、自分のセッションから開ける
    const own = await enter(server, sent);
    await own.unlockChallenge();
    await sessionOf(await unlock(greedy, account));
  });

  it('パスキーで入ったら、アカウントごとに数える。コードで入った分とは別', async () => {
    const at = await setUp();
    const { sent, server, browser, account } = at;
    const { authenticator } = await addPasskey(browser, account);
    const logIn = async () => {
      const entered = new Browser(server);
      const { accountId } = account.request;
      expect((await entered.logInWithPasskey(authenticator, accountId)).status).toBe(200);
      return entered;
    };
    for (let index = 0; index < most; index += 1) await (await logIn()).unlockChallenge();
    const late = await logIn();
    await expectNothingWritten(at, () => late.post(UNLOCK_CHALLENGES));
    await (await enter(server, sent)).unlockChallenge();
    server.time += DAY;
    await (await logIn()).unlockChallenge();
  });

  it('開く相手は、変わらなければ書かず、行き来を繰り返したら断る', async () => {
    const { DB, written } = meteredD1(env.DB);
    const sent = captureMail();
    const server = new Server({ DB });
    const { before, after } = await remake(server, sent);
    const ids = [before, { account: after.account }].map(
      ({ account }) => account.request.accountId,
    );
    server.time += 10 * 60_000;
    const browser = await enter(server, sent);
    const start = written();
    const select = (accountId?: string) => browser.post(SELECT, { accountId });
    expect((await select(ids[1])).status).toBe(200);
    expect(written()).toBe(start);
    const times = Math.floor(PENDING_WRITES.limit / PENDING_WRITES['select-account']);
    for (let index = 0; index < times; index += 1) await sessionOf(await select(ids[index % 2]));
    const spent = written();
    expect(spent - start).toBeLessThanOrEqual(PENDING_WRITES.limit);
    await expectError(await select(ids[times % 2]), 403, 'forbidden');
    expect((await select(ids[(times + 1) % 2])).status).toBe(200);
    expect(written()).toBe(spent);
    expect((await browser.get(ACCOUNTS)).status).toBe(200);
  });
});

describe('ほかをすべてログアウトする', () => {
  it('終える相手がいなければ、成功にして、1 行も書かず、知らせない', async () => {
    const { sent, rowsOf, browser, account } = await setUp();
    const { authKey } = account.request;
    const [before, mails] = [await dump(), sent.length];
    const rows = await rowsOf(async () => {
      expect((await browser.post(END_OTHERS, { authKey })).status).toBe(204);
    });
    expect([rows, await dump(), sent.length]).toEqual([0, before, mails]);
    const wrong = await browser.post(END_OTHERS, { authKey: 'A'.repeat(43) });
    await expectError(wrong, 403, 'proof_rejected');
  });

  it('エージェントだけがつながっていても、止めて知らせる', async () => {
    const { sent, browser, account } = await setUp();
    expect((await browser.post(TOKENS, (await newToken(account)).body)).status).toBe(204);
    const { authKey } = account.request;
    expect((await browser.post(END_OTHERS, { authKey })).status).toBe(204);
    expect(await count('agent_tokens', 'stopped_at IS NOT NULL')).toBe(1);
    expect(sent.at(-1)?.body.subject).toBe('くらし台帳のほかの端末をログアウトしました');
  });

  it('期限の切れたエージェントだけなら、書かない', async () => {
    const { rowsOf, browser, account } = await setUp();
    expect((await browser.post(TOKENS, (await newToken(account)).body)).status).toBe(204);
    await env.DB.prepare('UPDATE agent_tokens SET expires_at = 1').run();
    const { authKey } = account.request;
    expect(await rowsOf(() => browser.post(END_OTHERS, { authKey }))).toBe(0);
  });

  it('1 日の数に達したら断る。ほかの人の数には入らない', async () => {
    const at = await setUp();
    const { sent, server, browser, account } = at;
    const { authenticator } = await addPasskey(browser, account);
    const { accountId, authKey } = account.request;
    const logIn = () => new Browser(server).logInWithPasskey(authenticator, accountId);
    for (let index = 0; index < OWN_WRITES_PER_DAY['end-others']; index += 1) {
      await logIn();
      expect((await browser.post(END_OTHERS, { authKey })).status).toBe(204);
    }
    await logIn();
    await expectNothingWritten(at, () => browser.post(END_OTHERS, { authKey }));
    const other = await register(server, sent, OTHER_ALLOWED);
    await enter(server, sent, OTHER_ALLOWED);
    const body = { authKey: other.account.request.authKey };
    expect((await other.browser.post(END_OTHERS, body)).status).toBe(204);
    server.time += DAY;
    await logIn();
    expect((await browser.post(END_OTHERS, { authKey })).status).toBe(204);
  });
});
