// 1 人が知らせのメールの枠を使い切っても、ほかの人の知らせと、大事な知らせは届く (docs/stage-2.md)
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  type Account,
  addPasskey,
  ALLOWED,
  type Browser,
  captureMail,
  count,
  OTHER_ALLOWED,
  register,
  Server,
} from './support/client.ts';
import { askChange, change, withdraw } from './support/email-change.ts';
import { DAY, enter, RESET, resetOf, runDaily } from './support/reset.ts';

const HOUR = 60 * 60_000;
const THIRD = 'third@example.com';
const CHANGED = 'くらし台帳のメールアドレスを変えました';
const REMOVE_PASSKEY = '/api/identity/passkeys/remove';
/** 本番と同じ数 */
const LIMITS = {
  EMAIL_RECIPIENT_ALLOWLIST: [ALLOWED, OTHER_ALLOWED, THIRD].join(),
  EMAIL_NOTICE_DAILY_LIMIT: '8',
  EMAIL_NOTICE_MONTHLY_LIMIT: '240',
};

function setUp() {
  const sent = captureMail();
  const server = new Server(LIMITS);
  server.time = Date.UTC(2026, 11, 2, 3);
  /** コードを除いて、その人に届いた件名 */
  const noticesTo = (email: string) =>
    sent.filter(({ to, code }) => to === email && code === '').map(({ body }) => body.subject);
  return { sent, server, noticesTo };
}

/** パスキーの追加と削除を、できるだけ繰り返す */
async function flood(browser: Browser, account: Account) {
  const { authKey } = account.request;
  for (let index = 0; index < 10; index += 1) {
    const { authenticator } = await addPasskey(browser, account);
    const passkeyId = authenticator.id;
    expect((await browser.post(REMOVE_PASSKEY, { authKey, passkeyId })).status).toBe(204);
  }
}

/** 上限を置く前に溜まった分も含めて、100 回送った後と同じ数だけ溜める */
async function pile({ request }: Account, now: number) {
  await env.DB.prepare(
    `INSERT INTO notices WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100)
     SELECT 'old-' || i, ?1, CASE i % 2 WHEN 0 THEN 'passkey-added' ELSE 'email-changed' END, ?2 + i, ?2 + ?3, NULL, NULL FROM n`,
  )
    .bind(request.accountId, now - HOUR, 7 * DAY)
    .run();
}

/** その日の、すぐに送れる枠がもうない */
const spendToday = (now: number) =>
  env.DB.prepare("INSERT OR REPLACE INTO email_sends VALUES ('notice', ?, 6, 0, ?)")
    .bind(`day:${new Date(now).toISOString().slice(0, 10)}`, now + DAY)
    .run();

describe('ほかの人が枠を使い切ったとき', () => {
  it('1 人に送るのは 1 日 3 通までで、残りは次の日から届く', async () => {
    const { sent, server, noticesTo } = setUp();
    const { browser, account } = await register(server, sent);
    await flood(browser, account);
    expect(noticesTo(ALLOWED)).toHaveLength(3);
    await runDaily(server, server.time + HOUR);
    expect(noticesTo(ALLOWED)).toHaveLength(3);
    await runDaily(server, server.time + DAY);
    expect(noticesTo(ALLOWED)).toHaveLength(6);
  });

  it.each(['すぐに送る枠が残っている', '毎日、先に使い切られる'])(
    'メールアドレスを変えた知らせが、前のアドレスに届く (%s)',
    async (state) => {
      const { sent, server, noticesTo } = setUp();
      const attacker = await register(server, sent, OTHER_ALLOWED);
      const victim = await register(server, sent);
      await pile(attacker.account, server.time);
      await flood(attacker.browser, attacker.account);
      const spent = state === '毎日、先に使い切られる';
      if (spent) await spendToday(server.time);
      const requested = await askChange(victim.browser, sent, THIRD);
      const response = await change(victim.browser, victim.account, requested, THIRD);
      expect(response.status).toBe(204);
      expect(noticesTo(ALLOWED)).toEqual(spent ? [] : [CHANGED]);
      await runDaily(server, server.time + HOUR);
      expect(noticesTo(ALLOWED)).toEqual([CHANGED]);
    },
  );

  it('作り直しの申し込みの知らせも届き、待つ日数を数え始める', async () => {
    const { sent, server, noticesTo } = setUp();
    const attacker = await register(server, sent, OTHER_ALLOWED);
    await register(server, sent);
    await pile(attacker.account, server.time);
    await flood(attacker.browser, attacker.account);
    await spendToday(server.time);
    const pending = await enter(server, sent);
    expect((await pending.post(RESET)).status).toBe(204);
    expect(await resetOf(pending)).toEqual({ phase: 'requested' });
    server.time += HOUR;
    await runDaily(server);
    expect(noticesTo(ALLOWED)).toHaveLength(1);
    expect(await resetOf(await enter(server, sent))).toMatchObject({ phase: 'waiting' });
  });

  it('ふつうの知らせも、アカウントごとに順番に送る', async () => {
    const { sent, server, noticesTo } = setUp();
    const attacker = await register(server, sent, OTHER_ALLOWED);
    const victim = await register(server, sent);
    await flood(attacker.browser, attacker.account);
    await spendToday(server.time);
    await addPasskey(victim.browser, victim.account);
    expect(noticesTo(ALLOWED)).toEqual([]);
    await runDaily(server, server.time + HOUR);
    expect(noticesTo(ALLOWED)).toEqual(['くらし台帳にパスキーを追加しました']);
  });
});

describe('アドレスの変更を毎日繰り返されたとき', () => {
  it('ほかの人のふつうの知らせも、本人の退会の知らせも届く', async () => {
    const { sent, server, noticesTo } = setUp();
    const attacker = await register(server, sent, OTHER_ALLOWED);
    const victim = await register(server, sent);
    let to = THIRD;
    for (let index = 0; index < 24; index += 1) {
      if (index % 9 === 8) server.time += DAY;
      const requested = await askChange(attacker.browser, sent, to);
      const response = await change(attacker.browser, attacker.account, requested, to);
      expect(response.status).toBe(204);
      to = to === THIRD ? OTHER_ALLOWED : THIRD;
      server.time += 10 * 60_000;
    }
    await flood(attacker.browser, attacker.account);
    expect(await count('notices', "kind = 'email-changed'")).toBeGreaterThan(10);
    await spendToday(server.time);
    await addPasskey(victim.browser, victim.account);
    expect((await withdraw(attacker.browser, attacker.account)).status).toBe(204);
    expect(noticesTo(ALLOWED)).toEqual([]);
    await runDaily(server, server.time + HOUR);
    expect(noticesTo(ALLOWED)).toEqual(['くらし台帳にパスキーを追加しました']);
    await runDaily(server, server.time + DAY);
    expect(await count('notices', "kind = 'withdrawn'")).toBe(0);
  });
});

describe('本人のアカウントで、先に上限まで使われたとき', () => {
  it('メールアドレスの変更と退会の知らせは、すぐに届く', async () => {
    const { sent, server, noticesTo } = setUp();
    const { browser, account } = await register(server, sent);
    await flood(browser, account);
    const before = noticesTo(ALLOWED).length;
    const requested = await askChange(browser, sent, THIRD);
    expect((await change(browser, account, requested, THIRD)).status).toBe(204);
    expect(noticesTo(ALLOWED).slice(before)).toEqual([CHANGED]);
    expect((await withdraw(browser, account)).status).toBe(204);
    expect(noticesTo(THIRD)).toHaveLength(1);
  });

  it('毎日アドレスを変えられても、はじめのアドレスへの知らせは届く', async () => {
    const { sent, server, noticesTo } = setUp();
    const { browser, account } = await register(server, sent);
    await spendToday(server.time);
    let to = OTHER_ALLOWED;
    for (let index = 0; index < 4; index += 1) {
      const requested = await askChange(browser, sent, to);
      expect((await change(browser, account, requested, to)).status).toBe(204);
      to = to === THIRD ? OTHER_ALLOWED : THIRD;
      server.time += 10 * 60_000;
    }
    expect(noticesTo(ALLOWED)).toEqual([]);
    await runDaily(server, server.time + HOUR);
    expect(noticesTo(ALLOWED)).toEqual([CHANGED]);
  });
});

it('1 日と 1 か月の全体の数は、送り直しでも超えない', async () => {
  const { sent, server } = setUp();
  const people = [
    await register(server, sent),
    await register(server, sent, OTHER_ALLOWED),
    await register(server, sent, THIRD),
  ];
  for (const { browser, account } of people) await flood(browser, account);
  const notices = () => sent.filter(({ code }) => code === '').length;
  // すぐに送るふつうの知らせは半分まで。残りは、大事な知らせと、送り直しに取っておく
  expect(notices()).toBe(4);
  await runDaily(server, server.time + HOUR);
  await runDaily(server, server.time + 2 * HOUR);
  expect(notices()).toBe(8);
  expect(await count('notices')).toBe(60 - 8);
});
