// 使えるようになるのを待つ人の申し込みと、運営者の操作 (docs/stage-2.md の「待機リスト」)
import { waitlistResponseSchema } from '@torisetsu/contract/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  type Account,
  ALLOWED,
  Browser,
  captureMail,
  count,
  DENIED,
  dump,
  expectError,
  newAccount,
  register,
  Server,
} from './support/client.ts';
import { beforeBatch } from './support/interrupt.ts';
import { meteredD1 } from './support/metered.ts';
import {
  ADDED,
  allow,
  PEOPLE,
  peopleOf,
  personOf,
  removeListed,
  setUpOperator,
} from './support/people.ts';
import { DAY, runDaily, subjects } from './support/reset.ts';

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

describe('申し込む', () => {
  it('新しい・もう載っている・もう使える・運営者のどれでも、応答も、流す文も、書く行も同じにする', async () => {
    const { DB, written } = meteredD1(env.DB);
    const statements: string[] = [];
    const counting = {
      prepare: (query: string) => {
        statements.push(query);
        return DB.prepare(query);
      },
      batch: (list: D1PreparedStatement[]) => DB.batch(list),
    } as unknown as D1Database;
    const { sent, server, operator, account } = await setUpOperator({ DB: counting });
    await allow(operator, account, DENIED);
    const mails = sent.length;
    const observe = async (email: string) => {
      const [rows, from] = [written(), statements.length];
      const response = await shapeOf(await join(server, email));
      return { response, rows: written() - rows, statements: statements.slice(from) };
    };
    await observe('first@example.com');
    const fresh = await observe(ADDED);
    expect(fresh).toMatchObject({ response: { status: 204, body: '' }, rows: 2 });
    for (const email of [ADDED, ' ADDED@Example.com ', DENIED, ALLOWED]) {
      expect(await observe(email)).toEqual(fresh);
    }
    // 確認のメールも送らない
    expect(sent).toHaveLength(mails);
  });

  it('アドレスを、読める形で置かず、名前も接続元も残さない', async () => {
    captureMail();
    const server = new Server();
    await joined(server);
    expect((await dump()).toLowerCase()).not.toContain('added@');
    const row = await env.DB.prepare('SELECT * FROM waitlist').first();
    expect(Object.keys(row ?? {}).sort()).toEqual(
      [
        ...['email_ciphertext', 'email_hmac', 'email_key_version'],
        ...['expires_at', 'id', 'requested_at'],
      ].sort(),
    );
  });

  it('細工した入力は、何も書かず、ログにも出さずに断る', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const server = new Server();
    const before = await dump();
    for (const email of [
      ...['', 'added', `${ADDED},${DENIED}`, `${ADDED}\nBcc: ${DENIED}`, `<${ADDED}>`],
      ...[`"あ" <${ADDED}>`, `${'a'.repeat(65)}@example.com`, 1, null, [ADDED], { a: ADDED }],
    ]) {
      await expectError(await join(server, email), 400, 'invalid_request');
    }
    const extra = { email: ADDED, note: 'ひとこと' };
    await expectError(await new Browser(server).post(JOIN, extra), 400, 'invalid_request');
    const foreign = await new Browser(server).post(
      JOIN,
      { email: ADDED },
      { Origin: 'https://evil.example' },
    );
    expect(foreign.status).toBe(403);
    expect(await dump()).toBe(before);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ['1 日の数', { WAITLIST_DAILY_LIMIT: '3' }],
    ['合計の数', { WAITLIST_LIMIT: '3' }],
  ])(
    '%s に達したら、同時に送っても超えず、1 行も書かずに、だれにでも同じ応答で断る',
    async (_, limits) => {
      const { DB, written } = meteredD1(env.DB);
      const server = new Server({ DB, ...limits });
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, index) => join(server, `many-${String(index)}@example.com`)),
      );
      expect(responses.filter(({ status }) => status === 204)).toHaveLength(3);
      expect(await count('waitlist')).toBe(3);
      const [rows, before] = [written(), await dump()];
      const refused = [];
      for (const email of ['many-0@example.com', ALLOWED, 'new@example.com']) {
        refused.push(await shapeOf(await join(server, email)));
      }
      expect(refused[0]).toMatchObject({ status: 429, body: '{"error":"daily_limit_reached"}' });
      for (const response of refused) expect(response).toEqual(refused[0]);
      expect([written(), await dump()]).toEqual([rows, before]);
    },
  );

  it('1 日の数は、次の日 (UTC) に戻る', async () => {
    const server = new Server({ WAITLIST_DAILY_LIMIT: '1' });
    await joined(server);
    await expectError(await join(server), 429, 'daily_limit_reached');
    server.time += DAY;
    await joined(server);
  });

  it('だれでも行を書ける API と同じ、きびしいほうの回数で数える。開いているかを聞くのは数えない', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const server = new Server({ ANONYMOUS_WRITE_LIMITER: { limit } });
    expect((await new Browser(server).get(JOIN)).status).toBe(204);
    expect(limit).not.toHaveBeenCalled();
    await expectError(await join(server), 429, 'too_many_requests');
    expect(await count('waitlist')).toBe(0);
  });

  it('切なら、ない道と同じ応答を返す。運営者は、待っている人を見ることも消すこともできる', async () => {
    const { server, operator } = await setUpOperator();
    await joined(server);
    server.env.WAITLIST_ENABLED = 'false';
    const missing = await shapeOf(await new Browser(server).get('/api/identity/nowhere'));
    expect(await shapeOf(await new Browser(server).get(JOIN))).toEqual(missing);
    expect(await shapeOf(await join(server))).toEqual(missing);
    expect(await shapeOf(await join(server, 'x'))).toEqual(missing);
    expect((await operator.post(DISMISS, { id: await idOf(operator) })).status).toBe(204);
    expect(await count('waitlist')).toBe(0);
  });
});

describe('運営者の一覧', () => {
  it('古い順に並べ、同じアドレスはまとめ、もう使える人は出さない', async () => {
    const { server, operator, account } = await setUpOperator();
    await allow(operator, account, DENIED);
    const start = server.time;
    for (const email of ['b@example.com', 'a@example.com', 'b@example.com', DENIED, ALLOWED]) {
      await joined(server, email);
      server.time += 1000;
    }
    expect(await waitingOf(operator)).toMatchObject({
      count: 2,
      people: [
        { email: 'b@example.com', requestedAt: start },
        { email: 'a@example.com', requestedAt: start + 1000 },
      ],
      unsent: [],
    });
  });

  it('多ければ古い 50 人だけを出し、数は全員の分を出す', async () => {
    const { server, operator } = await setUpOperator();
    for (let index = 0; index < 52; index++) {
      await joined(server, `many-${String(index)}@example.com`);
      server.time += 1;
    }
    const { count: all, people } = await waitingOf(operator);
    expect([all, people.length, people[0]?.email]).toEqual([52, 50, 'many-0@example.com']);
  });

  it('運営者でない人には、要求の中身によらず、ない道と同じ応答を返し、何も変えない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    await allow(operator, account, DENIED);
    const other = await register(server, sent, DENIED);
    const before = await dump();
    for (const browser of [other.browser, new Browser(server)]) {
      const missing = await shapeOf(await browser.get('/api/identity/nowhere'));
      expect(await shapeOf(await browser.get(WAITING))).toEqual(missing);
      for (const { request } of [other.account, account]) {
        const body = { authKey: request.authKey, id };
        expect(await shapeOf(await browser.post(APPROVE, body))).toEqual(missing);
      }
      for (const path of [APPROVE, DISMISS]) {
        expect(await shapeOf(await browser.post(path, { id }))).toEqual(missing);
        expect(await shapeOf(await browser.post(path, {}))).toEqual(missing);
      }
    }
    expect(await dump()).toBe(before);
  });
});

describe('合計の上限', () => {
  it('もう使える人と同じアドレスの行だけで埋まっても、7 日たつと片付けで空く', async () => {
    const { server, operator, account } = await setUpOperator({ WAITLIST_LIMIT: '6' });
    await allow(operator, account, DENIED);
    const start = server.time;
    for (const email of [ADDED, ADDED, ADDED, DENIED, ALLOWED, DENIED]) {
      expect((await waitingOf(operator)).full).toBe(false);
      await joined(server, email);
      server.time += 1000;
    }
    expect(await waitingOf(operator)).toMatchObject({ count: 1, full: true });
    await expectError(await join(server, 'new@example.com'), 429, 'daily_limit_reached');
    // 空き方からアドレスの有無を探りにくいように、すぐには消さない
    server.time = start + 7 * DAY - 1;
    await runDaily(server);
    expect(await count('waitlist')).toBe(6);
    server.time = start + 7 * DAY + 5000;
    await runDaily(server);
    // いちばん古い申し込みは残る
    expect(await waitingOf(operator)).toMatchObject({
      count: 1,
      people: [{ email: ADDED, requestedAt: start }],
      full: false,
    });
    expect(await count('waitlist')).toBe(1);
    await joined(server, 'new@example.com');
  });

  it('人数だけを、一覧と同じ数え方で返す。運営者でなければ、ない道と同じ', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account, DENIED);
    for (const email of [ADDED, ADDED, 'b@example.com', DENIED, ALLOWED]) {
      await joined(server, email);
    }
    const response = await operator.get(`${WAITING}/count`);
    expect(await response.json()).toEqual({ count: 2 });
    const other = await register(server, sent, DENIED);
    for (const browser of [other.browser, new Browser(server)]) {
      expect(await shapeOf(await browser.get(`${WAITING}/count`))).toEqual(
        await shapeOf(await browser.get('/api/identity/nowhere')),
      );
    }
  });
});

describe('使えるようにする', () => {
  it('待機リストから消えて登録でき、知らせが 1 通だけ届く', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    await joined(server);
    await joined(server, DENIED);
    expect((await approve(operator, account, await idOf(operator))).status).toBe(204);
    const mails = sent.filter(({ to }) => to === ADDED);
    expect(subjects(mails)).toEqual([SUBJECT]);
    expect(mails[0]?.body.text).toContain('https://torisetsu.example/');
    // 同じアドレスの申し込みは、まとめて消える
    expect(await waitingOf(operator)).toMatchObject({
      count: 1,
      people: [{ email: DENIED }],
      unsent: [],
    });
    expect([await count('waitlist'), await count('notices')]).toEqual([1, 0]);
    expect(await personOf(operator)).toMatchObject({ addedBy: 'screen', state: 'waiting' });
    await register(server, sent, ADDED);
    await runDaily(server);
    expect(subjects(sent.filter(({ to }) => to === ADDED))).toEqual([SUBJECT]);
  });

  it('アドレスを入れて足したときは、待機リストから消すが、知らせは送らない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    await allow(operator, account);
    expect(await count('waitlist')).toBe(0);
    expect(sent.filter(({ to }) => to === ADDED)).toEqual([]);
  });

  it('鍵の証しが違う・人数の上限・1 日の数・もういない、では、何も変えず、送らない', async () => {
    const { sent, server, operator, account } = await setUpOperator({ ALLOWED_PEOPLE_LIMIT: '1' });
    await joined(server);
    const id = await idOf(operator);
    const [before, mails] = [await dump(), sent.length];
    await expectError(await approve(operator, await newAccount(), id), 403, 'proof_rejected');
    await expectError(await approve(operator, account, id), 409, 'people_limit_reached');
    const unknown = crypto.randomUUID();
    await expectError(await approve(operator, account, unknown), 409, 'not_waiting');
    await expectError(await operator.post(APPROVE, { id }), 400, 'invalid_request');
    expect(await dump()).toBe(before);
    server.env.ALLOWED_PEOPLE_LIMIT = '9';
    server.env.ALLOWED_PEOPLE_DAILY_LIMIT = '1';
    await allow(operator, account, DENIED);
    const after = await dump();
    await expectError(await approve(operator, account, id), 429, 'daily_limit_reached');
    expect(await dump()).toBe(after);
    expect(sent).toHaveLength(mails);
  });

  it('確かめた後に消されたら、足さず、知らせも送らない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const mails = sent.length;
    const restore = beforeBatch(server, /insert into "allowed_people"/, async () => {
      expect((await operator.copy().post(DISMISS, { id })).status).toBe(204);
    });
    await expectError(await approve(operator, account, id), 409, 'not_waiting');
    expect(await dump()).toBe(restore());
    expect(sent).toHaveLength(mails);
  });

  it('同時に押しても、足すのも送るのも 1 度だけ', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await joined(server);
    const id = await idOf(operator);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => approve(operator.copy(), account, id)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409]);
    expect(sent.filter(({ to }) => to === ADDED)).toHaveLength(1);
    expect((await peopleOf(operator)).people).toHaveLength(2);
  });

  it('送れなければ、運営者の画面で分かり、次の日に送り直す', async () => {
    const { server, operator, account } = await setUpOperator();
    await joined(server);
    const failing = captureMail(() => new Response(null, { status: 500 }));
    expect((await approve(operator, account, await idOf(operator))).status).toBe(204);
    expect(failing).toHaveLength(1);
    const id = (await personOf(operator))?.removableId;
    expect((await waitingOf(operator)).unsent).toEqual([id]);
    expect((await dump()).toLowerCase()).not.toContain('added@');
    const sent = captureMail();
    server.time += DAY;
    await runDaily(server);
    expect(sent.map(({ to }) => to)).toEqual([ADDED]);
    expect((await waitingOf(operator)).unsent).toEqual([]);
  });

  it('送れない宛先が 5 つ並んでも、後ろの人への知らせを止めない', async () => {
    const { server, operator, account } = await setUpOperator();
    const emails = Array.from({ length: 5 }, (_, index) => `many-${String(index)}@example.com`);
    captureMail(() => new Response(null, { status: 500 }));
    for (const email of emails) {
      await joined(server, email);
      expect((await approve(operator, account, await idOf(operator, email))).status).toBe(204);
      server.time += 1000;
    }
    const tried = captureMail(() => new Response(null, { status: 500 }));
    server.time += DAY;
    await runDaily(server);
    expect(tried.map(({ to }) => to).sort()).toEqual(emails);
    const sent = captureMail();
    server.time += DAY;
    await runDaily(server);
    expect(sent.map(({ to }) => to).sort()).toEqual(emails);
    expect((await waitingOf(operator)).unsent).toEqual([]);
  });

  it('送れないまま外して、もう一度使えるようにしても、知らせは 1 通だけ送り直す', async () => {
    const { server, operator, account } = await setUpOperator();
    captureMail(() => new Response(null, { status: 500 }));
    await joined(server);
    await approve(operator, account, await idOf(operator));
    expect((await removeListed(operator)).status).toBe(204);
    expect(await count('notices')).toBe(0);
    await joined(server);
    await approve(operator, account, await idOf(operator));
    const sent = captureMail();
    server.time += DAY;
    await runDaily(server);
    expect(sent.map(({ to }) => to)).toEqual([ADDED]);
  });

  it('知らせの枠がなければ送らず、7 日であきらめた後も、外すまでは分かる', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_NOTICE_DAILY_LIMIT: '1',
    });
    await joined(server);
    await joined(server, DENIED);
    expect((await approve(operator, account, await idOf(operator))).status).toBe(204);
    expect((await approve(operator, account, await idOf(operator, DENIED))).status).toBe(204);
    expect(subjects(sent.filter(({ to }) => [ADDED, DENIED].includes(to)))).toEqual([SUBJECT]);
    const id = (await personOf(operator, DENIED))?.removableId;
    captureMail(() => new Response(null, { status: 500 }));
    server.time += 8 * DAY;
    await runDaily(server);
    expect((await waitingOf(operator)).unsent).toEqual([id]);
    // 外した人には送り直さず、行も残さない
    expect((await operator.post(`${PEOPLE}/remove`, { id })).status).toBe(204);
    await runDaily(server);
    expect(await count('notices')).toBe(0);
  });
});

describe('消す', () => {
  it('同じアドレスの申し込みをまとめて消し、もういなくても成功にする', async () => {
    const { sent, server, operator } = await setUpOperator();
    await joined(server);
    await joined(server);
    await joined(server, DENIED);
    const id = await idOf(operator);
    const mails = sent.length;
    expect((await operator.post(DISMISS, { id })).status).toBe(204);
    expect((await operator.post(DISMISS, { id })).status).toBe(204);
    expect((await waitingOf(operator)).people.map(({ email }) => email)).toEqual([DENIED]);
    expect(await count('waitlist')).toBe(1);
    expect(sent).toHaveLength(mails);
  });

  it('180 日たつと一覧から消え、1 日 1 回の片付けで行も消える', async () => {
    const { server, operator } = await setUpOperator();
    await joined(server);
    server.time += 180 * DAY - 1;
    await runDaily(server);
    expect(await count('waitlist')).toBe(1);
    server.time += 1;
    await runDaily(server);
    expect(await count('waitlist')).toBe(0);
    expect(operator).toBeDefined();
  });
});

// tools/deploy/config.test.ts は、この数に上限を掛けて、無料の枠に収まることを確かめる
describe('1 回で書く行の数', () => {
  it('申し込みは、消す分も入れて 3 行。使えるようにするのは、送った数の 3 行のほかに 5 行', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, operator, account } = await setUpOperator({ DB });
    // 日ごとの数の行がもうある、2 回目以降で数える
    await joined(server, 'first@example.com');
    const rowsOf = async (action: () => Promise<Response>) => {
      const before = written();
      expect((await action()).status).toBe(204);
      return written() - before;
    };
    expect(await rowsOf(() => join(server))).toBe(2);
    const first = await idOf(operator, 'first@example.com');
    expect(await rowsOf(() => operator.post(DISMISS, { id: first }))).toBe(1);
    const id = await idOf(operator);
    // 申し込みの行を消す 1 行は、申し込みに数えてある
    expect(await rowsOf(() => approve(operator, account, id))).toBe(5 + 3 + 1);
  });
});
