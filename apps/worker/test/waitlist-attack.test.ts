// 待機リストを壊しにいくテスト (docs/stage-2.md の「待機リスト」)
import { waitlistResponseSchema } from '@torisetsu/contract/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  type Account,
  ALLOWED,
  base64Url,
  Browser,
  captureMail,
  CODE_COOKIE,
  count,
  DENIED,
  dump,
  expectError,
  ORIGIN,
  register,
  Server,
  SESSION_COOKIE,
} from './support/client.ts';
import { offerNoticed, startWaiting } from '../src/contexts/household/infrastructure/takeovers.ts';
import { noticeStore } from '../src/contexts/identity/infrastructure/notice-store.ts';
import { beforeBatch } from './support/interrupt.ts';
import { withoutRates } from './support/logs.ts';
import {
  add,
  ADDED,
  allow,
  PEOPLE,
  personOf,
  removeListed,
  setUpOperator,
} from './support/people.ts';
import { DAY, enter, openAccount, runDaily, subjects } from './support/reset.ts';

const JOIN = '/api/identity/waitlist';
const WAITING = `${PEOPLE}/waitlist`;
const APPROVE = `${WAITING}/approve`;
const DISMISS = `${WAITING}/dismiss`;
const SUBJECT = 'くらし台帳を使えるようになりました';

const join = (server: Server, email: unknown = ADDED) => new Browser(server).post(JOIN, { email });

async function joined(server: Server, email = ADDED) {
  expect((await join(server, email)).status).toBe(204);
}

async function waitingOf(browser: Browser) {
  const response = await browser.get(WAITING);
  expect(response.status).toBe(200);
  return waitlistResponseSchema.parse(await response.json());
}

async function idOf(browser: Browser, email = ADDED): Promise<string> {
  const found = (await waitingOf(browser)).people.find((person) => person.email === email);
  if (!found) throw new Error('not waiting');
  return found.id;
}

const approve = (browser: Browser, { request }: Account, id: string) =>
  browser.post(APPROVE, { authKey: request.authKey, id });

const shapeOf = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers],
  body: await response.text(),
});

/** 本文を文字列のまま送る */
const raw = (server: Server, body: string, headers: Record<string, string> = {}, path = JOIN) =>
  new Browser(server).send(path, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
    body,
  });

const logs = () =>
  (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => undefined),
  );

const logged = (spies: ReturnType<typeof logs>) =>
  JSON.stringify(spies.flatMap((spy) => spy.mock.calls)).toLowerCase();

const mailOk = () => Response.json({ id: 'mail' });
const mailDown = () => new Response(null, { status: 500 });
const approvals = (sent: ReturnType<typeof captureMail>, to = ADDED) =>
  subjects(sent.filter((mail) => mail.to === to)).filter((subject) => subject === SUBJECT);

describe('だれが送っても同じ応答', () => {
  it('ログイン中・鍵を開く前・コードの途中・でたらめな Cookie でも、応答が変わらない', async () => {
    const { sent, server, operator } = await setUpOperator();
    const keyPending = await enter(server, sent);
    server.time += 11 * 60_000;
    const codeStep = new Browser(server);
    await codeStep.requestCode(ALLOWED);
    const bogus = new Browser(server);
    bogus.cookies.set(SESSION_COOKIE, base64Url(new Uint8Array(32)));
    bogus.cookies.set(CODE_COOKIE, '"; DROP TABLE waitlist; --');
    const anonymous = await shapeOf(await join(server));
    expect(anonymous).toMatchObject({ status: 204, body: '' });
    expect(anonymous.headers.map(([name]) => name.toLowerCase())).not.toContain('set-cookie');
    for (const browser of [operator, keyPending, codeStep, bogus]) {
      for (const email of [ADDED, ALLOWED, 'fresh@example.com']) {
        expect(await shapeOf(await browser.post(JOIN, { email }))).toEqual(anonymous);
      }
    }
    expect(await count('waitlist')).toBe(13);
  });
});

describe('細工した要求', () => {
  it('大きな本文・別の Content-Type・別の Origin は、何も書かずに断る', async () => {
    captureMail();
    const server = new Server();
    const before = await dump();
    const body = JSON.stringify({ email: ADDED });
    const huge = JSON.stringify({ email: ADDED, note: 'x'.repeat(9000) });
    await expectError(await raw(server, huge), 413, 'payload_too_large');
    await expectError(await raw(server, `${body}${' '.repeat(9000)}`), 413, 'payload_too_large');
    for (const type of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/jsonx',
      '',
    ]) {
      const refused = await raw(server, body, { 'Content-Type': type });
      await expectError(refused, 415, 'unsupported_media_type');
    }
    for (const origin of ['null', `${ORIGIN}.evil.example`, ORIGIN.replace('https', 'http')]) {
      expect((await raw(server, body, { Origin: origin })).status).toBe(403);
    }
    expect(await dump()).toBe(before);
  });

  it.each([
    '',
    '{',
    'null',
    '"added@example.com"',
    '[{"email":"added@example.com"}]',
    '{"email":{"__proto__":"added@example.com"}}',
    '{"__proto__":{"email":"added@example.com"}}',
    '{"email":"added@example.com","constructor":{}}',
    '{"email":"added@example.com\\u0000"}',
    '{"email":"add\\u0000ed@example.com"}',
    '{"email":"added@example.com\\r\\nBcc: x@example.com"}',
    '{"email":"\\u202eadded@example.com"}',
    '{"email":"ａｄｄｅｄ@example.com"}',
    '{"email":"added@example.com;x@example.com"}',
    `{"email":"${'a'.repeat(64)}@${'b'.repeat(250)}.example.com"}`,
  ])('本文 %s は断り、1 行も書かない', async (body) => {
    const spies = logs();
    const server = new Server();
    const before = await dump();
    await expectError(await raw(server, body), 400, 'invalid_request');
    expect(await dump()).toBe(before);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('proto の名前のアドレスも、ふつうのアドレスとして扱う', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    for (const email of ['__proto__@example.com', 'constructor@example.com']) {
      await joined(server, email);
      expect((await approve(operator, account, await idOf(operator, email))).status).toBe(204);
      expect(approvals(sent, email)).toHaveLength(1);
    }
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it('道の書き方を変えても、回数の制限をすり抜けて書けない', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const server = new Server({ ANONYMOUS_WRITE_LIMITER: { limit } });
    for (const path of [
      `${JOIN}/`,
      `${JOIN}?x=1`,
      '/api/identity/%77aitlist',
      '/api/identity//waitlist',
      '/api/identity/WAITLIST',
    ]) {
      const response = await raw(server, JSON.stringify({ email: ADDED }), {}, path);
      expect([404, 429]).toContain(response.status);
    }
    expect(await count('waitlist')).toBe(0);
  });

  it('DB が失敗しても、応答とログにアドレスを出さない', async () => {
    const spies = logs();
    const DB = {
      prepare: (query: string) => env.DB.prepare(query),
      batch: () => Promise.reject(new Error(`failed for ${ADDED}`)),
    } as unknown as D1Database;
    const server = new Server({ DB });
    const response = await join(server);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal_error"}');
    expect(logged(spies)).not.toContain('added@');
  });
});

describe('上限の境目', () => {
  it('日付の変わり目 (UTC) の 1 ミリ秒前は断り、変わったら受け付ける', async () => {
    const server = new Server({ WAITLIST_DAILY_LIMIT: '1' });
    server.time = Date.UTC(2026, 11, 26, 23, 59, 59, 998);
    await joined(server);
    server.time += 1;
    await expectError(await join(server), 429, 'daily_limit_reached');
    server.time += 1;
    await joined(server);
  });

  it('時計が前の日に戻っても、その日の数を超えない', async () => {
    const server = new Server({ WAITLIST_DAILY_LIMIT: '1' });
    await joined(server);
    server.time += DAY;
    await joined(server);
    server.time -= DAY;
    await expectError(await join(server), 429, 'daily_limit_reached');
    expect(await count('waitlist')).toBe(2);
  });

  it('合計の上限で断った分は、1 日の数に入れない。消せば、また受け付ける', async () => {
    const { server, operator } = await setUpOperator({
      WAITLIST_LIMIT: '1',
      WAITLIST_DAILY_LIMIT: '2',
    });
    await joined(server);
    for (let times = 0; times < 3; times++) {
      await expectError(await join(server), 429, 'daily_limit_reached');
    }
    await operator.post(DISMISS, { id: await idOf(operator) });
    await joined(server);
    expect(await count('waitlist')).toBe(1);
  });

  it('期限の切れた行は、片付けるまで合計に数え、片付けた後は受け付ける', async () => {
    const server = new Server({ WAITLIST_LIMIT: '1' });
    await joined(server);
    server.time += 180 * DAY;
    await expectError(await join(server), 429, 'daily_limit_reached');
    await runDaily(server);
    await joined(server);
  });

  it('設定の値がおかしければ、数えずに止める', async () => {
    for (const value of ['0', '-1', '1.5', '', 'many']) {
      const spies = logs();
      const server = new Server({ WAITLIST_LIMIT: value });
      expect((await join(server)).status).toBe(500);
      expect(logged(spies)).not.toContain('added@');
    }
    expect(await count('waitlist')).toBe(0);
  });
});

describe('期限の境目', () => {
  it('180 日ちょうどで一覧から消え、使えるようにできない。新しい申し込みがあれば、そちらを出す', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    const start = server.time;
    await joined(server);
    const old = await idOf(operator);
    server.time += DAY;
    await joined(server);
    server.time = start + 180 * DAY - 1;
    // セッションは 180 日も続かないので、入り直す
    const fresh = await openAccount(server, sent, account);
    expect(await idOf(fresh)).toBe(old);
    server.time += 1;
    const current = await idOf(fresh);
    expect(current).not.toBe(old);
    expect((await waitingOf(fresh)).people[0]?.requestedAt).toBe(start + DAY);
    await expectError(await approve(fresh, account, old), 409, 'not_waiting');
    expect((await approve(fresh, account, current)).status).toBe(204);
    expect(await count('waitlist')).toBe(0);
  });
});

describe('重なる操作', () => {
  it('使えるようにする途中で、手で足されたら、知らせは送らない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    // 割り込む側は、割り込みの入っていないサーバーから送る
    const calm = new Server({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED });
    const beside = new Browser(calm);
    for (const [name, value] of operator.cookies) beside.cookies.set(name, value);
    const restore = beforeBatch(server, /insert into "allowed_people"/, () =>
      allow(beside, account),
    );
    await expectError(await approve(operator, account, id), 409, 'already_listed');
    expect(await dump()).toBe(restore());
    expect(approvals(sent)).toEqual([]);
    expect(await count('notices')).toBe(0);
  });

  it('もう使える人の申し込みは、ID を指しても、もう 1 度は足さず、知らせも送らない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    await joined(server);
    const row = await env.DB.prepare('SELECT id FROM waitlist').first<{ id: string }>();
    const before = await dump();
    await expectError(await approve(operator, account, row?.id ?? ''), 409, 'already_listed');
    expect(await dump()).toBe(before);
    expect(approvals(sent)).toEqual([]);
  });

  it.each([
    ['アカウントが止められた', 'UPDATE accounts SET disabled_at = 1'],
    ['ログアウトした', 'DELETE FROM sessions'],
  ])('使えるようにする途中で%sら、何も書かず、送らない', async (_, sql) => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const mails = sent.length;
    const restore = beforeBatch(server, /insert into "allowed_people"/, () =>
      env.DB.prepare(sql).run(),
    );
    await expectError(await approve(operator, account, id), 403, 'proof_rejected');
    expect(await dump()).toBe(restore());
    expect(sent).toHaveLength(mails);
  });

  it('消す途中で権限がなくなったら、消さない', async () => {
    const { server, operator } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const { DB } = server.env;
    server.env.DB = {
      prepare: (query: string) => {
        const statement = DB.prepare(query);
        if (!/delete from "waitlist"/.test(query)) return statement;
        return {
          bind: (...values: unknown[]) => {
            const bound = statement.bind(...values);
            return {
              run: async () => {
                await DB.prepare('UPDATE accounts SET disabled_at = 1').run();
                return bound.run();
              },
            };
          },
        };
      },
      batch: (list: D1PreparedStatement[]) => DB.batch(list),
    } as unknown as D1Database;
    await operator.post(DISMISS, { id });
    server.env.DB = DB;
    expect(await count('accounts', 'disabled_at = 1')).toBe(1);
    expect(await count('waitlist')).toBe(1);
  });

  it('同じ人を、使えるようにするのと手で足すのを同時にしても、1 人だけ足す', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const responses = await Promise.all([
      approve(operator.copy(), account, id),
      add(operator.copy(), account),
    ]);
    expect(responses.filter(({ status }) => status === 204)).toHaveLength(1);
    expect(await count('allowed_people')).toBe(1);
    expect(await count('waitlist')).toBe(0);
    expect(approvals(sent).length).toBeLessThanOrEqual(1);
  });

  it('別の人の 1 日の数の残り 1 つを、同時に 2 人で取り合っても、超えない', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      ALLOWED_PEOPLE_DAILY_LIMIT: '1',
    });
    await joined(server);
    await joined(server, DENIED);
    const ids = [await idOf(operator), await idOf(operator, DENIED)];
    const responses = await Promise.all(ids.map((id) => approve(operator.copy(), account, id)));
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 429]);
    expect(await count('allowed_people')).toBe(1);
    expect(await count('waitlist')).toBe(1);
    expect(sent.filter(({ to }) => [ADDED, DENIED].includes(to))).toHaveLength(1);
  });
});

describe('知らせの送り直し', () => {
  /** 送れないまま、使えるようにしたところ */
  async function unsent() {
    const context = await setUpOperator();
    await joined(context.server);
    const id = await idOf(context.operator);
    const spies = logs();
    captureMail(mailDown);
    expect((await approve(context.operator, context.account, id)).status).toBe(204);
    expect(logged(spies)).not.toContain('added@');
    return { ...context, spies };
  }

  it('許可を外した後は、送り直さない', async () => {
    const { server, operator } = await unsent();
    expect((await removeListed(operator)).status).toBe(204);
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    expect(sent).toEqual([]);
    expect(await count('notices')).toBe(0);
  });

  it('送り直しも失敗したら、残して、アドレスはログに出さない', async () => {
    const { server, operator, spies } = await unsent();
    server.time += DAY;
    await runDaily(server);
    expect(logged(spies)).not.toContain('added@');
    expect((await waitingOf(operator)).unsent).toHaveLength(1);
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    expect(approvals(sent)).toHaveLength(1);
    server.time += DAY;
    await runDaily(server);
    expect(approvals(sent)).toHaveLength(1);
  });

  it('送り直しは、同じ Idempotency-Key で送る', async () => {
    const { server } = await unsent();
    // 手元のメールはヘッダを付けないので、本番と同じ送り方にする
    Object.assign(server.env, {
      APP_ENV: 'production',
      RESEND_API_KEY: 'test',
      EMAIL_SENDER: 'sender@example.com',
    });
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    const person = await env.DB.prepare('SELECT id FROM allowed_people').first<{ id: string }>();
    expect(sent.map(({ headers }) => headers.get('Idempotency-Key'))).toEqual([person?.id]);
  });

  it('運営者が退会した後でも、申し込んだ人には送る', async () => {
    const { server, operator, account } = await unsent();
    const gone = await operator.post('/api/identity/withdraw', {
      authKey: account.request.authKey,
    });
    expect(gone.status).toBe(204);
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    expect(approvals(sent)).toHaveLength(1);
    expect(approvals(sent, ALLOWED)).toEqual([]);
  });

  it('暗号の鍵の版を足した後も、待っている人を読めて、前の知らせを送り直せる', async () => {
    const { server, operator, account } = await unsent();
    await joined(server, DENIED);
    const added = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    server.env.EMAIL_ENCRYPTION_KEYS = `2:${added},${env.EMAIL_ENCRYPTION_KEYS}`;
    await joined(server, 'later@example.com');
    expect((await waitingOf(operator)).people.map(({ email }) => email).sort()).toEqual([
      'later@example.com',
      DENIED,
    ]);
    expect((await approve(operator, account, await idOf(operator, DENIED))).status).toBe(204);
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    expect(approvals(sent)).toHaveLength(1);
  });
});

describe('暗号文の差し替え', () => {
  it.each([
    [
      '別の行に移した',
      `UPDATE waitlist SET email_ciphertext = (SELECT email_ciphertext FROM waitlist AS other
        WHERE other.id <> waitlist.id)`,
      WAITING,
    ],
    [
      'allowed_people に移した',
      `INSERT INTO allowed_people
        SELECT id, email_hmac, email_ciphertext, email_key_version, requested_at FROM waitlist LIMIT 1`,
      PEOPLE,
    ],
  ])('%s暗号文は開けず、アドレスを出さない', async (_, sql, path) => {
    const { server, operator } = await setUpOperator();
    await joined(server);
    await joined(server, DENIED);
    await env.DB.prepare(sql).run();
    const spies = logs();
    const response = await operator.get(path);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal_error"}');
    expect(logged(spies)).not.toContain('@');
  });

  it('待機リストの行の ID を書き換えたら、使えるようにできない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = crypto.randomUUID();
    await env.DB.prepare('UPDATE waitlist SET id = ?').bind(id).run();
    const spies = logs();
    const before = await dump();
    expect((await approve(operator, account, id)).status).toBe(500);
    expect(await dump()).toBe(before);
    expect(approvals(sent)).toEqual([]);
    expect(logged(spies)).not.toContain('@');
  });
});

describe('運営者でない人', () => {
  it('鍵を開く前の運営者と、足しただけの人には、ない道と同じ', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const keyPending = await enter(server, sent);
    await allow(operator, account, DENIED);
    const other = await register(server, sent, DENIED);
    expect(await personOf(operator, DENIED)).toBeDefined();
    const before = await dump();
    for (const browser of [keyPending, other.browser]) {
      const missing = await shapeOf(await browser.get('/api/identity/nowhere'));
      expect(await shapeOf(await browser.get(WAITING))).toEqual(missing);
      expect(await shapeOf(await approve(browser, account, id))).toEqual(missing);
      expect(await shapeOf(await browser.post(DISMISS, { id }))).toEqual(missing);
    }
    expect(await dump()).toBe(before);
  });
});

/** 全員の分を approve して、どれも送れないようにする */
async function approveAllUnsent(server: Server, operator: Browser, account: Account, n: number) {
  const emails = Array.from({ length: n }, (_, index) => `p${String(index + 1)}@example.com`);
  for (const email of emails) {
    await joined(server, email);
    server.time += 1;
  }
  captureMail(mailDown);
  for (const email of emails) {
    expect((await approve(operator, account, await idOf(operator, email))).status).toBe(204);
    server.time += 1;
  }
  return emails;
}

describe('直した所: 送り直し', () => {
  it('5 人分まとめて送れなくても、次の片付けで全部送る', async () => {
    const { server, operator, account } = await setUpOperator();
    const emails = await approveAllUnsent(server, operator, account, 5);
    const sent = captureMail(mailOk);
    server.time += DAY;
    await runDaily(server);
    expect(sent.map(({ to }) => to).sort()).toEqual(emails);
  });

  it('送れない宛先が先に並んでいても、後ろの人に送る', async () => {
    const { server, operator, account } = await setUpOperator();
    await approveAllUnsent(server, operator, account, 4);
    const reached: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const { to } = await new Request(input, init).json<{ to: string[] }>();
      if (to[0] !== 'p4@example.com') return new Response(null, { status: 422 });
      reached.push(to[0]);
      return mailOk();
    });
    server.time += DAY;
    await runDaily(server);
    expect(reached).toEqual(['p4@example.com']);
  });

  it('外してから申し込み直して許した人に、知らせは 1 通', async () => {
    const { server, operator, account } = await setUpOperator();
    await joined(server);
    captureMail(mailDown);
    await approve(operator, account, await idOf(operator));
    await removeListed(operator);
    expect(await count('notices')).toBe(0);
    await joined(server);
    const sent = captureMail(mailOk);
    await approve(operator, account, await idOf(operator));
    server.time += DAY;
    await runDaily(server);
    expect(approvals(sent)).toHaveLength(1);
  });

  it('使っていて外せなかった人の、送れていない知らせは残す', async () => {
    const { server, operator, account } = await setUpOperator();
    await joined(server);
    captureMail(mailDown);
    await approve(operator, account, await idOf(operator));
    const id = (await personOf(operator))?.removableId;
    const mails = captureMail(mailOk);
    await register(server, mails, ADDED);
    await expectError(await operator.post(`${PEOPLE}/remove`, { id }), 409, 'person_in_use');
    expect(await count('notices', "kind = 'waitlist-approved'")).toBe(1);
  });

  it('外す途中で登録されて外せなかったら、送れていない知らせは残す', async () => {
    const { server, operator, account } = await setUpOperator();
    await joined(server);
    captureMail(mailDown);
    await approve(operator, account, await idOf(operator));
    const id = (await personOf(operator))?.removableId;
    const calm = new Server({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED });
    calm.time = server.time;
    const mails = captureMail(mailOk);
    const restore = beforeBatch(server, /delete from "allowed_people"/, () =>
      register(calm, mails, ADDED),
    );
    await expectError(await operator.post(`${PEOPLE}/remove`, { id }), 409, 'person_in_use');
    restore();
    expect(await count('notices', "kind = 'waitlist-approved'")).toBe(1);
  });

  it('1 通ずつ数えるのは待機の知らせだけで、ほかの知らせは 3 通まで。大事なものは先に出す', async () => {
    const { account } = await setUpOperator();
    const insert = (id: string, kind: string, at: number) =>
      env.DB.prepare(
        'INSERT INTO notices (id, account_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, 1000)',
      )
        .bind(id, account.request.accountId, kind, at)
        .run();
    await env.DB.prepare('DELETE FROM notices').run();
    for (let n = 10; n < 35; n++) await insert(`w${String(n)}`, 'waitlist-approved', n);
    for (let n = 1; n <= 5; n++) await insert(`o${String(n)}`, 'device-added', 100 + n);
    await insert('important', 'account-reset', 200);
    const limits = { perDay: 100, perMonth: 100, noticesPerDay: 100, noticesPerMonth: 100 };
    const store = noticeStore(env.DB, limits, { offerNoticed, startWaiting });
    const first = (await store.listUnsent(500, 500, 20)).map(({ id }) => id);
    expect(first).toHaveLength(20);
    expect(first[0]).toBe('important');
    const all = (await store.listUnsent(500, 500, 100)).map(({ id }) => id);
    expect(all.filter((id) => id.startsWith('w'))).toHaveLength(25);
    // 大事な知らせは別の順番を持たないので、ほかの 3 通はそのまま
    expect(all.filter((id) => id.startsWith('o'))).toEqual(['o1', 'o2', 'o3']);
    expect(await store.listUnsent(500, 1000, 100)).toEqual([]);
  });
});

describe('直した所: 見えない行の片付け', () => {
  const rows = () => count('waitlist');

  it('使える人の申し込みは、7 日ちょうどで消え、合計の枠が空く', async () => {
    const { server } = await setUpOperator({ WAITLIST_LIMIT: '2' });
    const start = server.time;
    await joined(server, ALLOWED);
    await joined(server, ALLOWED);
    server.time = start + 7 * DAY - 1;
    await runDaily(server);
    expect(await rows()).toBe(2);
    server.time += 1;
    await runDaily(server);
    expect(await rows()).toBe(0);
    await joined(server, 'new@example.com');
  });

  it('同じアドレスは、古い 1 行だけ残す。同じ時刻でも全部は消さず、ほかの人は消さない', async () => {
    const { server, operator } = await setUpOperator();
    const start = server.time;
    for (const email of [ADDED, ADDED, ADDED, DENIED]) await joined(server, email);
    const id = await idOf(operator);
    server.time = start + 7 * DAY;
    await runDaily(server);
    await runDaily(server);
    expect(await rows()).toBe(2);
    const left = await env.DB.prepare('SELECT count(*) AS n FROM waitlist WHERE id = ?')
      .bind(id)
      .first<{ n: number }>();
    expect(left?.n).toBe(1);
  });

  it('ログインの機能が切でも、待機リストの片付けは失敗しない', async () => {
    const spies = logs();
    const server = new Server({ IDENTITY_ENABLED: 'false' });
    await runDaily(server);
    expect(withoutRates(spies.flatMap((spy) => spy.mock.calls))).toEqual([]);
  });

  it('いっぱいの印は上限ちょうどで出る。人数だけの道は、一覧と同じ数で、運営者だけのもの', async () => {
    const { server, operator } = await setUpOperator({ WAITLIST_LIMIT: '3' });
    await joined(server);
    await joined(server);
    expect((await waitingOf(operator)).full).toBe(false);
    await joined(server, ALLOWED);
    expect(await waitingOf(operator)).toMatchObject({ count: 1, full: true });
    const counted = await operator.get(`${WAITING}/count`);
    expect(await counted.json()).toEqual({ count: 1 });
    const missing = await shapeOf(await new Browser(server).get('/api/identity/nowhere'));
    expect(await shapeOf(await new Browser(server).get(`${WAITING}/count`))).toEqual(missing);
  });
});

describe('直した所: 鍵の入れ替えの手順', () => {
  it('版の付いた暗号文がある表は、前の鍵を消す前に確かめる表に、すべて載っている', async () => {
    const found = await env.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE '%email_key_version%'",
    ).all<{ name: string }>();
    const line = env.RELEASE_DOC.split('\n').find((text) => text.includes('行があるのは')) ?? '';
    expect(found.results.length).toBeGreaterThan(0);
    for (const { name } of found.results) expect(line).toContain(`\`${name}\``);
  });
});
