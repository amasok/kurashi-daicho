import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import {
  ALLOWED,
  Browser,
  captureMail,
  CODE_COOKIE,
  count,
  DENIED,
  expectError,
  ORIGIN,
  OTHER_ALLOWED,
  Server,
  sessionOf,
} from './support/client.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const wrong = (code = '') => (code === '000000' ? '000001' : '000000');
const codesFor = (count: number, correct = '') =>
  Array.from({ length: count }, (_, index) => String(index).padStart(6, '0')).filter(
    (code) => code !== correct,
  );

/** 応答のうち、毎回変わる乱数だけを伏せたもの */
async function shapeOf(response: Response) {
  const mask = (text: string) =>
    text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/=[\w-]{43}(?=;)/g, '=<token>');
  return {
    status: response.status,
    headers: [...response.headers].map(([name, value]) => [name, mask(value)]),
    body: mask(await response.text()),
  };
}

describe('コードの申し込み', () => {
  it('許可したアドレスにだけ、コードと期限を書いたメールを送る', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());

    await browser.requestCode(` ${ALLOWED.toUpperCase()} `);
    await browser.requestCode(DENIED);

    expect(sent.map(({ to }) => to)).toEqual([ALLOWED]);
    expect(sent[0]?.code).toMatch(/^[0-9]{6}$/);
    expect(sent[0]?.body.text).toContain('10 分');
    expect(sent[0]?.body.text).not.toMatch(/https?:/);
    expect(sent[0]?.body.subject).not.toContain(sent[0]?.code);
  });

  it.each(['', undefined, ' , ', '*'])('許可リストが %j なら、だれにも送らない', async (list) => {
    const sent = captureMail();
    const server = new Server({ EMAIL_RECIPIENT_ALLOWLIST: list });
    await new Browser(server).requestCode(ALLOWED);
    expect(sent).toEqual([]);
  });

  it('許可の有無が、申し込みと確認の応答・待つ処理・DB の文から分からない', async () => {
    const sent = captureMail();
    const observe = async (email: string) => {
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
      const server = new Server({ DB });
      const browser = new Browser(server);
      const response = await browser.post('/api/identity/email-codes', { email });
      const { requestId } = await response.clone().json<{ requestId: string }>();
      const attempts = [];
      for (const code of codesFor(7, sent.at(-1)?.code).slice(0, 6)) {
        attempts.push(await shapeOf(await browser.verify(requestId, code)));
      }
      return { request: await shapeOf(response), attempts, statements };
    };

    const denied = await observe(DENIED);
    const allowed = await observe(ALLOWED);

    expect(allowed).toEqual(denied);
    expect(denied.request.status).toBe(202);
    expect(new Set(denied.attempts.map((attempt) => JSON.stringify(attempt))).size).toBe(1);
  });

  it('応答を返すまで、メールの送信を始めない', async () => {
    const order: string[] = [];
    captureMail(() => {
      order.push('mail');
      return Response.json({});
    });
    const context = createExecutionContext();
    await createApp().request(
      `${ORIGIN}/api/identity/email-codes`,
      {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ALLOWED }),
      },
      new Server().env,
      context,
    );
    order.push('response');
    await waitOnExecutionContext(context);
    expect(order).toEqual(['response', 'mail']);
  });

  it('送れなくても応答は同じで、決まった文だけをログに出す', async () => {
    captureMail(() => Response.json({ message: `quota ${ALLOWED}` }, { status: 429 }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await new Browser(new Server()).requestCode(ALLOWED);
    expect(log.mock.calls).toEqual([['mail_failed']]);
  });
});

describe('送る数の上限', () => {
  it('1 つのアドレスに 10 分で 3 通、1 日で 10 通まで', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    const totals = [];
    for (let window = 0; window < 5; window++) {
      for (let request = 0; request < 4; request++) await browser.requestCode(ALLOWED);
      totals.push(sent.length);
      server.time += 10 * MINUTE;
    }
    expect(totals).toEqual([3, 6, 9, 10, 10]);

    await browser.requestCode(OTHER_ALLOWED);
    expect(sent).toHaveLength(11);
    server.time += DAY;
    await browser.requestCode(ALLOWED);
    expect(sent).toHaveLength(12);
  });

  it('並行して申し込んでも、アドレスごとの上限を超えない', async () => {
    const sent = captureMail();
    const server = new Server();
    await Promise.all(Array.from({ length: 20 }, () => new Browser(server).requestCode(ALLOWED)));
    expect(sent).toHaveLength(3);
  });

  it('並行して申し込んでも、全体の 1 日と 1 か月の上限を超えない', async () => {
    const sent = captureMail();
    const emails = Array.from({ length: 12 }, (_, index) => `user${String(index)}@example.com`);
    const server = new Server({
      EMAIL_RECIPIENT_ALLOWLIST: emails.join(),
      EMAIL_DAILY_LIMIT: '5',
      EMAIL_MONTHLY_LIMIT: '7',
    });
    const requestAll = () =>
      Promise.all(emails.map((email) => new Browser(server).requestCode(email)));

    await requestAll();
    expect(sent).toHaveLength(5);
    server.time += DAY;
    await requestAll();
    expect(sent).toHaveLength(7);
    server.time += DAY;
    await requestAll();
    expect(sent).toHaveLength(7);
  });

  it('許可していないアドレスの申し込みは、全体の数を使わない', async () => {
    const sent = captureMail();
    const server = new Server({ EMAIL_DAILY_LIMIT: '1' });
    for (let index = 0; index < 5; index++) {
      await new Browser(server).requestCode(`stranger${String(index)}@example.com`);
    }
    await new Browser(server).requestCode(ALLOWED);
    expect(sent).toHaveLength(1);
  });
});

describe('コードの確認', () => {
  it('使えるのは 1 回だけ。並行して送っても、通るのは 1 つ', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    const requestId = await browser.requestCode(ALLOWED);
    const code = sent[0]?.code ?? '';
    const copies = Array.from({ length: 5 }, () => browser.copy());

    const responses = await Promise.all(copies.map((copy) => copy.verify(requestId, code)));

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400, 400, 400, 400]);
    expect(await count('sessions')).toBe(1);
    await expectError(await browser.verify(requestId, code), 400, 'code_rejected');
  });

  it('並行して試しても、間違いは 5 回で止まる', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    const requestId = await browser.requestCode(ALLOWED);
    const code = sent[0]?.code ?? '';

    const tries = codesFor(30, code).map((other) => browser.copy().verify(requestId, other));
    for (const response of await Promise.all(tries)) expect(response.status).toBe(400);

    expect(await count('email_codes', 'failures = 5')).toBe(1);
    expect(await count('email_sends', 'failures = 5')).toBe(1);
    await expectError(await browser.verify(requestId, code), 400, 'code_rejected');
  });

  it('4 回間違えた後の、正しいコードは通る', async () => {
    const sent = captureMail();
    const browser = new Browser(new Server());
    const requestId = await browser.requestCode(ALLOWED);
    for (const other of codesFor(5, sent[0]?.code).slice(0, 4)) {
      await browser.verify(requestId, other);
    }
    await sessionOf(await browser.verify(requestId, sent[0]?.code ?? ''));
  });

  it('1 つのアドレスで、1 日に 20 回間違えると、次の日まで通らない', async () => {
    const sent = captureMail();
    const server = new Server();
    const fail = async (times: number) => {
      const browser = new Browser(server);
      const requestId = await browser.requestCode(ALLOWED);
      const code = sent.at(-1)?.code;
      for (let time = 0; time < times; time++) await browser.verify(requestId, wrong(code));
      server.time += 10 * MINUTE;
    };
    for (let request = 0; request < 3; request++) await fail(5);
    await fail(4);
    expect(await count('email_sends', 'failures = 19')).toBe(1);

    const browser = new Browser(server);
    const requestId = await browser.requestCode(ALLOWED);
    const code = sent.at(-1)?.code ?? '';
    await browser.verify(requestId, wrong(code));
    await expectError(await browser.verify(requestId, code), 400, 'code_rejected');

    // ほかのアドレスには影響しない。次の日には戻る
    await new Browser(server).signIn(sent, OTHER_ALLOWED);
    server.time += DAY;
    await new Browser(server).signIn(sent);
  });

  it('10 分で切れる', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    const requestId = await browser.requestCode(ALLOWED);
    server.time += 10 * MINUTE;
    await expectError(await browser.verify(requestId, sent[0]?.code ?? ''), 400, 'code_rejected');
  });

  it('送り直すと、同じブラウザの前のコードは使えない。ほかのブラウザの申し込みには影響しない', async () => {
    const sent = captureMail();
    const server = new Server();
    const [browser, other] = [new Browser(server), new Browser(server)];
    const first = await browser.requestCode(ALLOWED);
    const old = browser.copy();
    await other.requestCode(ALLOWED);
    const second = await browser.requestCode(ALLOWED);

    await expectError(await old.verify(first, sent[0]?.code ?? ''), 400, 'code_rejected');
    await sessionOf(await browser.verify(second, sent[2]?.code ?? ''));
    expect(await count('email_codes', 'used = 0')).toBe(1);
  });

  it('ほかのブラウザで始めた申し込みのコードでは入れず、間違いにも数えない', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    const requestId = await browser.requestCode(ALLOWED);
    const code = sent[0]?.code ?? '';
    const stranger = new Browser(server);
    await expectError(await stranger.verify(requestId, code), 400, 'code_rejected');
    await stranger.requestCode(OTHER_ALLOWED);
    for (let time = 0; time < 6; time++) await stranger.verify(requestId, code);

    await sessionOf(await browser.verify(requestId, code));
    expect(browser.cookies.has(CODE_COOKIE)).toBe(false);
  });

  it('コードを送った後に許可リストから外したら、通らない', async () => {
    const sent = captureMail();
    const server = new Server();
    const browser = new Browser(server);
    const requestId = await browser.requestCode(ALLOWED);
    Object.assign(server.env, { EMAIL_RECIPIENT_ALLOWLIST: OTHER_ALLOWED });
    await expectError(await browser.verify(requestId, sent[0]?.code ?? ''), 400, 'code_rejected');
  });
});
