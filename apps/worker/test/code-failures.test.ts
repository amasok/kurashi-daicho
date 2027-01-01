// コードの間違いが続いたことを、運営者にメールで知らせる (docs/stage-2.md の「メールのコード」)
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { runDailyCleanUp } from '../src/app/daily.ts';
import {
  addPasskey,
  ALLOWED,
  Browser,
  captureMail,
  count,
  DENIED,
  ORIGIN,
  OTHER_ALLOWED,
  register,
  Server,
} from './support/client.ts';
import { askChange, change, CHECK } from './support/email-change.ts';
import { meteredD1 } from './support/metered.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SUBJECT = 'くらし台帳で、確認コードの間違いが続いています';
const WRONG = '000000';

type Sent = ReturnType<typeof captureMail>;
const alarms = (sent: Sent) => sent.filter(({ body }) => body.subject === SUBJECT);
const mark = () => count('email_sends', "scope = 'code-failures'");

/** 運営者は ALLOWED の 1 人。本番と同じ数の知らせを送れる */
async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  const server = new Server({
    EMAIL_RECIPIENT_ALLOWLIST: ALLOWED,
    EMAIL_NOTICE_DAILY_LIMIT: '8',
    EMAIL_NOTICE_MONTHLY_LIMIT: '240',
    ...overrides,
  });
  const operator = await register(server, sent);
  return { sent, server, operator };
}

/** 新しいコードを申し込みながら、times 回間違える。届いたコードと同じ値は使わない */
async function fail(server: Server, sent: Sent, email: string, times: number) {
  for (let left = times; left > 0; left -= 5) {
    server.time += 10 * MINUTE;
    const before = sent.length;
    const browser = new Browser(server);
    const requestId = await browser.requestCode(email);
    const code = sent.length > before ? sent.at(-1)?.code : undefined;
    for (let time = 0; time < Math.min(left, 5); time++) {
      const response = await browser.verify(requestId, code === WRONG ? '000001' : WRONG);
      expect(response.status).toBe(400);
    }
  }
}
/** 別々のアドレスで、合わせて people × 5 回 */
async function failByMany(server: Server, sent: Sent, people: number, from = 0) {
  for (let index = from; index < from + people; index++) {
    await fail(server, sent, `stranger${String(index)}@example.com`, 5);
  }
}

describe('知らせるとき', () => {
  it.each([ALLOWED, DENIED])(
    '1 つのアドレスで 10 回に達したときに、1 度だけ運営者に送る (%s)',
    async (email) => {
      const { sent, server } = await setUp();
      await fail(server, sent, email, 9);
      expect(alarms(sent)).toEqual([]);
      await fail(server, sent, email, 1);
      expect(alarms(sent).map(({ to }) => to)).toEqual([ALLOWED]);
      await fail(server, sent, email, 10);
      await failByMany(server, sent, 4);
      expect(alarms(sent)).toHaveLength(1);
    },
  );

  it('アプリ全体で 30 回に達したときに、1 度だけ送る', async () => {
    const { sent, server } = await setUp();
    await failByMany(server, sent, 5);
    await fail(server, sent, DENIED, 4);
    expect(alarms(sent)).toEqual([]);
    await fail(server, sent, OTHER_ALLOWED, 1);
    expect(alarms(sent)).toHaveLength(1);
    await failByMany(server, sent, 3, 10);
    await fail(server, sent, ALLOWED, 10);
    expect(alarms(sent)).toHaveLength(1);
  });

  it('日をまたぐと数え直し、次の日にはまた送る', async () => {
    const { sent, server } = await setUp();
    await fail(server, sent, DENIED, 9);
    server.time += DAY;
    await fail(server, sent, DENIED, 9);
    expect(alarms(sent)).toEqual([]);
    await fail(server, sent, DENIED, 1);
    expect(alarms(sent)).toHaveLength(1);
    server.time += DAY;
    await fail(server, sent, DENIED, 10);
    expect(alarms(sent)).toHaveLength(2);
  });

  it('並行して間違えても、1 通だけ', async () => {
    const { sent, server } = await setUp();
    const attempts = [];
    for (let index = 0; index < 8; index++) {
      const browser = new Browser(server);
      const requestId = await browser.requestCode(`stranger${String(index % 4)}@example.com`);
      for (let time = 0; time < 5; time++) {
        attempts.push(() => browser.copy().verify(requestId, WRONG));
      }
    }
    await Promise.all(attempts.map((attempt) => attempt()));
    expect(alarms(sent)).toHaveLength(1);
  });

  it('使えないコードを試しても、正しいコードで入っても、数えない', async () => {
    const { sent, server } = await setUp();
    await fail(server, sent, ALLOWED, 9);
    server.time += 10 * MINUTE;
    const browser = new Browser(server);
    await browser.signIn(sent);
    for (let time = 0; time < 5; time++) await browser.verify(crypto.randomUUID(), WRONG);
    expect([alarms(sent), await mark()]).toEqual([[], 0]);
  });

  it('メールアドレスの変更のコードの間違いも、合わせて数える', async () => {
    const { sent, server, operator } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    await fail(server, sent, OTHER_ALLOWED, 8);
    server.time += 10 * MINUTE;
    const { requestId, code } = await askChange(operator.browser, sent);
    const wrong = { requestId, code: code === WRONG ? '000001' : WRONG };
    expect((await operator.browser.post(CHECK, wrong)).status).toBe(400);
    expect(alarms(sent)).toEqual([]);
    expect((await change(operator.browser, operator.account, wrong)).status).toBe(400);
    expect(alarms(sent).map(({ to }) => to)).toEqual([ALLOWED]);
  });
});

describe('宛先', () => {
  it('運営者が登録していないか、止められていれば、だれにも送らない', async () => {
    const { sent, server } = await setUp({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED });
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1').run();
    await fail(server, sent, DENIED, 10);
    expect([alarms(sent), await mark()]).toEqual([[], 1]);

    Object.assign(server.env, { EMAIL_RECIPIENT_ALLOWLIST: '' });
    await env.DB.prepare('UPDATE accounts SET disabled_at = NULL').run();
    server.time += DAY;
    await fail(server, sent, DENIED, 10);
    expect(alarms(sent)).toEqual([]);
  });

  it('運営者が何人いても、先に登録した 1 人にだけ送る', async () => {
    const { sent, server } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${OTHER_ALLOWED},${ALLOWED}`,
    });
    server.time += MINUTE;
    await register(server, sent, OTHER_ALLOWED);
    await fail(server, sent, OTHER_ALLOWED, 10);
    expect(alarms(sent).map(({ to }) => to)).toEqual([ALLOWED]);
  });
});

it('文面に、狙われたアドレスも回数の内訳も入れない', async () => {
  const { sent, server } = await setUp();
  await fail(server, sent, DENIED, 10);
  const { body } = alarms(sent)[0] ?? {};
  expect(JSON.stringify(body)).not.toMatch(/stranger|10 回|30 回|https?:/);
  expect(body?.text).toMatchInlineSnapshot(`
    "ログインなどに使う確認コードの間違いが続いています。だれかが、コードを当てようとしているおそれがあります。
    間違いは、回数で止めています。1 つのコードで 5 回か、1 つのメールアドレスで 1 日に 20 回間違えると、その後は正しいコードでも入れません。

    日時: 2026年12月26日 12:20 (日本時間)

    自分や家族が間違えたのでなければ、次のことをしてください。
    1. アプリの設定の「ログインと鍵」で、知らないパスキーと端末がないかを見る。あれば消す
    2. 家族にも、同じ画面を見てもらう
    3. 知らないものがあり、入られたおそれがあるときだけ、docs/release.md の「アカウントを無効にする」の手順で、そのアカウントを止める
    4. 何日も続き、ログインをすべて止めたいときは、docs/release.md のスイッチの一覧にある「ログイン」を切にする。その間は、だれもアプリのサーバーにつながらない

    間違いが続いているだけなら、アカウントを無効にしないでください。間違えられた人が使えなくなるだけで、止まりません。

    この知らせは、1 日に 1 通までです。"
  `);
});

describe('外から分からないこと', () => {
  const verify = async (server: Server, browser: Browser, requestId: string) => {
    const context = createExecutionContext();
    const response = await createApp(() => server.time).request(
      `${ORIGIN}/api/identity/email-codes/verify`,
      {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: [...browser.cookies].map((pair) => pair.join('=')).join('; '),
        },
        body: JSON.stringify({ requestId, code: WRONG }),
      },
      server.env,
      context,
    );
    return { context, response };
  };

  it('応答は、知らせを送るときも送らないときも同じで、応答を返すまで送信も宛先探しも始めない', async () => {
    const statements: string[] = [];
    const DB = new Proxy(env.DB, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          statements.push(name === 'prepare' ? String(args[0]) : String(name));
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const { sent, server } = await setUp({ DB });
    await fail(server, sent, DENIED, 8);
    server.time += 10 * MINUTE;
    const browser = new Browser(server);
    const requestId = await browser.requestCode(DENIED);

    const seen = [];
    for (let attempt = 9; attempt <= 11; attempt++) {
      statements.length = 0;
      const { context, response } = await verify(server, browser, requestId);
      const before = [...statements];
      const mails = alarms(sent).length;
      const body = await response.text();
      seen.push({ status: response.status, headers: [...response.headers], body, before });
      await waitOnExecutionContext(context);
      expect([attempt, mails, alarms(sent).length]).toEqual([
        attempt,
        attempt > 10 ? 1 : 0,
        attempt >= 10 ? 1 : 0,
      ]);
    }
    expect(seen[0]?.status).toBe(400);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it('送れなくても応答は同じで、決まった文だけをログに出し、その日は送り直さない', async () => {
    const sent = captureMail();
    const server = new Server({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED });
    await register(server, sent);
    await fail(server, sent, DENIED, 9);
    const refused = captureMail(() => Response.json({}, { status: 429 }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await fail(server, refused, DENIED, 2);
    expect(alarms(refused)).toHaveLength(1);
    expect(log.mock.calls).toEqual([['mail_failed']]);
    expect(await count('notices')).toBe(0);
  });
});

describe('枠', () => {
  it('運営者の鍵の変更の知らせの数 (1 日 3 通) を使わない', async () => {
    const { sent, server, operator } = await setUp();
    await fail(server, sent, DENIED, 10);
    for (let index = 0; index < 4; index++) await addPasskey(operator.browser, operator.account);
    const added = sent.filter(({ body }) => body.subject === 'くらし台帳にパスキーを追加しました');
    expect([alarms(sent).length, added.length]).toEqual([1, 3]);
  });

  it('ほかの知らせの分を使い切っていたら送らず、大事な知らせの分は残す', async () => {
    const { sent, server, operator } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    const day = `day:${new Date(server.time).toISOString().slice(0, 10)}`;
    await env.DB.prepare("INSERT OR REPLACE INTO email_sends VALUES ('notice', ?, 4, 0, ?)")
      .bind(day, server.time + DAY)
      .run();
    await fail(server, sent, DENIED, 10);
    expect([alarms(sent), await mark()]).toEqual([[], 1]);
    const requested = await askChange(operator.browser, sent);
    expect((await change(operator.browser, operator.account, requested)).status).toBe(204);
    expect(sent.at(-1)?.body.subject).toBe('くらし台帳のメールアドレスを変えました');
  });
});

it('D1 に書く行は、達した 1 回だけ増え、それを 1 日 1 回の片付けで消す', async () => {
  const { DB, written } = meteredD1(env.DB);
  const { sent, server } = await setUp({ DB });
  await fail(server, sent, DENIED, 7);
  server.time += 10 * MINUTE;
  const browser = new Browser(server);
  const requestId = await browser.requestCode(DENIED);
  const rows = [];
  for (let attempt = 8; attempt <= 11; attempt++) {
    const before = written();
    await browser.verify(requestId, WRONG);
    rows.push(written() - before);
  }
  // 間違いの 2 行に、印の 1 行と、送った数の 3 行 (知らせの枠に入れてある)
  expect(rows).toEqual([2, 2, 2 + 1 + 3, 2]);
  await runDailyCleanUp(server.env, server.time + 2 * DAY);
  expect(await mark()).toBe(0);
});
