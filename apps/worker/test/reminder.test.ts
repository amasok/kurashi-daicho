// 期限の通知の API と、朝に送る処理 (docs/stage-7.md)
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addPasskey,
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  openHousehold,
  OTHER_ALLOWED,
  register,
  Server,
  sessionOf,
} from './support/client.ts';
import { Library } from './support/library.ts';
import {
  addDevices,
  endpointOf,
  first,
  pushService,
  putDays,
  REMINDER,
  runAt,
  second,
  send,
  storedDays,
  subscribe,
  SUBSCRIPTION,
  view,
} from './support/reminder.ts';
import { DAY, runDaily } from './support/reset.ts';
import { admit, type Person, setUp as setUpShared } from './support/household.ts';

// 日本の 2026-12-26 の昼
const TODAY = '2026-12-26';
const TOMORROW = '2026-12-27';

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = new Server(overrides);
  const { browser, account } = await register(server, sent);
  const vault = account.request.vault.id;
  return { sent, server, browser, account, vault, accountId: account.request.accountId };
}

/** 宛先を入れて、知らせる日を置く */
async function ready(days = [TOMORROW]) {
  const made = await setUp();
  expect((await subscribe(made.browser, 'phone')).status).toBe(204);
  expect((await putDays(made.browser, made.vault, days)).status).toBe(204);
  return made;
}

const ok = async (response: Promise<Response>) => {
  expect((await response).status).toBe(204);
};

describe('宛先', () => {
  it('入れて、見て、切った保管庫を替えて、消せる。宛先は、読める形では置かない', async () => {
    const { browser, vault } = await setUp();
    expect(await view(browser)).toEqual({
      enabled: true,
      publicKey: env.VAPID_PUBLIC_KEY,
      subscription: null,
      vaults: [{ id: vault, wanted: false, current: null }],
    });
    await ok(subscribe(browser, 'phone'));
    expect(await view(browser)).toMatchObject({
      subscription: { mutedVaultIds: [] },
      vaults: [{ wanted: true, current: null }],
    });
    expect(await dump()).not.toContain('push.apple.com');

    await ok(subscribe(browser, 'phone', [vault]));
    expect(await view(browser)).toMatchObject({
      subscription: { mutedVaultIds: [vault] },
      vaults: [{ wanted: false }],
    });
    expect(await count('push_subscriptions')).toBe(1);
    await ok(send(browser, 'DELETE', SUBSCRIPTION));
    expect((await view(browser)).subscription).toBeNull();
  });

  it('決まったホストのほかの宛先と、おかしな形を断る', async () => {
    const { browser, vault } = await setUp();
    const endpoint = endpointOf('phone');
    for (const body of [
      { endpoint: 'https://push.apple.com.example/a', mutedVaultIds: [] },
      { endpoint: 'https://127.0.0.1/a', mutedVaultIds: [] },
      { endpoint },
      { endpoint, mutedVaultIds: [vault, vault] },
      { endpoint, mutedVaultIds: ['%'] },
      { endpoint, mutedVaultIds: [], extra: 1 },
    ]) {
      await expectError(await send(browser, 'PUT', SUBSCRIPTION, body), 400, 'invalid_request');
    }
    expect([await count('push_subscriptions'), await count('reminder_counts')]).toEqual([0, 0]);
  });

  it('「覚えない」端末では使えない。セッションがなければ何もできない', async () => {
    const { sent, server, account } = await setUp();
    const guest = new Browser(server);
    const session = await guest.signIn(sent);
    await expectError(await guest.get(REMINDER), 403, 'forbidden');
    if (session.state === 'registration') throw new Error('unexpected');
    const { authKey } = account.request;
    await sessionOf(await guest.post('/api/identity/unlock/auth-key', { authKey, device: null }));
    expect((await view(guest)).subscription).toBeNull();
    await expectError(await subscribe(guest, 'phone'), 403, 'forbidden');
    await ok(send(guest, 'DELETE', SUBSCRIPTION));
    await expectError(await subscribe(new Browser(server), 'phone'), 401, 'unauthenticated');
  });

  it('1 人 10 台まで。超えたら、古いものから消す', async () => {
    const { browser, accountId } = await setUp();
    const names = Array.from({ length: 10 }, (_, index) => `old${String(index)}`);
    await addDevices(accountId, names, TODAY);
    await ok(subscribe(browser, 'phone'));
    expect(await count('push_subscriptions')).toBe(10);
    // いちばん古い 1 台だけが消えた
    expect(await count('push_subscriptions', 'created_at = 0')).toBe(0);
    expect(await count('push_subscriptions', 'created_at = 1')).toBe(1);
  });

  it.each(['ログアウト', '端末を外す', 'ほかをすべてログアウト', '退会'])(
    '%s で、宛先も消える',
    async (how) => {
      const { sent, server, browser, account } = await ready();
      const { authKey, device } = account.request;
      const passkey = await addPasskey(browser, account);
      if (how === 'ログアウト') await ok(browser.post('/api/identity/logout'));
      if (how === '退会') await ok(browser.post('/api/identity/withdraw', { authKey }));
      if (how === '端末を外す') {
        await ok(browser.post('/api/identity/devices/remove', { authKey, deviceId: device?.id }));
      }
      if (how === 'ほかをすべてログアウト') {
        // セッションの切れた端末の宛先も消える
        await env.DB.prepare('DELETE FROM sessions').run();
        const other = new Browser(server);
        await other.logInWithPasskey(passkey.authenticator, account.request.accountId);
        await other.post('/api/identity/unlock/auth-key', { authKey, device: null });
        await ok(other.post('/api/identity/sessions/end-others', { authKey }));
      }
      expect(sent.length).toBeGreaterThan(0);
      expect(await count('push_subscriptions')).toBe(0);
    },
  );
});

describe('知らせる日', () => {
  it('通知を受ける人がいなければ置かない', async () => {
    const { browser, vault } = await setUp();
    await expectError(await putDays(browser, vault, [TOMORROW]), 409, 'reminder_not_wanted');
    await ok(subscribe(browser, 'phone', [vault]));
    await expectError(await putDays(browser, vault, [TOMORROW]), 409, 'reminder_not_wanted');
    expect(await count('reminder_days')).toBe(0);
  });

  it('範囲と並びを確かめる。昨日から、2 年と 1 日先まで', async () => {
    const { browser, vault } = await ready([]);
    for (const days of [
      ['2026-12-24'],
      ['2028-12-28'],
      [TOMORROW, TODAY],
      [TOMORROW, TOMORROW],
      ['2027-02-29'],
      ['2027-1-1'],
      ['2027-01-01"'],
    ]) {
      await expectError(await putDays(browser, vault, days), 400, 'invalid_request');
    }
    await ok(putDays(browser, vault, ['2026-12-25', '2028-12-27']));
  });

  it('2 年分の毎日を受け取れる', async () => {
    const { browser, vault } = await ready([]);
    const days = Array.from({ length: 731 }, (_, index) =>
      new Date(Date.parse(TODAY) + index * DAY).toISOString().slice(0, 10),
    );
    await ok(putDays(browser, vault, days));
    expect(await storedDays(vault)).toEqual(days);
  });

  it('古い番号と、まだない番号を断る。世代が変わったら、番号を比べない', async () => {
    const { server, browser, account, vault } = await ready([]);
    const library = new Library(browser, account);
    await library.add();
    await library.add();
    const put = (change: number, generation = 1, from = browser) =>
      putDays(from, vault, [TOMORROW], { change, generation });
    await expectError(await put(3), 409, 'version_conflict');
    await ok(put(2));
    await ok(put(2));
    await expectError(await put(1), 409, 'version_conflict');
    await expectError(await put(2, 2), 409, 'generation_changed');
    expect((await view(browser)).vaults[0]?.current).toEqual({ generation: 1, change: 2 });

    const next = new Server({ LIBRARY_GENERATION: '2' });
    next.time = server.time;
    const restored = new Browser(next);
    for (const [name, value] of browser.cookies) restored.cookies.set(name, value);
    await ok(put(1, 2, restored));
    expect((await view(restored)).vaults[0]?.current).toEqual({ generation: 2, change: 1 });
  });

  it('書き直しても、3 日前までの日は残す。それより前は落とす', async () => {
    const days = ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2027-01-20'];
    const { server, browser, vault } = await ready(days);
    // 日本の 2026-12-30
    server.time += 4 * DAY;
    await ok(putDays(browser, vault, ['2027-02-01']));
    expect(await storedDays(vault)).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2027-02-01',
    ]);
    // 昨日を送ってきても、重ならない。空にしても、残す日はそのまま
    await ok(putDays(browser, vault, ['2026-12-29', '2027-02-01']));
    expect(await storedDays(vault)).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2027-02-01',
    ]);
    await ok(putDays(browser, vault, []));
    expect(await storedDays(vault)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29']);
    server.time += 4 * DAY;
    await ok(putDays(browser, vault, []));
    expect(await storedDays(vault)).toEqual([]);
  });

  it('1 つの保管庫は 1 日 20 回まで。アプリ全体の上限でも、書かずに断る。次の日には書ける', async () => {
    const { server, browser, vault } = await ready();
    for (let times = 1; times < 20; times += 1) await ok(putDays(browser, vault, [TOMORROW]));
    await expectError(await putDays(browser, vault, []), 429, 'daily_limit_reached');
    expect(await storedDays(vault)).toEqual([TOMORROW]);
    server.time += DAY;
    await ok(putDays(browser, vault, [TOMORROW]));
  });

  it('アプリ全体の 1 日の上限', async () => {
    const limits = { REMINDER_DAYS_DAILY_LIMIT: '1', PUSH_SUBSCRIPTION_DAILY_LIMIT: '1' };
    const { browser, vault } = await setUp(limits);
    await ok(subscribe(browser, 'phone'));
    await expectError(await subscribe(browser, 'other'), 429, 'daily_limit_reached');
    await ok(putDays(browser, vault, [TOMORROW]));
    await expectError(await putDays(browser, vault, []), 429, 'daily_limit_reached');
  });

  it('見るだけの人の日付と、入っていない保管庫の日付を断る', async () => {
    const { owner, guest, others } = await setUpShared(3);
    const [stranger] = others;
    if (!stranger) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest, 'view');
    for (const person of [owner, guest, stranger]) await ok(subscribe(person.browser, 'phone'));
    const put = (person: Person) => putDays(person.browser, owner.vault, [TOMORROW]);
    await expectError(await put(guest), 403, 'view_only');
    await expectError(await put(stranger), 404, 'not_found');
    await ok(put(owner));
    // 見るだけの保管庫は、送る先として出さない
    const listed = async (person: Person) =>
      (await view(person.browser)).vaults.map(({ id }) => id).sort();
    expect(await listed(owner)).toEqual([owner.account.request.vault.id, owner.vault].sort());
    expect(await listed(guest)).toEqual([guest.account.request.vault.id]);
  });

  it('自分が受けなくても、ほかの人が受けるなら要る。受ける人がいなくなったら、片付けで消す', async () => {
    const { server, owner, guest } = await setUpShared(2);
    await owner.create();
    await admit(owner, guest, 'view');
    await ok(subscribe(guest.browser, 'phone'));
    await ok(putDays(owner.browser, owner.vault, [TOMORROW]));
    await runDaily(server);
    expect(await count('reminder_days')).toBe(1);
    expect(await count('reminder_counts')).toBe(1);

    await ok(subscribe(guest.browser, 'phone', [owner.vault]));
    await runDaily(server, server.time + DAY);
    expect([await count('reminder_days'), await count('reminder_counts')]).toEqual([0, 0]);
  });
});

describe('朝に送る', () => {
  it('知らせる日に 1 通だけ送る。次の回にも、次の日にも、同じ日の分は送らない', async () => {
    const { server } = await ready();
    const push = pushService();
    expect(await runAt(server, first(TODAY))).toEqual(['pushes sent=0 gone=0 retry=0 refused=0']);
    expect(push.arrived()).toEqual([]);
    expect(await runAt(server, first(TOMORROW))).toEqual([
      'pushes sent=1 gone=0 retry=0 refused=0',
    ]);
    expect(push.arrived()).toEqual(['phone']);
    await runAt(server, second(TOMORROW));
    await runAt(server, first('2026-12-28'));
    expect(push.arrived()).toEqual([]);
  });

  it('片付けの時刻には送らず、朝の時刻には片付けない', async () => {
    const { server } = await ready();
    const push = pushService();
    await runAt(server, Date.parse(`${TOMORROW}T03:23:00+09:00`));
    // 片付けでは、レートだけを取りに行く
    expect(push.arrived()).toEqual(['eurofxref-daily.xml']);
    const sessions = await count('sessions');
    await runAt(server, first('2027-12-27'));
    expect(await count('sessions')).toBe(sessions);
  });

  it('いくつの保管庫が重なっても、1 台に 1 通。登録し直しても、同じ日には届かない', async () => {
    const { server, owner } = await setUpShared(2);
    await owner.create();
    await ok(subscribe(owner.browser, 'phone'));
    await ok(putDays(owner.browser, owner.vault, [TOMORROW]));
    await ok(putDays(owner.browser, owner.account.request.vault.id, [TOMORROW]));
    const push = pushService();
    await runAt(server, first(TOMORROW));
    await ok(subscribe(owner.browser, 'again'));
    await runAt(server, second(TOMORROW));
    expect(push.arrived()).toEqual(['phone']);
  });

  it('入れた日より前の分は届かない。送れなかった日は、3 日のうちなら届く', async () => {
    const { server, browser, vault } = await ready(['2026-12-25', TODAY]);
    const push = pushService();
    await runAt(server, first(TOMORROW));
    expect(push.arrived()).toEqual([]);
    await ok(putDays(browser, vault, [TOMORROW]));
    await runAt(server, first('2026-12-30'));
    expect(push.arrived()).toEqual(['phone']);
    await env.DB.prepare("UPDATE push_subscriptions SET last_sent_on = '2026-12-01'").run();
    await runAt(server, first('2026-12-31'));
    expect(push.arrived()).toEqual([]);
  });

  it('外した人・切った保管庫・無効な人・切り離した人・外した端末には送らない', async () => {
    const { server, owner, guest, others } = await setUpShared(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest);
    await admit(owner, other, 'view');
    await ok(subscribe(owner.browser, 'owner'));
    await ok(subscribe(guest.browser, 'guest'));
    await ok(subscribe(other.browser, 'other'));
    await ok(putDays(owner.browser, owner.vault, [TOMORROW]));
    const push = pushService();
    /** 書き替えて送った後、元に戻す */
    const without = async (sql: string, ...values: unknown[]) => {
      const tables = ['household_members', 'accounts', 'devices'];
      const before = await Promise.all(
        tables.map(async (name) => (await env.DB.prepare(`SELECT * FROM ${name}`).all()).results),
      );
      await env.DB.prepare(sql)
        .bind(...values)
        .run();
      await runAt(server, first(TOMORROW));
      const arrived = push.arrived();
      await env.DB.batch([
        env.DB.prepare("UPDATE push_subscriptions SET last_sent_on = '2026-12-26'"),
        env.DB.prepare('UPDATE household_members SET ended_at = NULL'),
        env.DB.prepare(
          'UPDATE accounts SET disabled_at = NULL, detached_at = NULL, detached_by = NULL',
        ),
        env.DB.prepare('UPDATE devices SET removed_at = NULL'),
      ]);
      const after = await Promise.all(
        tables.map(async (name) => (await env.DB.prepare(`SELECT * FROM ${name}`).all()).results),
      );
      expect(after).toEqual(before);
      return arrived;
    };
    expect(await without('SELECT 1')).toEqual(['guest', 'other', 'owner']);
    const rest = ['other', 'owner'];
    expect(
      await without('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest.id),
    ).toEqual(rest);
    expect(await without('UPDATE accounts SET disabled_at = 1 WHERE id = ?', guest.id)).toEqual(
      rest,
    );
    expect(
      await without(
        "UPDATE accounts SET detached_at = 1, detached_by = 'reset' WHERE id = ?",
        guest.id,
      ),
    ).toEqual(rest);
    expect(
      await without('UPDATE devices SET removed_at = 1 WHERE account_id = ?', guest.id),
    ).toEqual(rest);
    await ok(subscribe(guest.browser, 'guest', [owner.vault]));
    expect(await without('SELECT 1')).toEqual(rest);
  });

  it('抜けた後に、前の画面の置いた鍵の包みが残っていても送らない', async () => {
    const { server, accountId } = await ready([]);
    const vault = await openHousehold(accountId);
    await env.DB.prepare('INSERT INTO reminder_days VALUES (?, 1, 0, ?, ?, 1)')
      .bind(vault, JSON.stringify([TOMORROW]), TODAY)
      .run();
    const push = pushService();
    await runAt(server, first(TOMORROW));
    expect(push.arrived()).toEqual([]);
  });

  it('429 なら次の回で送り、410 なら宛先を消す', async () => {
    const { server, browser, accountId } = await ready();
    await addDevices(accountId, ['left'], TODAY);
    let busy = true;
    const push = pushService((name) => (name === 'left' ? 410 : busy ? 429 : 201));
    expect(await runAt(server, first(TOMORROW))).toEqual([
      'pushes sent=0 gone=1 retry=1 refused=0',
    ]);
    expect(await count('push_subscriptions', 'failures = 1')).toBe(1);
    expect(await count('push_subscriptions')).toBe(1);
    busy = false;
    push.arrived();
    await runAt(server, second(TOMORROW));
    expect(push.arrived()).toEqual(['phone']);
    expect(await count('push_subscriptions', 'failures = 0')).toBe(1);

    // 宛先が消えたことは、開いたときに分かる
    busy = true;
    await env.DB.prepare('DELETE FROM push_subscriptions').run();
    expect((await view(browser)).subscription).toBeNull();
  });

  it('続けて 14 回失敗した宛先は消す', async () => {
    const { server } = await ready();
    pushService(() => 500);
    await env.DB.prepare('UPDATE push_subscriptions SET failures = 12').run();
    await runAt(server, first(TOMORROW));
    expect(await count('push_subscriptions', 'failures = 13')).toBe(1);
    await runAt(server, second(TOMORROW));
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('403 を返し続ける宛先が 80 台あっても、正しい宛先に届く', async () => {
    const { server, accountId, browser } = await ready();
    // 正しい宛先は、いちばん後に入れた
    const names = Array.from({ length: 80 }, (_, index) => `bad${String(index)}`);
    await addDevices(accountId, names, TODAY);
    await env.DB.prepare(
      'UPDATE push_subscriptions SET created_at = 1000 WHERE created_at > 80',
    ).run();
    const push = pushService((name) => (name.startsWith('bad') ? 403 : 201));
    await runAt(server, first(TOMORROW));
    await runAt(server, second(TOMORROW));
    expect(push.arrived()).toEqual([...names].sort());
    await runAt(server, first('2026-12-28'));
    const arrived = push.arrived();
    expect(arrived).toHaveLength(40);
    expect(arrived).toContain('phone');
    expect((await view(browser)).subscription).not.toBeNull();
  });

  it('送る直前にも、宛先を確かめる。開けない宛先も、断られたものに数える', async () => {
    const { server, browser } = await ready();
    const push = pushService();
    await env.DB.prepare("UPDATE push_subscriptions SET endpoint = 'AAAA'").run();
    expect(await runAt(server, first(TOMORROW))).toEqual([
      'pushes sent=0 gone=0 retry=0 refused=1',
    ]);
    expect(push.arrived()).toEqual([]);
    expect((await view(browser)).subscription).not.toBeNull();
  });

  it('書けなかったら、そこで止める。残りの人には送らない', async () => {
    const { server, accountId } = await ready();
    await addDevices(
      accountId,
      Array.from({ length: 30 }, (_, index) => `n${String(index)}`),
      TODAY,
    );
    const push = pushService();
    const { DB } = server.env;
    const failing = new Server({
      DB: {
        prepare: (query: string) => DB.prepare(query),
        batch: () => Promise.reject(new Error('D1 is full')),
      },
    });
    expect(await runAt(failing, first(TOMORROW))).toEqual(['unhandled_error']);
    expect(push.arrived()).toHaveLength(10);
  });
});

describe('スイッチと鍵', () => {
  const OTHER_KEY =
    'BGl1OmKoTXElLuJuyGEsYadPjZJrAM5JRTo7AV-jLB0Ij52cAcuqPOqH4tq014pvqtX9MYzhnGU6zDrvThJOu60';
  const OFF = { REMINDER_ENABLED: 'false', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: undefined };
  const cases = [
    ['スイッチが切で、鍵もない', OFF, []],
    ['記録を止めている', { LIBRARY_ENABLED: 'false' }, []],
    ['秘密鍵がない', { VAPID_PRIVATE_KEY: undefined }, ['push_keys_unusable']],
    ['公開鍵がない', { VAPID_PUBLIC_KEY: '' }, ['push_keys_unusable']],
    ['秘密鍵が壊れている', { VAPID_PRIVATE_KEY: 'x' }, ['push_keys_unusable']],
    ['組でない', { VAPID_PUBLIC_KEY: OTHER_KEY }, ['push_keys_unusable']],
  ] as const;

  it.each(cases)('%s なら、使えないと答え、送らず、宛先は消せる', async (_, overrides, logs) => {
    const { server, browser, vault } = await ready();
    const stopped = new Server(overrides);
    stopped.time = server.time;
    const user = new Browser(stopped);
    for (const [name, value] of browser.cookies) user.cookies.set(name, value);
    expect(await view(user)).toEqual({
      enabled: false,
      publicKey: null,
      subscription: { mutedVaultIds: [] },
      vaults: [],
    });
    await expectError(await subscribe(user, 'other'), 503, 'reminder_unavailable');
    await expectError(await putDays(user, vault, []), 503, 'reminder_unavailable');

    const push = pushService();
    expect(await runAt(stopped, first(TOMORROW))).toEqual(logs);
    expect(push.arrived()).toEqual([]);
    // 失敗にも数えない
    expect(await count('push_subscriptions', 'failures = 0 AND last_tried_at IS NULL')).toBe(1);
    await ok(send(user, 'DELETE', SUBSCRIPTION));
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('ほかの人の端末の宛先は、見えず、消えない', async () => {
    const { sent, server } = await ready();
    const other = await register(server, sent, OTHER_ALLOWED);
    expect((await view(other.browser)).subscription).toBeNull();
    await ok(send(other.browser, 'DELETE', SUBSCRIPTION));
    expect(await count('push_subscriptions')).toBe(1);
  });
});
