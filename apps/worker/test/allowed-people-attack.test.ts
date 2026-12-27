// 「使える人」を壊しにいく。外す操作の割り込み、上限と 1 日の回数の境目、ない道との見分け、壊れた行
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED,
  Browser,
  count,
  DENIED,
  dump,
  expectError,
  newAccount,
  ORIGIN,
  OTHER_ALLOWED,
  register,
  type Server,
  sessionOf,
} from './support/client.ts';
import { askChange, change, withdraw } from './support/email-change.ts';
import { beforeBatch } from './support/interrupt.ts';
import {
  add,
  ADDED,
  allow,
  PEOPLE,
  peopleOf,
  personOf,
  REMOVE,
  removeListed,
  setUpOperator,
} from './support/people.ts';
import { DAY, enter, RESET, unlock } from './support/reset.ts';

const REGISTRATION = '/api/registration';
const MINUTE = 60_000;

/** 許可を外す文の直前に 1 度だけ割り込む。batch ではないので、`beforeBatch` は使えない */
function beforeDelete(server: Server, action: () => Promise<unknown>) {
  const { DB } = server.env;
  let done = false;
  const interrupt = async () => {
    if (done) return;
    done = true;
    server.env.DB = DB;
    await action();
    server.env.DB = wrapped;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        const method = value.bind(target) as (...args: unknown[]) => unknown;
        if (key === 'bind') {
          return (...args: unknown[]) => wrap(method(...args) as D1PreparedStatement);
        }
        return async (...args: unknown[]) => {
          await interrupt();
          return method(...args);
        };
      },
    });
  const wrapped = {
    prepare: (query: string) =>
      /^delete from "allowed_people"/i.test(query) ? wrap(DB.prepare(query)) : DB.prepare(query),
    batch: (list: D1PreparedStatement[]) => DB.batch(list),
  } as unknown as D1Database;
  server.env.DB = wrapped;
  return () => {
    server.env.DB = DB;
    expect(done).toBe(true);
  };
}

const changesCounted = async () =>
  (
    await env.DB.prepare(
      "SELECT coalesce(sum(sent), 0) AS n FROM email_sends WHERE scope = 'allowed-people'",
    ).first<{ n: number }>()
  )?.n;

/** 許されていないアドレスの、切り離していないアカウントがないこと */
async function expectNoStrayAccount(operator: Browser) {
  const { people } = await peopleOf(operator);
  expect(people.filter(({ addedBy }) => addedBy === 'none')).toEqual([]);
}

describe('ない道との見分け', () => {
  const shape = async (response: Response) => [
    response.status,
    await response.text(),
    Object.fromEntries(response.headers),
  ];

  it('おかしな要求でも、運営者でない人には、ない道と同じ応答を返す', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const added = await register(server, sent, ADDED);
    const json = { Origin: ORIGIN, 'Content-Type': 'application/json' };
    const variants: [string, RequestInit][] = [
      ['', { method: 'HEAD' }],
      ['', { method: 'PUT', headers: json, body: '{}' }],
      ['', { method: 'PATCH', headers: json, body: '{}' }],
      ['', { method: 'DELETE', headers: json, body: '{}' }],
      ['', { method: 'OPTIONS' }],
      ['', { method: 'POST', headers: json, body: '{' }],
      ['', { method: 'POST', headers: json, body: 'null' }],
      ['', { method: 'POST', headers: json, body: '"'.repeat(200_000) }],
      ['', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' }],
      ['', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' } }],
      ['/remove', { method: 'POST', headers: json, body: '{' }],
      ['/remove', { method: 'GET' }],
      ['/', { method: 'GET' }],
      ['?with=operator', { method: 'GET' }],
    ];
    const before = await dump();
    for (const browser of [added.browser, new Browser(server)]) {
      for (const [suffix, init] of variants) {
        const expected = await shape(await browser.send(`/api/identity/nowhere${suffix}`, init));
        const actual = await shape(await browser.send(`${PEOPLE}${suffix}`, init));
        expect([suffix, init.method, ...actual]).toEqual([suffix, init.method, ...expected]);
      }
    }
    expect(await dump()).toBe(before);
  });

  it('退会した・止められた・期限の切れた運営者は、もう足せも外せもしない', async () => {
    const { server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const refused = async () => {
      const missing = await shape(await operator.copy().get('/api/identity/nowhere'));
      expect(await shape(await operator.copy().get(PEOPLE))).toEqual(missing);
      expect(await shape(await operator.copy().post(REMOVE, { id }))).toEqual(missing);
      expect(await shape(await add(operator.copy(), account, DENIED))).toEqual(missing);
      expect(await count('allowed_people')).toBe(1);
    };
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1').run();
    await refused();
    await env.DB.prepare('UPDATE accounts SET disabled_at = NULL').run();
    server.time += 400 * DAY;
    await refused();
    server.time -= 400 * DAY;
    expect((await withdraw(operator.copy(), account)).status).toBe(204);
    await refused();
  });
});

describe('確かめと書くの間の割り込み', () => {
  it('足す直前にログアウトしたら、書かず、回数も数えない', async () => {
    const { server, operator, account } = await setUpOperator();
    const other = operator.copy();
    const restore = beforeBatch(server, /insert into "allowed_people"/, async () => {
      expect((await other.post('/api/identity/logout')).status).toBe(204);
    });
    await expectError(await add(operator, account), 403, 'proof_rejected');
    expect(await dump()).toBe(restore());
    expect(await changesCounted()).toBe(0);
  });

  it('外す直前に登録されたら、消さない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const restore = beforeDelete(server, () => register(server, sent, ADDED));
    await expectError(await operator.post(REMOVE, { id }), 409, 'person_in_use');
    restore();
    expect([await count('accounts'), await count('allowed_people')]).toEqual([2, 1]);
    await expectNoStrayAccount(operator);
  });

  it('外す直前に、そのアドレスへの変更が済んだら、消さない', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const other = await register(server, sent, OTHER_ALLOWED);
    const requested = await askChange(other.browser, sent, ADDED);
    const restore = beforeDelete(server, async () => {
      expect((await change(other.browser, other.account, requested, ADDED)).status).toBe(204);
    });
    await expectError(await operator.post(REMOVE, { id }), 409, 'person_in_use');
    restore();
    expect(await count('allowed_people')).toBe(1);
    await expectNoStrayAccount(operator);
  });

  it('外す直前にログアウトしたら、消さず、ない道と同じに答える', async () => {
    const { server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const other = operator.copy();
    const restore = beforeDelete(server, async () => {
      expect((await other.post('/api/identity/logout')).status).toBe(204);
    });
    await expectError(await operator.post(REMOVE, { id }), 404, 'not_found');
    restore();
    expect(await count('allowed_people')).toBe(1);
  });

  it('外すのと登録を並べて送っても、許可のないアカウントは残らない', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      ALLOWED_PEOPLE_LIMIT: '20',
    });
    for (let index = 0; index < 6; index += 1) {
      const email = `race-${String(index)}@example.com`;
      await allow(operator, account, email);
      const id = (await personOf(operator, email))?.removableId;
      const registering = await enter(server, sent, email);
      const { request } = await newAccount(email);
      const send = [
        () => registering.post(REGISTRATION, request),
        () => operator.copy().post(REMOVE, { id }),
      ];
      if (index % 2 === 1) send.reverse();
      await Promise.all(send.map((call) => call()));
      await expectNoStrayAccount(operator);
    }
    // 運営者のほかは、アカウントと許可が 1 対 1
    expect((await count('accounts')) - 1).toBe(await count('allowed_people'));
  });

  it('止めた人を外した後に有効に戻しても、作り直しは申し込めず、確定もできない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    await register(server, sent, ADDED);
    server.time += 10 * MINUTE;
    const pending = await enter(server, sent, ADDED);
    expect((await pending.post(RESET)).status).toBe(204);
    server.time += 7 * DAY;
    const again = await enter(server, sent, ADDED);
    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id <> ?')
      .bind(account.request.accountId)
      .run();
    const back = await enter(server, sent);
    await sessionOf(await unlock(back, account));
    expect((await removeListed(back)).status).toBe(204);
    await env.DB.prepare('UPDATE accounts SET disabled_at = NULL').run();

    const { registrationId, accountId, authKey, recoveryKeyWrap, vault, device } = (
      await newAccount(ADDED)
    ).request;
    const body = { registrationId, accountId, authKey, recoveryKeyWrap, vault, device };
    const response = await again.post(`${REGISTRATION}/reset`, body);
    expect(response.status).toBe(403);
    expect(await count('accounts')).toBe(2);
    expect((await again.post(RESET)).status).not.toBe(204);
  });
});

describe('上限の境目', () => {
  it('ちょうどまで入り、外すと 1 人分あく。退会した人は、消えるまで数える', async () => {
    const { sent, server, operator, account } = await setUpOperator({ ALLOWED_PEOPLE_LIMIT: '3' });
    await allow(operator, account);
    await allow(operator, account, 'second@example.com');
    await expectError(
      await add(operator, account, 'third@example.com'),
      409,
      'people_limit_reached',
    );
    expect((await removeListed(operator, 'second@example.com')).status).toBe(204);
    await allow(operator, account, 'third@example.com');

    const added = await register(server, sent, ADDED);
    expect((await withdraw(added.browser, added.account)).status).toBe(204);
    await expectError(await add(operator, account, DENIED), 409, 'people_limit_reached');
    expect((await peopleOf(operator)).people).toHaveLength(3);
    server.time += 31 * DAY;
    const back = await enter(server, sent);
    await sessionOf(await unlock(back, account));
    // 消えた後も、許可の行がある間は 1 人
    await expectError(await add(back, account, DENIED), 409, 'people_limit_reached');
    expect((await removeListed(back)).status).toBe(204);
    await allow(back, account, DENIED);
  });

  it('許可から外れて退会を待つ人も、消えるまで数える', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
      ALLOWED_PEOPLE_LIMIT: '2',
    });
    const other = await register(server, sent, OTHER_ALLOWED);
    server.env.EMAIL_RECIPIENT_ALLOWLIST = ALLOWED;
    expect((await withdraw(other.browser, other.account)).status).toBe(204);
    expect(await personOf(operator, OTHER_ALLOWED)).toMatchObject({
      ...{ addedBy: 'none', state: 'leaving', removableId: null },
    });
    await expectError(await add(operator, account), 409, 'people_limit_reached');
    server.time += 31 * DAY;
    const back = await enter(server, sent);
    await sessionOf(await unlock(back, account));
    await allow(back, account);
  });

  it('残り 1 人分に、違う人を同時に足しても、入るのは 1 人', async () => {
    const { operator, account } = await setUpOperator({ ALLOWED_PEOPLE_LIMIT: '2' });
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        add(operator.copy(), account, `last-${String(index)}@example.com`),
      ),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409, 409, 409]);
    expect(await count('allowed_people')).toBe(1);
  });
});

describe('1 日の回数の境目', () => {
  const emails = (length: number) =>
    Array.from({ length }, (_, index) => `daily-${String(index)}@example.com`);

  it('断ったものは数えず、同時に足しても上限を超えない', async () => {
    const { operator, account } = await setUpOperator({
      ALLOWED_PEOPLE_DAILY_LIMIT: '3',
      ALLOWED_PEOPLE_LIMIT: '20',
    });
    await allow(operator, account);
    await expectError(await add(operator, account), 409, 'already_listed');
    await expectError(await add(operator, await newAccount(), DENIED), 403, 'proof_rejected');
    await expectError(await operator.post(PEOPLE, {}), 400, 'invalid_request');
    expect((await operator.post(REMOVE, { id: crypto.randomUUID() })).status).toBe(204);
    expect(await changesCounted()).toBe(1);

    const responses = await Promise.all(
      emails(6).map((email) => add(operator.copy(), account, email)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 204, 429, 429, 429, 429]);
    expect([await changesCounted(), await count('allowed_people')]).toEqual([3, 3]);
  });

  it('残り 1 回に、違う人を同時に外しても、外れるのは 1 人', async () => {
    const { operator, account } = await setUpOperator({
      ALLOWED_PEOPLE_DAILY_LIMIT: '4',
      ALLOWED_PEOPLE_LIMIT: '20',
    });
    for (const email of emails(3)) await allow(operator, account, email);
    const ids = (await peopleOf(operator)).people.flatMap(({ removableId }) => removableId ?? []);
    const responses = await Promise.all(ids.map((id) => operator.copy().post(REMOVE, { id })));
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 429, 429]);
    expect([await changesCounted(), await count('allowed_people')]).toEqual([4, 2]);
  });

  it('同じ人を同時に外すと、どれも成功で、数は 1 日の上限を超えない', async () => {
    const { operator, account } = await setUpOperator({ ALLOWED_PEOPLE_DAILY_LIMIT: '20' });
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => operator.copy().post(REMOVE, { id })),
    );
    expect(responses.map(({ status }) => status)).toEqual([204, 204, 204, 204, 204]);
    expect(await changesCounted()).toBeLessThanOrEqual(6);
  });

  it('日の区切りは UTC の 0 時で、直前は断り、ちょうどでまた数える', async () => {
    const { server, operator, account } = await setUpOperator({ ALLOWED_PEOPLE_DAILY_LIMIT: '1' });
    const midnight = Date.UTC(2026, 11, 27);
    server.time = midnight - 1;
    await allow(operator, account);
    await expectError(await add(operator, account, DENIED), 429, 'daily_limit_reached');
    server.time = midnight;
    await allow(operator, account, DENIED);
    // 時計が前の日に戻っても、前の日の数は残っている
    server.time = midnight - 1;
    await expectError(await add(operator, account, 'back@example.com'), 429, 'daily_limit_reached');
  });
});

describe('悪意のある入力と壊れた行', () => {
  it('引用符などを含むアドレスも、そのまま足して、見て、外せる', async () => {
    const { operator, account } = await setUpOperator();
    const email = "o'brien+%_`{x}|@example.com";
    await allow(operator, account, email);
    await expectError(await add(operator, account, email.toUpperCase()), 409, 'already_listed');
    expect((await removeListed(operator, email)).status).toBe(204);
    expect(await count('allowed_people')).toBe(0);
  });

  it('宛先をまぜた形や長すぎるもの、ID でないものは、400 で何も書かない', async () => {
    const { operator, account } = await setUpOperator();
    const { authKey } = account.request;
    const before = await dump();
    for (const email of [
      'a@example.com\r\nBcc: b@example.com',
      '"a"<b@example.com>',
      'a@example.com;b@example.com',
      `${'a'.repeat(65)}@example.com`,
      `a@${'b'.repeat(250)}.com`,
      'ａ@example.com',
      '',
    ]) {
      await expectError(await operator.post(PEOPLE, { authKey, email }), 400, 'invalid_request');
    }
    for (const body of [{ id: "' OR 1=1 --" }, { id: [] }, { id: null }, { id: 1 }]) {
      await expectError(await operator.post(REMOVE, body), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
  });

  it('暗号文を行の間で入れ替えられたら、開かない', async () => {
    const { operator, account } = await setUpOperator();
    await allow(operator, account);
    await allow(operator, account, DENIED);
    await env.DB.prepare(
      'UPDATE allowed_people SET email_ciphertext = (SELECT email_ciphertext FROM allowed_people AS o WHERE o.id <> allowed_people.id)',
    ).run();
    const response = await operator.get(PEOPLE);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('@');
  });

  it('鍵の版がない行があっても、足す・外す・コードの申し込みは使える', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    await env.DB.prepare('UPDATE allowed_people SET email_key_version = 9').run();
    await allow(operator, account, DENIED);
    await new Browser(server).requestCode(ADDED);
    expect(sent.at(-1)?.to).toBe(ADDED);
    expect((await operator.post(REMOVE, { id })).status).toBe(204);
    expect((await peopleOf(operator)).people.map(({ email }) => email)).toEqual([ALLOWED, DENIED]);
  });
});
