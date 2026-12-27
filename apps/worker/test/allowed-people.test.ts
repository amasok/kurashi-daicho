// 運営者が、登録できる人を画面から足す・外す (docs/stage-2.md の「許可リスト」)
import { accountResponseSchema } from '@torisetsu/contract/identity';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addPasskey,
  ALLOWED,
  Browser,
  count,
  DENIED,
  dump,
  expectError,
  newAccount,
  OTHER_ALLOWED,
  register,
  sessionOf,
} from './support/client.ts';
import { askChange, change, CHANGE_CODES, withdraw } from './support/email-change.ts';
import { beforeBatch } from './support/interrupt.ts';
import { meteredD1 } from './support/metered.ts';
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
import { DAY, enter, RESET, runDaily, subjects, unlock } from './support/reset.ts';

const MINUTE = 60_000;
const REGISTRATION = '/api/registration';

describe('できる人', () => {
  it('運営者でない人には、要求の中身によらず、ない道と同じ応答を返し、何も書かない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    await allow(operator, account, DENIED);
    const added = await register(server, sent, ADDED);
    const id = (await personOf(operator, DENIED))?.removableId;

    // 鍵待ちの運営者・登録の途中の人・ログインしていない人も、同じ
    server.time += 10 * MINUTE;
    const pending = await enter(server, sent);
    const registering = await enter(server, sent, DENIED);
    const before = await dump();
    for (const [browser, authKey] of [
      [added.browser, added.account.request.authKey],
      [added.browser, account.request.authKey],
      [pending, account.request.authKey],
      [registering, account.request.authKey],
      [new Browser(server), account.request.authKey],
    ] as const) {
      const missing = await browser.get('/api/identity/nowhere');
      const shape = async (response: Response) => [
        response.status,
        await response.text(),
        Object.fromEntries(response.headers),
      ];
      const expected = await shape(missing);
      expect(expected[0]).toBe(404);
      expect(await shape(await browser.get(PEOPLE))).toEqual(expected);
      for (const body of [{ authKey, email: 'new@example.com' }, {}, { email: 1 }]) {
        expect(await shape(await browser.post(PEOPLE, body))).toEqual(expected);
      }
      for (const body of [{ id }, {}]) {
        expect(await shape(await browser.post(REMOVE, body))).toEqual(expected);
      }
    }
    expect(await dump()).toBe(before);
  });

  it('運営者かどうかは、頼まれたときに、運営者にだけ伝える', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const added = await register(server, sent, ADDED);
    const ask = async (browser: Browser, query = '') =>
      accountResponseSchema.parse(
        await (await browser.get(`/api/identity/account${query}`)).json(),
      );
    expect(await ask(operator, '?with=operator')).toEqual({ email: ALLOWED, operator: true });
    // 前の版の画面は、知らない項目を読めない
    expect(await ask(operator)).toEqual({ email: ALLOWED });
    expect(await ask(added.browser, '?with=operator')).toEqual({ email: ADDED });
  });

  it('運営者かどうかを、いまのアドレスと秘密の値で、要求のたびに確かめる', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    server.env.EMAIL_RECIPIENT_ALLOWLIST = ADDED;
    await expectError(await operator.get(PEOPLE), 404, 'not_found');
    server.env.EMAIL_RECIPIENT_ALLOWLIST = ALLOWED;
    expect((await peopleOf(operator)).people).toHaveLength(2);

    // 画面から足したアドレスに変えると、運営者ではなくなる
    const requested = await askChange(operator, sent, ADDED);
    expect((await change(operator, account, requested, ADDED)).status).toBe(204);
    await expectError(await operator.get(PEOPLE), 404, 'not_found');
    await expectError(await add(operator, account, DENIED), 404, 'not_found');
  });

  it('秘密の値に同じアドレスを重ねて書いても、1 人として並べる', async () => {
    const { server, operator } = await setUpOperator();
    server.env.EMAIL_RECIPIENT_ALLOWLIST = `${ALLOWED},${ALLOWED.toUpperCase()}`;
    expect((await peopleOf(operator)).people.map(({ email }) => email)).toEqual([ALLOWED]);
  });

  it('作り直しで切り離された前のアカウントは、同じアドレスでも運営者ではない', async () => {
    const { server, operator, account } = await setUpOperator();
    // 残しておく間なので、セッションは使える
    await env.DB.prepare("UPDATE accounts SET detached_at = ?, detached_by = 'reset'")
      .bind(server.time)
      .run();
    expect((await operator.get('/api/identity/account')).status).toBe(200);
    await expectError(await operator.get(PEOPLE), 404, 'not_found');
    await expectError(await add(operator, account), 404, 'not_found');
  });

  it('秘密の値が空なら、だれも運営者ではない', async () => {
    const { server, operator } = await setUpOperator();
    server.env.EMAIL_RECIPIENT_ALLOWLIST = '';
    await expectError(await operator.get(PEOPLE), 404, 'not_found');
  });
});

describe('足す', () => {
  it('足した人が、登録し、知らせを受け、作り直しとアドレスの変更もできる', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    expect((await new Browser(server).requestCode(ADDED)).length).toBeGreaterThan(0);
    expect(sent.filter(({ to }) => to === ADDED)).toEqual([]);

    await allow(operator, account, ' Added@Example.com ');
    // サーバーから相手に知らせない
    expect(sent.filter(({ to }) => to === ADDED)).toEqual([]);
    expect(await personOf(operator)).toMatchObject({ addedBy: 'screen', state: 'waiting' });

    const added = await register(server, sent, ADDED);
    expect(await personOf(operator)).toEqual({
      ...{ email: ADDED, addedBy: 'screen' },
      ...{ state: 'using', removableId: null },
    });

    await addPasskey(added.browser, added.account);
    expect(subjects(sent.filter(({ to }) => to === ADDED))).toHaveLength(1);

    server.time += 10 * MINUTE;
    const pending = await enter(server, sent, ADDED);
    expect((await pending.post(RESET)).status).toBe(204);
    expect(subjects(sent.filter(({ to }) => to === ADDED))).toHaveLength(2);
    await sessionOf(await unlock(pending, added.account));

    await allow(operator, account, DENIED);
    const requested = await askChange(added.browser, sent, DENIED);
    expect((await change(added.browser, added.account, requested, DENIED)).status).toBe(204);
    // 前のアドレスは、また「まだ登録していない」人に戻り、外せる
    expect(await personOf(operator, DENIED)).toMatchObject({ state: 'using', removableId: null });
    expect(await personOf(operator)).toMatchObject({ state: 'waiting' });
    expect((await removeListed(operator)).status).toBe(204);
    expect((await added.browser.get('/api/identity/account')).status).toBe(200);
  });

  it('作り直した人も、使っている人のままで、人数は増えない', async () => {
    const { sent, server, operator, account } = await setUpOperator({ ALLOWED_PEOPLE_LIMIT: '2' });
    await allow(operator, account);
    await register(server, sent, ADDED);
    const pending = await enter(server, sent, ADDED);
    expect((await pending.post(RESET)).status).toBe(204);
    server.time += 7 * DAY;
    const again = await enter(server, sent, ADDED);
    const { registrationId, accountId, authKey, recoveryKeyWrap, vault, device } = (
      await newAccount(ADDED)
    ).request;
    const body = { registrationId, accountId, authKey, recoveryKeyWrap, vault, device };
    await sessionOf(await again.post('/api/registration/reset', body));
    const { people } = await peopleOf(operator);
    expect(people.map(({ email, state }) => [email, state])).toEqual([
      [ALLOWED, 'using'],
      [ADDED, 'using'],
    ]);
  });

  it('鍵の証しが違えば断り、何も書かない', async () => {
    const { operator, account } = await setUpOperator();
    const stranger = await newAccount();
    const before = await dump();
    await expectError(await add(operator, stranger), 403, 'proof_rejected');
    for (const body of [
      { email: ADDED },
      { authKey: account.request.authKey, email: 'アドレスではない' },
      { authKey: account.request.authKey, email: `${ADDED},${DENIED}` },
      { authKey: account.request.authKey, email: ADDED, role: 'operator' },
    ]) {
      await expectError(await operator.post(PEOPLE, body), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
  });

  it('もう許している人・大文字と小文字の違いは、増やさずに断る', async () => {
    const { operator, account } = await setUpOperator();
    await allow(operator, account);
    const before = await dump();
    for (const email of [ADDED, ' ADDED@example.COM', ALLOWED, ALLOWED.toUpperCase()]) {
      await expectError(await add(operator, account, email), 409, 'already_listed');
    }
    expect(await dump()).toBe(before);
  });

  it('アドレスを、読める形で置かない', async () => {
    const { operator, account } = await setUpOperator();
    await allow(operator, account);
    expect(await count('allowed_people')).toBe(1);
    expect((await dump()).toLowerCase()).not.toContain('added@');
  });
});

describe('人数の上限', () => {
  it('コマンドで入れた人・足した人・使っている人を、重なりを除いて数える', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
      ALLOWED_PEOPLE_LIMIT: '3',
    });
    await register(server, sent, OTHER_ALLOWED);
    // 許可から外しても、アカウントが使える間は 1 人と数える
    server.env.EMAIL_RECIPIENT_ALLOWLIST = ALLOWED;
    expect(await personOf(operator, OTHER_ALLOWED)).toEqual({
      ...{ email: OTHER_ALLOWED, addedBy: 'none' },
      ...{ state: 'using', removableId: null },
    });
    await allow(operator, account);
    expect(await peopleOf(operator)).toMatchObject({ limit: 3, people: { length: 3 } });
    await expectError(await add(operator, account, DENIED), 409, 'people_limit_reached');
    // もう数えている人なら、上限でも許せる
    await allow(operator, account, OTHER_ALLOWED);
    expect((await peopleOf(operator)).people).toHaveLength(3);
  });

  it('秘密の値だけで超えていても、使っている人は止めず、足すことだけを断る', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED},${DENIED}`,
      ALLOWED_PEOPLE_LIMIT: '1',
    });
    await expectError(await add(operator, account), 409, 'people_limit_reached');
    await register(server, sent, OTHER_ALLOWED);
    expect((await peopleOf(operator)).people).toHaveLength(3);
  });

  it('同時に足しても、上限を超えず、同じ人は 1 度だけ入る', async () => {
    const { operator, account } = await setUpOperator({ ALLOWED_PEOPLE_LIMIT: '4' });
    const same = await Promise.all(Array.from({ length: 5 }, () => add(operator.copy(), account)));
    expect(same.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409, 409]);
    const many = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        add(operator.copy(), account, `many-${String(index)}@example.com`),
      ),
    );
    expect(many.filter(({ status }) => status === 204)).toHaveLength(2);
    expect((await peopleOf(operator)).people).toHaveLength(4);
  });
});

describe('外す', () => {
  it('外した人には、コードが届かない。申し込みの応答は変わらない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const shape = async (email: string) => {
      const response = await new Browser(server).post('/api/identity/email-codes', { email });
      const { requestId } = await response.json<{ requestId: string }>();
      return [response.status, requestId.length];
    };
    const before = await shape(ADDED);
    expect(sent.at(-1)?.to).toBe(ADDED);
    expect((await removeListed(operator)).status).toBe(204);
    const mails = sent.length;
    expect(await shape(ADDED)).toEqual(before);
    expect(sent).toHaveLength(mails);
    expect((await peopleOf(operator)).people.map(({ email }) => email)).toEqual([ALLOWED]);
  });

  it('外す前に届いたコードでも、入り直しも登録もできない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const registering = await enter(server, sent, ADDED);
    const late = new Browser(server);
    const requestId = await late.requestCode(ADDED);
    const code = sent.at(-1)?.code ?? '';
    expect((await removeListed(operator)).status).toBe(204);
    await expectError(await late.verify(requestId, code), 400, 'code_rejected');
    const { request } = await newAccount(ADDED);
    await expectError(await registering.post(REGISTRATION, request), 403, 'forbidden');
    expect(await count('accounts')).toBe(1);
  });

  it('使っている人・退会して消えるのを待つ人は外せない。消えた後と、止めた後は外せる', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const id = (await personOf(operator))?.removableId;
    const added = await register(server, sent, ADDED);
    const inUse = async () => {
      const before = await dump();
      await expectError(await operator.post(REMOVE, { id }), 409, 'person_in_use');
      expect(await dump()).toBe(before);
    };
    await inUse();
    expect((await withdraw(added.browser, added.account)).status).toBe(204);
    expect(await personOf(operator)).toMatchObject({ state: 'leaving', removableId: null });
    await inUse();

    await env.DB.prepare('UPDATE accounts SET disabled_at = 1 WHERE id = ?')
      .bind(added.account.request.accountId)
      .run();
    expect(await personOf(operator)).toMatchObject({ state: 'stopped', removableId: id });
    await env.DB.prepare('UPDATE accounts SET disabled_at = NULL').run();

    server.time += 31 * DAY;
    const back = await enter(server, sent);
    await sessionOf(await unlock(back, account));
    expect(await personOf(back)).toMatchObject({ state: 'waiting', removableId: id });
    expect((await back.post(REMOVE, { id })).status).toBe(204);
    // 応答が届かずに送り直しても、成功にする
    expect((await back.post(REMOVE, { id })).status).toBe(204);
  });

  it('登録と外すのが重なっても、許可のないアカウントも、使っている人の外れた許可も残さない', async () => {
    const { sent, server, operator, account } = await setUpOperator();
    await allow(operator, account);
    const registering = await enter(server, sent, ADDED);
    const { request } = await newAccount(ADDED);
    const restore = beforeBatch(server, /insert into "accounts"/, async () => {
      expect((await removeListed(operator)).status).toBe(204);
    });
    await registering.post(REGISTRATION, request);
    const after = restore();
    expect(await dump()).toBe(after);
    expect([await count('accounts'), await count('allowed_people')]).toEqual([1, 0]);
  });

  it('アドレスの変更と外すのが重なっても、外したアドレスに変えさせない', async () => {
    const { sent, server, operator, account } = await setUpOperator({
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    await allow(operator, account);
    const other = await register(server, sent, OTHER_ALLOWED);
    const requested = await askChange(other.browser, sent, ADDED);
    const restore = beforeBatch(server, /update "accounts"/, async () => {
      expect((await removeListed(operator)).status).toBe(204);
    });
    const response = await change(other.browser, other.account, requested, ADDED);
    expect(response.status).toBe(403);
    expect(await dump()).toBe(restore());
  });
});

describe('許可の有無を知らせない', () => {
  it('コードの申し込みとアドレスの変更で、書く行も読む回数も、応答も変わらない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const statements: string[] = [];
    const counting = {
      prepare: (query: string) => {
        statements.push(query);
        return DB.prepare(query);
      },
      batch: (list: D1PreparedStatement[]) => DB.batch(list),
    } as unknown as D1Database;
    const { server, operator, account } = await setUpOperator({
      DB: counting,
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
    });
    await allow(operator, account);
    const observe = async (email: string) => {
      const [rows, from] = [written(), statements.length];
      const code = await new Browser(server).post('/api/identity/email-codes', { email });
      const asked = await operator.post(CHANGE_CODES, { email });
      return {
        status: [code.status, asked.status],
        rows: written() - rows,
        statements: statements.slice(from),
      };
    };
    await observe('first@example.com');
    const [command, screen, none] = [
      await observe(OTHER_ALLOWED),
      await observe(ADDED),
      await observe(DENIED),
    ];
    expect(command).toEqual(none);
    expect(screen).toEqual(none);
    expect(none.statements.filter((query) => query.includes('allowed_people'))).toHaveLength(2);
  });
});

describe('1 日の書き込み', () => {
  it('足すのは 3 行、外すのは 2 行で、合わせて 1 日の数で断り、次の日にはまたできる', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, sent, operator, account } = await setUpOperator({
      DB,
      ALLOWED_PEOPLE_DAILY_LIMIT: '4',
    });
    const rowsOf = async (action: () => Promise<Response>) => {
      const before = written();
      expect((await action()).status).toBe(204);
      return written() - before;
    };
    const rows = [
      await rowsOf(() => add(operator, account)),
      await rowsOf(() => removeListed(operator)),
      await rowsOf(() => add(operator, account)),
      await rowsOf(() => add(operator, account, DENIED)),
    ];
    expect(rows).toEqual([3, 2, 3, 3]);

    const [before, ids] = [written(), (await personOf(operator))?.removableId];
    await expectError(await add(operator, account, 'more@example.com'), 429, 'daily_limit_reached');
    await expectError(await operator.post(REMOVE, { id: ids }), 429, 'daily_limit_reached');
    expect(written() - before).toBe(0);

    server.time += 2 * DAY;
    // 数えた行は、期限が過ぎたら片付ける
    const counters = await count('email_sends', "scope = 'allowed-people'");
    await runDaily(server);
    expect([counters, await count('email_sends', "scope = 'allowed-people'")]).toEqual([1, 0]);
    const back = await enter(server, sent);
    await sessionOf(await unlock(back, account));
    expect((await back.post(REMOVE, { id: ids })).status).toBe(204);
  });
});
