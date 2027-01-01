// コードの間違いの知らせを、壊しにいく側から確かめる (code-failures.test.ts の続き)
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { runDailyCleanUp } from '../src/app/daily.ts';
import {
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
import { askChange, change, CHECK, withdraw } from './support/email-change.ts';
import { meteredD1 } from './support/metered.ts';
import { remake } from './support/reset.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SUBJECT = 'くらし台帳で、確認コードの間違いが続いています';
const VERIFY = '/api/identity/email-codes/verify';
const WRONG = '000000';
const wrongFor = (code: string | undefined) => (code === WRONG ? '000001' : WRONG);

type Sent = ReturnType<typeof captureMail>;
const alarms = (sent: Sent) => sent.filter(({ body }) => body.subject === SUBJECT);
const alarmTo = (sent: Sent) => alarms(sent).map(({ to }) => to);
const mark = () => count('email_sends', "scope = 'code-failures'");
const failuresOf = async () =>
  (await env.DB.prepare('SELECT sum(failures) AS n FROM email_sends').first<{ n: number }>())?.n;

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

/** コードを 1 つ申し込み、届いていれば、そのコードも返す */
async function ask(server: Server, sent: Sent, email: string) {
  const before = sent.length;
  const browser = new Browser(server);
  const requestId = await browser.requestCode(email);
  return { browser, requestId, code: sent.length > before ? sent.at(-1)?.code : undefined };
}

async function fail(server: Server, sent: Sent, email: string, times: number) {
  for (let left = times; left > 0; left -= 5) {
    server.time += 10 * MINUTE;
    const { browser, requestId, code } = await ask(server, sent, email);
    for (let time = 0; time < Math.min(left, 5); time++) {
      expect((await browser.verify(requestId, wrongFor(code))).status).toBe(400);
    }
  }
}

/** まだ間違えていないコードを申し込み、並行して間違える要求を、コードごとに 5 つ返す */
async function prepared(server: Server, sent: Sent, emails: readonly string[]) {
  const attempts: (() => Promise<Response>)[] = [];
  for (const email of emails) {
    const { browser, requestId, code } = await ask(server, sent, email);
    for (let time = 0; time < 5; time++) {
      attempts.push(() => browser.copy().verify(requestId, wrongFor(code)));
    }
  }
  return attempts;
}
const together = async (attempts: (() => Promise<Response>)[]) =>
  (await Promise.all(attempts.map((attempt) => attempt()))).map(({ status }) => status);

/** 応答を返した時点で止めて、後の処理を待つ前に、時計や DB を変えられるようにする */
async function verifyHeld(server: Server, browser: Browser, path: string, body: unknown) {
  const context = createExecutionContext();
  const response = await createApp(() => server.time).request(
    `${ORIGIN}${path}`,
    {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: [...browser.cookies].map((pair) => pair.join('=')).join('; '),
      },
      body: JSON.stringify(body),
    },
    server.env,
    context,
  );
  return { response, finish: () => waitOnExecutionContext(context) };
}

describe('並行して達する', () => {
  it('1 つのアドレスの 10 回と、全体の 30 回に同時に達しても、1 通', async () => {
    const { sent, server } = await setUp();
    // 全体 24 回 (どのアドレスも 9 回以下) まで進め、残りをまとめて出す
    for (const [index, times] of [9, 5, 5, 5].entries()) {
      await fail(server, sent, `stranger${String(index)}@example.com`, times);
    }
    expect([alarms(sent), await mark()]).toEqual([[], 0]);
    server.time += 10 * MINUTE;
    const attempts = await prepared(server, sent, [
      'stranger0@example.com',
      'stranger4@example.com',
      'stranger4@example.com',
      'stranger5@example.com',
    ]);
    expect(new Set(await together(attempts))).toEqual(new Set([400]));
    expect([alarmTo(sent), await mark()]).toEqual([[ALLOWED], 1]);
  });

  it('ログインのコードと、変更のコードの確かめと変更を混ぜて並行しても、1 通', async () => {
    const { sent, server, operator } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    server.time += 10 * MINUTE;
    const login = await prepared(server, sent, [OTHER_ALLOWED]);
    const requested = await askChange(operator.browser, sent);
    const wrong = { requestId: requested.requestId, code: wrongFor(requested.code) };
    const changes = [0, 1, 2, 3, 4].map((index) =>
      index % 2 === 0
        ? () => operator.browser.copy().post(CHECK, wrong)
        : () => change(operator.browser.copy(), operator.account, wrong),
    );
    const mixed = login.flatMap((attempt, index) => [attempt, ...changes.slice(index, index + 1)]);
    expect(new Set(await together(mixed))).toEqual(new Set([400]));
    expect([alarmTo(sent), await failuresOf()]).toEqual([[ALLOWED], 10]);
  });

  it('変更のコードの間違いでも、応答を返すまで送らず、応答は同じ', async () => {
    const { sent, server, operator } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    await fail(server, sent, OTHER_ALLOWED, 8);
    server.time += 10 * MINUTE;
    const requested = await askChange(operator.browser, sent);
    const wrong = { requestId: requested.requestId, code: wrongFor(requested.code) };
    const seen = [];
    for (let attempt = 9; attempt <= 11; attempt++) {
      const held = await verifyHeld(server, operator.browser, CHECK, wrong);
      const mails = alarms(sent).length;
      seen.push([held.response.status, [...held.response.headers], await held.response.text()]);
      await held.finish();
      expect([mails, alarms(sent).length]).toEqual([attempt > 10 ? 1 : 0, attempt >= 10 ? 1 : 0]);
    }
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });
});

describe('日の境目', () => {
  const midnight = Date.UTC(2026, 11, 27);

  it('前の日の最後と次の日の最初に分けて並行しても、日ごとに数えて 1 通ずつ', async () => {
    const { sent, server } = await setUp();
    server.time = midnight - 1;
    await together(await prepared(server, sent, [DENIED, DENIED]));
    expect(alarms(sent)).toHaveLength(1);
    server.time = midnight;
    const next = await prepared(server, sent, [DENIED]);
    await together(next);
    // 次の日は 5 回だけ。前の日の 10 回は数えない
    expect([alarms(sent).length, await mark()]).toEqual([1, 1]);
    server.time += 10 * MINUTE;
    await together(await prepared(server, sent, [DENIED]));
    expect([alarms(sent).length, await mark()]).toEqual([2, 2]);
  });

  it('全体の数は、その日の分だけを足し、30 回目で送る', async () => {
    const { sent, server } = await setUp();
    const six = async (from: number) => {
      for (let index = from; index < from + 6; index++) {
        await fail(server, sent, `stranger${String(index)}@example.com`, index % 6 === 5 ? 4 : 5);
      }
    };
    await six(0);
    server.time = midnight;
    await six(6);
    expect([alarms(sent), await mark()]).toEqual([[], 0]);
    await fail(server, sent, DENIED, 1);
    expect(alarms(sent)).toHaveLength(1);
  });

  it('9 回目と 10 回目が日をまたぐと、知らせない', async () => {
    const { sent, server } = await setUp();
    server.time = midnight - MINUTE;
    const { browser, requestId } = await ask(server, sent, DENIED);
    const other = await ask(server, sent, DENIED);
    for (let time = 0; time < 5; time++) await browser.verify(requestId, WRONG);
    for (let time = 0; time < 4; time++) await other.browser.verify(other.requestId, WRONG);
    server.time = midnight;
    await other.browser.verify(other.requestId, WRONG);
    expect([alarms(sent), await mark()]).toEqual([[], 0]);
  });

  it('送るのが日をまたいでも、その要求の知らせは 1 通で、次の日も合わせて 1 通', async () => {
    const { sent, server } = await setUp();
    server.time = midnight - 30 * MINUTE;
    await fail(server, sent, DENIED, 9);
    server.time = midnight - 1;
    const { browser, requestId } = await ask(server, sent, DENIED);
    const held = await verifyHeld(server, browser, VERIFY, { requestId, code: WRONG });
    server.time = midnight;
    await held.finish();
    expect(alarms(sent)).toHaveLength(1);
    await fail(server, sent, DENIED, 10);
    // 送った数は、送った日 (次の日) に入るので、次の日の分は出ない。1 日の通数は超えない
    expect([alarms(sent).length, await mark()]).toEqual([1, 2]);
    server.time += DAY;
    await fail(server, sent, DENIED, 10);
    expect(alarms(sent)).toHaveLength(2);
  });
});

describe('運営者が変わった後', () => {
  const both = { EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}` };

  it('アドレスを変えた後は、新しいアドレスにだけ送る', async () => {
    const { sent, server, operator } = await setUp(both);
    const requested = await askChange(operator.browser, sent);
    expect((await change(operator.browser, operator.account, requested)).status).toBe(204);
    await fail(server, sent, DENIED, 10);
    expect(alarmTo(sent)).toEqual([OTHER_ALLOWED]);
  });

  it('許可リストにないアドレスのアカウントだけになれば、送らない', async () => {
    const { sent, server } = await setUp(both);
    Object.assign(server.env, { EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED });
    await fail(server, sent, DENIED, 10);
    expect([alarms(sent), await mark()]).toEqual([[], 1]);
  });

  it('退会した運営者には送らず、次の運営者に送る', async () => {
    const { sent, server, operator } = await setUp(both);
    server.time += MINUTE;
    await register(server, sent, OTHER_ALLOWED);
    expect((await withdraw(operator.browser, operator.account)).status).toBe(204);
    await fail(server, sent, DENIED, 10);
    expect(alarmTo(sent)).toEqual([OTHER_ALLOWED]);
  });

  it('止められた運営者には送らず、次の運営者に送る', async () => {
    const { sent, server, operator } = await setUp(both);
    server.time += MINUTE;
    await register(server, sent, OTHER_ALLOWED);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id = ?')
      .bind(operator.account.request.accountId)
      .run();
    await fail(server, sent, DENIED, 10);
    expect(alarmTo(sent)).toEqual([OTHER_ALLOWED]);
  });

  it('作り直した後は、作り直したアカウントのアドレスに 1 通', async () => {
    const sent = captureMail();
    const server = new Server({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED });
    await remake(server, sent);
    server.time += DAY;
    await fail(server, sent, DENIED, 10);
    expect(alarmTo(sent)).toEqual([ALLOWED]);
  });
});

describe('応答の後の失敗', () => {
  it.each(['from "accounts"', 'email_sends', 'allowed_people'])(
    'DB が応答の後に落ちても (%s)、応答は同じで、決まった文だけをログに出す',
    async (broken) => {
      let failing = false;
      const DB = new Proxy(env.DB, {
        get(target, name) {
          const value: unknown = Reflect.get(target, name);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (failing && name === 'prepare' && String(args[0]).includes(broken)) {
              throw new Error(`secret ${ALLOWED}`);
            }
            return (value as (...args: unknown[]) => unknown).apply(target, args);
          };
        },
      });
      const { sent, server } = await setUp({ DB });
      await fail(server, sent, DENIED, 9);
      server.time += 10 * MINUTE;
      const { browser, requestId } = await ask(server, sent, DENIED);
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const held = await verifyHeld(server, browser, VERIFY, { requestId, code: WRONG });
      failing = true;
      expect(held.response.status).toBe(400);
      await held.finish();
      failing = false;
      expect(log.mock.calls).toEqual([['mail_failed']]);
      expect([alarms(sent), await mark(), await count('notices')]).toEqual([[], 1, 0]);
      // 次の間違いで送り直さない
      expect((await browser.verify(requestId, WRONG)).status).toBe(400);
      expect(alarms(sent)).toEqual([]);
    },
  );
});

describe('D1 の読む行', () => {
  /** email_sends に、その日の行をたくさん置く */
  async function fill(server: Server, rows: number) {
    const day = `day:${new Date(server.time).toISOString().slice(0, 10)}`;
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO email_sends SELECT 'filler' || i, ?, 0, 0, ? FROM n`,
    )
      .bind(rows, day, server.time + DAY)
      .run();
  }

  async function cost(marked: boolean) {
    const { DB, read, written } = meteredD1(env.DB);
    const { sent, server } = await setUp({ DB });
    if (marked) await fail(server, sent, DENIED, 10);
    server.time += 10 * MINUTE;
    const spent = await ask(server, sent, DENIED);
    for (let time = 0; time < 5; time++) await spent.browser.verify(spent.requestId, WRONG);
    server.time += 10 * MINUTE;
    const done = await ask(server, sent, ALLOWED);
    const used = done.browser.copy();
    expect((await done.browser.verify(done.requestId, done.code ?? '')).status).toBe(200);
    const open = await ask(server, sent, 'fresh@example.com');
    const attempts = {
      unknown: () => open.browser.copy().verify(crypto.randomUUID(), WRONG),
      noCookie: () => new Browser(server).verify(open.requestId, WRONG),
      spent: () => spent.browser.copy().verify(spent.requestId, WRONG),
      used: () => used.copy().verify(done.requestId, WRONG),
      ...(marked && { counted: () => open.browser.copy().verify(open.requestId, WRONG) }),
    };
    const measure = async () => {
      const result: Record<string, number[]> = {};
      for (const [name, attempt] of Object.entries(attempts)) {
        const before = [read(), written()] as const;
        expect((await attempt()).status).toBe(400);
        result[name] = [read() - before[0], written() - before[1]];
      }
      return result;
    };
    const small = await measure();
    await fill(server, 500);
    return { small, large: await measure() };
  }

  it.each([false, true])(
    '使えないコードと、印を置いた後の間違いは、行が多くても読む行が増えない (印 %s)',
    async (marked) => {
      const { small, large } = await cost(marked);
      for (const [name, [rows = 0, wrote]] of Object.entries(large)) {
        expect([name, rows < (small[name]?.[0] ?? 0) + 10, wrote]).toEqual([
          name,
          true,
          small[name]?.[1],
        ]);
      }
    },
  );
});

describe('片付けとの重なり', () => {
  it('その日の途中で片付けても、印は残り、もう 1 通は出ない', async () => {
    const { sent, server } = await setUp();
    await fail(server, sent, DENIED, 9);
    server.time += 10 * MINUTE;
    const attempts = await prepared(server, sent, [DENIED, DENIED]);
    await Promise.all([together(attempts), runDailyCleanUp(server.env, server.time)]);
    await runDailyCleanUp(server.env, Date.UTC(2026, 11, 27) - 1);
    expect([alarms(sent).length, await mark()]).toEqual([1, 1]);
    await fail(server, sent, OTHER_ALLOWED, 10);
    expect(alarms(sent)).toHaveLength(1);
  });
});

describe('枠と、止まる回数', () => {
  it('開発環境の 1 日 4 通でも、何日続けても 1 日 1 通で、大事な知らせは届く', async () => {
    const { sent, server, operator } = await setUp({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
      EMAIL_NOTICE_DAILY_LIMIT: '4',
      EMAIL_NOTICE_MONTHLY_LIMIT: '120',
    });
    for (let day = 0; day < 3; day++) {
      server.time += DAY;
      await fail(server, sent, DENIED, 20);
      await fail(server, sent, 'another@example.com', 10);
      expect(alarms(sent)).toHaveLength(day + 1);
    }
    const requested = await askChange(operator.browser, sent);
    expect((await change(operator.browser, operator.account, requested)).status).toBe(204);
    expect(sent.at(-1)?.body.subject).toBe('くらし台帳のメールアドレスを変えました');
  });

  it.each([
    [19, 200],
    [20, 400],
  ])('知らせた後も、%i 回間違えた後の正しいコードは %i', async (times, status) => {
    const { sent, server } = await setUp();
    await fail(server, sent, ALLOWED, times);
    server.time += 10 * MINUTE;
    const { browser, requestId, code } = await ask(server, sent, ALLOWED);
    expect((await browser.verify(requestId, code ?? '')).status).toBe(status);
    expect(alarms(sent)).toHaveLength(1);
  });

  it('1 つのコードは、並行して間違えても 5 回までしか数えない', async () => {
    const { sent, server } = await setUp();
    const { browser, requestId } = await ask(server, sent, DENIED);
    await together(Array.from({ length: 40 }, () => () => browser.copy().verify(requestId, WRONG)));
    expect([await failuresOf(), alarms(sent), await mark()]).toEqual([5, [], 0]);
  });
});
