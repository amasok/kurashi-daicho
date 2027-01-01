// 期限の通知を、壊しにいくテスト (docs/stage-7.md の 7-2)
import { addDays, addMonths, type CalendarDate, dateInJapan } from '@torisetsu/domain/library';
import { isReminderRange } from '@torisetsu/domain/reminder';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { reminderAccess } from '../src/app/dependencies/reminder.ts';
import { readEmailKeys } from '../src/app/settings.ts';
import { deleteUnwantedReminders } from '../src/contexts/reminder/infrastructure/cleanup.ts';
import { endpointProtector } from '../src/contexts/reminder/infrastructure/endpoint-protector.ts';
import { pushQueue } from '../src/contexts/reminder/infrastructure/push-queue.ts';
import { reminderStore } from '../src/contexts/reminder/infrastructure/reminder-store.ts';
import type { DeviceSession } from '../src/contexts/reminder/application/ports.ts';
import {
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  ORIGIN,
  register,
  Server,
} from './support/client.ts';
import {
  addDevices,
  daysOf,
  endpointOf,
  first,
  pushService,
  putDays,
  runAt,
  second,
  send,
  storedDays,
  subscribe,
  SUBSCRIPTION,
  view,
} from './support/reminder.ts';
import { DAY } from './support/reset.ts';

const TODAY = '2026-12-26';
const TOMORROW = '2026-12-27';
const FOREVER = 9e12;
const at = (text: string) => Date.parse(text);
const day = (text: string) => text as CalendarDate;

/** 種を決めた乱数 (mulberry32) */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (below: number) => Math.floor(next() * below),
    chance: (rate: number) => next() < rate,
  };
}

const run = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values);
const protector = () => endpointProtector(readEmailKeys(env).encryption);

interface AccountState {
  disabled?: boolean;
  detached?: 'reset' | 'restore' | 'withdrawal' | undefined;
}

const accountRow = (id: string, { disabled = false, detached }: AccountState = {}) =>
  run(
    "INSERT INTO accounts VALUES (?, ?, 'c', 1, 'a', ?, 0, ?, ?, ?, NULL)",
    id,
    `hmac-${id}`,
    id,
    disabled ? 1 : null,
    detached ? 1 : null,
    detached ?? null,
  );
const deviceRow = (id: string, accountId: string, removed = false) =>
  run(
    "INSERT INTO devices VALUES (?, ?, 'x', 'iphone', 0, 0, ?)",
    id,
    accountId,
    removed ? 1 : null,
  );
const vaultRow = (id: string, kind: 'personal' | 'household', keyVersion = 1) =>
  run('INSERT INTO vaults VALUES (?, ?, ?, 0, NULL, 0)', id, kind, keyVersion);
const wrapRow = (accountId: string, vaultId: string, keyVersion = 1) =>
  run(
    "INSERT INTO vault_key_wraps VALUES ('account', ?, ?, ?, 'x', 0)",
    accountId,
    vaultId,
    keyVersion,
  );
const sessionRow = (session: DeviceSession, expiresAt = FOREVER) =>
  run(
    "INSERT INTO sessions (token_hash, id, state, account_id, device_id, expires_at) VALUES (?, ?, 'open', ?, ?, ?)",
    session.tokenHash,
    session.id,
    session.accountId,
    session.deviceId,
    expiresAt,
  );
const openSession = (accountId: string, deviceId: string): DeviceSession => ({
  state: 'open',
  id: crypto.randomUUID(),
  tokenHash: crypto.randomUUID(),
  expiresAt: FOREVER,
  accountId,
  deviceId,
  verifiedBy: 'passkey',
  emailVerifiedAt: null,
});

/** 1 人と、端末と、自分だけの保管庫 */
async function person(devices = 1) {
  const accountId = crypto.randomUUID();
  const vaultId = crypto.randomUUID();
  const sessions = Array.from({ length: devices }, () =>
    openSession(accountId, crypto.randomUUID()),
  );
  await env.DB.batch([
    accountRow(accountId),
    vaultRow(vaultId, 'personal'),
    wrapRow(accountId, vaultId),
    ...sessions.flatMap((session) => [deviceRow(session.deviceId, accountId), sessionRow(session)]),
  ]);
  const [session] = sessions;
  if (!session) throw new Error('unexpected');
  return { accountId, vaultId, session, sessions };
}

const storeWith = (daysPerDay = 1000, subscriptionsPerDay = 1000) =>
  reminderStore(env.DB, reminderAccess, { daysPerDay, subscriptionsPerDay });
const put = async (
  store: ReturnType<typeof storeWith>,
  session: DeviceSession,
  name: string,
  now: number,
  mutedVaultIds: string[] = [],
) => {
  const endpoint = await protector().seal(endpointOf(name), session.deviceId);
  return store.putSubscription(session, { endpoint, mutedVaultIds, signals: false }, now);
};
const write = (
  store: ReturnType<typeof storeWith>,
  session: DeviceSession,
  vaultId: string,
  days: readonly string[],
  now: number,
  generation = 1,
) => store.putDays(session, { vaultId, generation, change: 0, days: days.map(day) }, now);
const tally = (values: readonly string[]) =>
  values.reduce<Record<string, number>>(
    (sum, value) => ({ ...sum, [value]: (sum[value] ?? 0) + 1 }),
    {},
  );

async function signedUp(overrides: Partial<Record<keyof Env, unknown>> = {}, time?: number) {
  const sent = captureMail();
  const server = new Server(overrides);
  if (time !== undefined) server.time = time;
  const { browser, account } = await register(server, sent);
  const vault = account.request.vault.id;
  return { sent, server, browser, account, vault, accountId: account.request.accountId };
}

describe('同時に送る', () => {
  it('1 つの保管庫の 1 日 20 回を超えない', async () => {
    const { browser, vault } = await signedUp();
    await subscribe(browser, 'phone');
    const responses = await Promise.all(
      Array.from({ length: 35 }, () => putDays(browser, vault, [TOMORROW])),
    );
    expect(tally(responses.map(({ status }) => String(status)))).toEqual({ 204: 20, 429: 15 });
    const row = await run('SELECT writes FROM reminder_days').first<{ writes: number }>();
    const counted = await run('SELECT days_writes AS n FROM reminder_counts').first<{
      n: number;
    }>();
    expect([row?.writes, counted?.n]).toEqual([20, 20]);
  });

  it('アプリ全体の上限を、何人が同時に書いても超えない', async () => {
    const now = at('2026-12-26T12:00:00+09:00');
    const store = storeWith(7, 9);
    const people = await Promise.all(Array.from({ length: 6 }, () => person(3)));
    const subscribed = await Promise.all(
      people.flatMap(({ sessions }) => sessions.map((session) => put(store, session, 'a', now))),
    );
    expect(tally(subscribed)).toEqual({ done: 9, 'daily-limit': 9 });
    expect(await count('push_subscriptions')).toBe(9);
    const roomy = storeWith(1000, 1000);
    await Promise.all(people.map(({ session }) => put(roomy, session, 'b', now)));
    const written = await Promise.all(
      people.flatMap(({ session, vaultId }) =>
        [0, 1, 2].map(() => write(store, session, vaultId, [TOMORROW], now)),
      ),
    );
    expect(tally(written)).toEqual({ done: 7, 'daily-limit': 11 });
    const counted = await run(
      'SELECT days_writes AS days, subscription_writes AS subscriptions FROM reminder_counts',
    ).first();
    expect(counted).toEqual({ days: 7, subscriptions: 15 });
    expect(await run('SELECT sum(writes) AS n FROM reminder_days').first<{ n: number }>()).toEqual({
      n: 7,
    });
  });

  it('16 台が同時に宛先を入れても 10 台まで。同じ時刻でも超えない', async () => {
    const now = at('2026-12-26T12:00:00+09:00');
    const store = storeWith();
    const { sessions } = await person(16);
    const results = await Promise.all(
      sessions.map((session, index) => put(store, session, `n${String(index)}`, now)),
    );
    expect(tally(results)).toEqual({ done: 16 });
    expect(await count('push_subscriptions')).toBe(10);
  });

  it('上限や条件で断ったときは、どの表にも 1 行も書かない', async () => {
    const now = at('2026-12-26T12:00:00+09:00');
    const owner = await person();
    const other = await person();
    await put(storeWith(), owner.session, 'owner', now);
    await write(storeWith(), owner.session, owner.vaultId, [TOMORROW], now);
    const before = await dump();
    expect(await put(storeWith(1000, 1), other.session, 'other', now)).toBe('daily-limit');
    expect(await write(storeWith(1), owner.session, owner.vaultId, [], now)).toBe('daily-limit');
    expect(await write(storeWith(), other.session, owner.vaultId, [], now)).toBe('not-found');
    expect(await write(storeWith(), other.session, other.vaultId, [], now)).toBe('not-wanted');
    expect(
      await storeWith().putDays(
        owner.session,
        { vaultId: owner.vaultId, generation: 1, change: 1, days: [] },
        now,
      ),
    ).toBe('version-conflict');
    expect(await dump()).toBe(before);
  });
});

describe('確かめた後に割り込まれる', () => {
  const now = at('2026-12-26T12:00:00+09:00');

  /** 共有の保管庫を、オーナーと編集できる人で使う */
  async function household() {
    const owner = await person();
    const guest = await person();
    const vault = crypto.randomUUID();
    await env.DB.batch([
      vaultRow(vault, 'household'),
      run(
        "INSERT INTO households VALUES (?, ?, 1, 'n', 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
        vault,
        owner.accountId,
      ),
      ...[owner, guest].map(({ accountId }) =>
        run(
          "INSERT INTO household_members VALUES (?, ?, 'n', 1, 1, 'n', 1, 1, 0, NULL, 'edit', NULL, 0)",
          vault,
          accountId,
        ),
      ),
    ]);
    const store = storeWith();
    await put(store, owner.session, 'owner', now);
    await put(store, guest.session, 'guest', now);
    expect(await write(store, guest.session, vault, [TOMORROW], now)).toBe('done');
    return { owner, guest, vault, store };
  }

  it.each([
    ['ログアウト', 'DELETE FROM sessions WHERE account_id = ?', 'unauthenticated'],
    ['期限切れ', 'UPDATE sessions SET expires_at = 1 WHERE account_id = ?', 'unauthenticated'],
    ['無効', 'UPDATE accounts SET disabled_at = 1 WHERE id = ?', 'unauthenticated'],
    ['端末を外す', 'UPDATE devices SET removed_at = 1 WHERE account_id = ?', 'unauthenticated'],
    [
      '退会',
      "UPDATE accounts SET detached_at = 1, detached_by = 'withdrawal' WHERE id = ?",
      'unauthenticated',
    ],
  ] as const)('%s の後は、何も書けず、宛先も消せない', async (_, change, refusal) => {
    const { guest, vault, store } = await household();
    await run(change, guest.accountId).run();
    const before = await dump();
    expect(await write(store, guest.session, vault, [], now)).toBe(refusal);
    expect(await write(store, guest.session, guest.vaultId, [], now)).toBe(refusal);
    expect(await put(store, guest.session, 'again', now)).toBe(refusal);
    await store.removeSubscription(guest.session, now);
    expect(await store.findMuted(guest.session, now)).toBeUndefined();
    expect(await store.listVaults(guest.session, now)).toEqual([]);
    expect(await dump()).toBe(before);
  });

  it.each([
    [
      '外す',
      'UPDATE household_members SET ended_at = 1 WHERE account_id = ? AND vault_id = ?',
      'not-found',
    ],
    [
      '見るだけに変える',
      "UPDATE household_members SET role = 'view' WHERE account_id = ? AND vault_id = ?",
      'view-only',
    ],
  ] as const)('共有の保管庫から%sと、その保管庫には書けない', async (_, change, refusal) => {
    const { guest, vault, store } = await household();
    await run(change, guest.accountId, vault).run();
    const before = await dump();
    expect(await write(store, guest.session, vault, [], now)).toBe(refusal);
    expect((await store.listVaults(guest.session, now)).map(({ id }) => id)).toEqual([
      guest.vaultId,
    ]);
    expect(await dump()).toBe(before);
  });

  it('付け戻しで切り離したアカウントは、宛先も日付も書けない', async () => {
    const { guest, vault, store } = await household();
    await run(
      "UPDATE accounts SET detached_at = ?, detached_by = 'restore' WHERE id = ?",
      now,
      guest.accountId,
    ).run();
    const before = await dump();
    expect(await write(store, guest.session, vault, [], now)).toBe('read-only');
    expect(await put(store, guest.session, 'again', now)).toBe('read-only');
    expect(await dump()).toBe(before);
  });
});

describe('知らせる日のまとめ方を、素朴な計算と比べる', () => {
  /** 前の並びの 3 日前から昨日までと、新しい並びを合わせる */
  const naive = (
    old: readonly string[] | undefined,
    next: readonly string[],
    today: CalendarDate,
  ) =>
    old === undefined
      ? [...next]
      : [...new Set([...old.filter((d) => d >= addDays(today, -3) && d < today), ...next])].sort();

  it.each([
    ['年をまたぐ', 1, '2027-12-27T23:30:00+09:00'],
    ['うるう日をまたぐ', 2, '2028-02-26T00:00:00+09:00'],
    ['うるう日の 2 年前', 3, '2026-02-27T08:59:00+09:00'],
    ['月をまたぐ', 4, '2027-04-29T09:00:00+09:00'],
  ] as const)(
    '%s',
    async (_, seed, start) => {
      const rand = random(seed);
      const store = storeWith();
      const { session, vaultId } = await person();
      let now = at(start);
      await put(store, session, 'phone', now);
      let expected: string[] | undefined;
      for (let step = 0; step < 60; step += 1) {
        now += ([0, 1, 1, 1, 2, 3, 4, 5][rand.int(8)] ?? 1) * DAY + rand.int(3) * 60_000;
        const today = dateInJapan(now);
        const first = addDays(today, -1);
        const last = addDays(addMonths(today, 24), 1);
        const next = new Set<CalendarDate>();
        const shape = rand.int(10);
        if (shape === 1) {
          for (let offset = 0; offset < 731; offset += 1) next.add(addDays(today, offset));
        } else if (shape > 1) {
          for (let offset = -1; offset < 5; offset += 1) {
            if (rand.chance(0.35)) next.add(addDays(today, offset));
          }
          for (let extra = rand.int(4); extra > 0; extra -= 1) {
            next.add(addDays(today, 5 + rand.int(700)));
          }
          if (rand.chance(0.2)) next.add(last);
          if (rand.chance(0.2)) next.add(first);
        }
        const days = [...next].sort();
        expect(isReminderRange(days, now)).toBe(true);
        // 1 日 20 回の上限に当たったら、次の日にする
        const outcome = await write(store, session, vaultId, days, now, 1 + rand.int(2));
        if (outcome === 'daily-limit') {
          now += DAY;
          continue;
        }
        expect(outcome).toBe('done');
        expected = naive(expected, days, today);
        expect(await storedDays(vaultId)).toEqual(expected);
      }
    },
    60_000,
  );
});

describe('日本の日付と UTC の日付の境目', () => {
  it('日本の 0 時で、受け取れる範囲が 1 日進む', async () => {
    const midnight = at('2027-01-01T00:00:00+09:00');
    const { server, browser, vault } = await signedUp({}, midnight - 1);
    await subscribe(browser, 'phone');
    const status = async (days: string[]) => (await putDays(browser, vault, days)).status;
    // 日本の 12/31。昨日から、2 年と 1 日先まで
    expect(await status(['2026-12-29'])).toBe(400);
    expect(await status(['2029-01-02'])).toBe(400);
    expect(await status(['2026-12-30', '2029-01-01'])).toBe(204);
    server.time = midnight;
    expect(await status(['2026-12-30'])).toBe(400);
    expect(await status(['2029-01-03'])).toBe(400);
    expect(await status(['2026-12-31', '2029-01-02'])).toBe(204);
  });

  it('1 日の上限は、日本の 9 時 (UTC の 0 時) に戻る', async () => {
    const nine = at('2026-12-27T09:00:00+09:00');
    const { server, browser, vault } = await signedUp({}, at('2026-12-26T23:59:00+09:00'));
    await subscribe(browser, 'phone');
    for (let times = 0; times < 20; times += 1) await putDays(browser, vault, [TOMORROW]);
    server.time = nine - 1;
    await expectError(await putDays(browser, vault, [TOMORROW]), 429, 'daily_limit_reached');
    server.time = nine;
    expect((await putDays(browser, vault, [TOMORROW])).status).toBe(204);
  });

  it.each([
    ['日本の 0 時の直前に入れたら、その朝に届く', '2026-12-26T23:59:59+09:00', ['phone']],
    ['日本の 0 時の後に入れたら、その朝には届かない', '2026-12-27T00:00:00+09:00', []],
    ['日本の 9 時の前に入れても、同じ', '2026-12-27T08:59:00+09:00', []],
  ])('%s', async (_, when, arrived) => {
    const { server, browser, vault } = await signedUp({}, at(when));
    await subscribe(browser, 'phone');
    expect((await putDays(browser, vault, [TOMORROW])).status).toBe(204);
    const push = pushService();
    await runAt(server, first(TOMORROW));
    await runAt(server, second(TOMORROW));
    expect(push.arrived()).toEqual(arrived);
  });

  it('送れなかった日は、3 日後の朝までは届き、4 日後には届かない', async () => {
    const { server, browser, vault } = await signedUp();
    await subscribe(browser, 'phone');
    await putDays(browser, vault, [TOMORROW]);
    const push = pushService();
    await runAt(server, first('2026-12-31'));
    expect(push.arrived()).toEqual([]);
    await runAt(server, second('2026-12-30'));
    expect(push.arrived()).toEqual(['phone']);
  });
});

describe('送っている間に、宛先が変わる', () => {
  /** 通知のサービスが返す前に、`during` を挟む */
  async function racing(status: number, during: (browser: Browser) => Promise<unknown>) {
    const made = await signedUp();
    await subscribe(made.browser, 'phone');
    await putDays(made.browser, made.vault, [TOMORROW]);
    await run('UPDATE push_subscriptions SET failures = 13').run();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await during(made.browser);
      return new Response(null, { status });
    });
    await runAt(made.server, first(TOMORROW));
    return made;
  }

  it.each([404, 410, 403, 429, 500])(
    '登録し直した後の %i は、新しい宛先を消しも数えもしない',
    async (status) => {
      await racing(status, (browser) => subscribe(browser, 'renewed'));
      expect(await count('push_subscriptions', 'failures = 0 AND last_tried_at IS NULL')).toBe(1);
    },
  );

  it.each([201, 410, 429])('送っている間に消した宛先は、%i でも戻らない', async (status) => {
    await racing(status, (browser) => send(browser, 'DELETE', SUBSCRIPTION));
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('送っている間に登録し直して 2xx なら、同じ日にもう一度は届かない', async () => {
    const { server } = await racing(201, (browser) => subscribe(browser, 'renewed'));
    const push = pushService();
    await runAt(server, second(TOMORROW));
    expect(push.arrived()).toEqual([]);
  });
});

describe('失敗の数と順番', () => {
  it('朝の回ごとに 1 つ増え、14 回目で消える', async () => {
    const { server, browser, vault } = await signedUp();
    await subscribe(browser, 'phone');
    const push = pushService(() => 429);
    let now = server.time;
    let tried = 0;
    while (tried < 14) {
      now += DAY;
      server.time = now;
      const today = dateInJapan(now);
      await run(
        'INSERT INTO reminder_days VALUES (?, 1, 0, ?, ?, 1) ON CONFLICT DO UPDATE SET days = excluded.days',
        vault,
        JSON.stringify([today]),
        today,
      ).run();
      for (const time of [first(today), second(today)]) {
        if (tried === 14) break;
        await runAt(server, time);
        tried += 1;
        expect(push.arrived()).toEqual(['phone']);
        const row = await run('SELECT failures FROM push_subscriptions').first<{
          failures: number;
        }>();
        expect(row?.failures).toBe(tried === 14 ? undefined : tried);
      }
    }
  });

  it('失敗し続ける 100 台がいても、2xx の端末は、どれも 3 日のうちに 1 度届く', async () => {
    const { server, browser, vault, accountId } = await signedUp();
    await subscribe(browser, 'phone');
    await putDays(browser, vault, [TOMORROW]);
    await addDevices(
      accountId,
      Array.from({ length: 100 }, (_, index) => `bad${String(index)}`),
      TODAY,
    );
    await addDevices(
      accountId,
      Array.from({ length: 19 }, (_, index) => `good${String(index)}`),
      TODAY,
    );
    await run('UPDATE push_subscriptions SET created_at = 0').run();
    const push = pushService((name) => (name.startsWith('bad') ? 429 : 201));
    const good: string[] = [];
    for (const date of [TOMORROW, '2026-12-28', '2026-12-29', '2026-12-30']) {
      for (const time of [first(date), second(date)]) {
        await runAt(server, time);
        good.push(...push.arrived().filter((name) => !name.startsWith('bad')));
      }
    }
    expect([good.length, new Set(good).size]).toEqual([20, 20]);
  });
});

describe('送る相手と要るかを、素朴な答えと比べる', () => {
  it.each(Array.from({ length: 8 }, (_, index) => index + 11))('種 %i', async (seed) => {
    const rand = random(seed);
    const pick = <T>(values: readonly T[]) => values[rand.int(values.length)] as T;
    const now = at('2027-01-02T07:23:00+09:00');
    const today = dateInJapan(now);
    const statements: D1PreparedStatement[] = [];
    const accounts = Array.from({ length: 7 }, () => ({
      id: crypto.randomUUID(),
      disabled: rand.chance(0.12),
      detached: rand.chance(0.18) ? pick(['reset', 'restore', 'withdrawal'] as const) : undefined,
    }));
    statements.push(...accounts.map((account) => accountRow(account.id, account)));
    const vaults: {
      id: string;
      opens: Set<string>;
      writes: Set<string>;
      members: Set<string>;
      days: string[] | undefined;
    }[] = [];
    const someDays = () =>
      rand.chance(0.15)
        ? undefined
        : [-6, -5, -4, -3, -2, -1, 0, 1, 2]
            .filter(() => rand.chance(0.15))
            .map((offset) => addDays(today, offset));
    for (const { id: owner } of accounts) {
      const id = crypto.randomUUID();
      const keyVersion = 1 + rand.int(2);
      const held = pick([keyVersion, keyVersion, keyVersion, keyVersion - 1, 0]);
      statements.push(vaultRow(id, 'personal', keyVersion));
      if (held > 0) statements.push(wrapRow(owner, id, held));
      const opens = new Set(held === keyVersion ? [owner] : []);
      vaults.push({ id, opens, writes: opens, members: new Set(), days: someDays() });
    }
    for (let index = 0; index < 5; index += 1) {
      const id = crypto.randomUUID();
      const manager = pick(accounts).id;
      const [members, writes] = [new Set<string>(), new Set<string>()];
      statements.push(
        vaultRow(id, 'household'),
        run(
          "INSERT INTO households VALUES (?, ?, 1, 'n', 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
          id,
          manager,
        ),
      );
      for (const { id: accountId } of accounts) {
        if (rand.chance(0.5)) continue;
        const ended = rand.chance(0.25);
        const role = pick(['view', 'edit'] as const);
        statements.push(
          run(
            "INSERT INTO household_members VALUES (?, ?, 'n', 1, 1, 'n', 1, 1, 0, ?, ?, NULL, 0)",
            id,
            accountId,
            ended ? 1 : null,
            role,
          ),
        );
        // 抜けた人の鍵の包みが残っていても、送らない
        if (rand.chance(0.7)) statements.push(wrapRow(accountId, id));
        if (ended) continue;
        members.add(accountId);
        if (role === 'edit' || accountId === manager) writes.add(accountId);
      }
      vaults.push({ id, opens: members, writes, members, days: someDays() });
    }
    for (const vault of vaults) {
      if (vault.days === undefined) continue;
      statements.push(
        run(
          "INSERT INTO reminder_days VALUES (?, 1, 0, ?, '', 1)",
          vault.id,
          JSON.stringify(vault.days),
        ),
      );
    }
    const subscriptions = accounts.flatMap((account) =>
      Array.from({ length: rand.int(3) }, () => ({
        account,
        id: crypto.randomUUID(),
        removed: rand.chance(0.15),
        muted: vaults.filter(() => rand.chance(0.2)).map((vault) => vault.id),
        lastSentOn: addDays(today, -rand.int(7)),
      })),
    );
    for (const { account, id, removed, muted, lastSentOn } of subscriptions) {
      statements.push(
        deviceRow(id, account.id, removed),
        run(
          "INSERT INTO push_subscriptions VALUES (?, 'x', 1, ?, ?, NULL, 0, 0, 0, NULL)",
          id,
          JSON.stringify(muted),
          lastSentOn,
        ),
      );
    }
    await env.DB.batch(statements);

    const live = subscriptions.filter(
      ({ account, removed }) => !removed && !account.disabled && !account.detached,
    );
    const receives = (subscription: (typeof live)[number], vault: (typeof vaults)[number]) =>
      vault.opens.has(subscription.account.id) && !subscription.muted.includes(vault.id);
    const due = live.filter(
      (subscription) =>
        subscription.lastSentOn < today &&
        vaults.some(
          (vault) =>
            receives(subscription, vault) &&
            (vault.days ?? []).some(
              (d) => d > subscription.lastSentOn && d >= addDays(today, -3) && d <= today,
            ),
        ),
    );
    const selected = await pushQueue(env.DB, reminderAccess).due(now, 100);
    expect(selected.map(({ deviceId }) => deviceId).sort()).toEqual(due.map(({ id }) => id).sort());

    const store = storeWith();
    for (const account of accounts) {
      if (account.disabled || account.detached) continue;
      const session = openSession(account.id, crypto.randomUUID());
      await env.DB.batch([deviceRow(session.deviceId, account.id), sessionRow(session)]);
      const listed = await store.listVaults(session, now);
      const expected = vaults
        .filter((vault) => vault.writes.has(account.id))
        .map((vault) => ({
          id: vault.id,
          wanted: live.some(
            (subscription) =>
              (subscription.account.id === account.id ||
                vault.members.has(subscription.account.id)) &&
              receives(subscription, vault),
          ),
        }));
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      expect(listed.map(({ id, wanted }) => ({ id, wanted })).sort(byId)).toEqual(
        expected.sort(byId),
      );
    }

    await deleteUnwantedReminders(env.DB, reminderAccess, now);
    const left = await env.DB.prepare('SELECT vault_id AS id FROM reminder_days').all<{
      id: string;
    }>();
    expect(left.results.map(({ id }) => id).sort()).toEqual(
      vaults
        .filter(
          (vault) =>
            vault.days !== undefined && live.some((subscription) => receives(subscription, vault)),
        )
        .map(({ id }) => id)
        .sort(),
    );
  });
});

describe('要求の形', () => {
  const HEADERS = { Origin: ORIGIN, 'Content-Type': 'application/json' };

  it('大きすぎる本文、ほかのサイト、ほかの形の要求を断り、何も書かない', async () => {
    const { browser, vault } = await signedUp();
    await subscribe(browser, 'phone');
    await putDays(browser, vault, [TOMORROW]);
    const before = await dump();
    const days = JSON.stringify({ generation: 1, change: 0, days: [] });
    const subscription = JSON.stringify({ endpoint: endpointOf('evil'), mutedVaultIds: [] });
    const paths = [
      ['PUT', SUBSCRIPTION, subscription],
      ['PUT', daysOf(vault), days],
      ['DELETE', SUBSCRIPTION, '{}'],
    ] as const;
    for (const [method, path, body] of paths) {
      const request = (headers: Record<string, string>, content: string = body) =>
        browser.send(path, { method, headers, body: content });
      for (const Origin of ['https://evil.example', 'null', `${ORIGIN}.evil.example`]) {
        expect((await request({ ...HEADERS, Origin })).status).toBe(403);
      }
      expect((await request({ 'Content-Type': 'application/json' })).status).toBe(403);
      expect((await request({ ...HEADERS, 'Content-Type': 'text/plain' })).status).toBe(415);
      expect((await request(HEADERS, `${body}${' '.repeat(16 * 1024)}`)).status).toBe(413);
      for (const content of ['', '{', 'null', '[]', '"x"', '{"__proto__":{"a":1},"a":1}']) {
        await expectError(await request(HEADERS, content), 400, 'invalid_request');
      }
    }
    for (const body of [
      { generation: 1, change: 0, days: [], vaultId: vault },
      { generation: 1, change: -1, days: [] },
      { generation: 0, change: 0, days: [] },
      { generation: 1, change: 0.5, days: [] },
      { generation: 1, change: 2 ** 53, days: [] },
      { generation: '1', change: 0, days: [] },
      { generation: 1, change: 0, days: Array.from({ length: 732 }, () => TOMORROW) },
      { generation: 1, change: 0, days: [`${TOMORROW}\u0000`] },
    ]) {
      await expectError(await send(browser, 'PUT', daysOf(vault), body), 400, 'invalid_request');
    }
    for (const id of ['%27%20OR%201=1--', '..', 'x'.repeat(200)]) {
      expect((await send(browser, 'PUT', daysOf(id), JSON.parse(days))).status).toBe(404);
    }
    expect(await dump()).toBe(before);
  });

  it('切った保管庫は 50 個まで', async () => {
    const { browser } = await signedUp();
    const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
    await expectError(await subscribe(browser, 'phone', ids), 400, 'invalid_request');
    expect(await count('push_subscriptions')).toBe(0);
    expect((await subscribe(browser, 'phone', ids.slice(1))).status).toBe(204);
    expect((await view(browser)).subscription?.mutedVaultIds).toEqual(ids.slice(1));
  });

  it('ほかの端末の宛先の暗号文は、開けない', async () => {
    const sealed = await protector().seal(endpointOf('phone'), 'device-a');
    expect(await protector().open(sealed, 'device-a')).toBe(endpointOf('phone'));
    expect(await protector().open(sealed, 'device-b')).toBeUndefined();
    expect(await protector().open({ ...sealed, keyVersion: 99 }, 'device-a')).toBeUndefined();
    expect(await protector().open({ ...sealed, ciphertext: '***' }, 'device-a')).toBeUndefined();
  });
});

describe('ログと応答に、宛先と端末を出さない', () => {
  const watch = () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    return () =>
      JSON.stringify(spies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String))));
  };

  it('送るのに失敗しても、例外の中身を出さない', async () => {
    const { server, browser, vault } = await signedUp();
    await subscribe(browser, 'secret-endpoint');
    await putDays(browser, vault, [TOMORROW]);
    const logs = watch();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
      Promise.reject(new Error(`cannot reach ${new Request(input).url}`)),
    );
    const worker = (await import('../src/app/index.ts')).default;
    const { createScheduledController } = await import('cloudflare:test');
    await worker.scheduled(
      createScheduledController({ scheduledTime: first(TOMORROW), cron: '' }),
      server.env,
    );
    expect(logs()).toBe('[["pushes sent=0 gone=0 retry=1 refused=0"]]');
  });

  it('D1 が失敗しても、応答にもログにも、要求の中身を出さない', async () => {
    const made = await signedUp();
    const { DB } = made.server.env;
    const broken = new Server({
      DB: {
        prepare: (query: string) => DB.prepare(query),
        batch: () => Promise.reject(new Error(`failed: ${endpointOf('secret-endpoint')}`)),
      },
    });
    broken.time = made.server.time;
    const browser = new Browser(broken);
    for (const [name, value] of made.browser.cookies) browser.cookies.set(name, value);
    const logs = watch();
    const response = await subscribe(browser, 'secret-endpoint');
    expect(response.status).toBe(500);
    const shown = `${await response.text()}${logs()}`;
    for (const secret of [
      'secret-endpoint',
      'push.apple',
      String(made.account.request.device?.id),
    ]) {
      expect(shown).not.toContain(secret);
    }
    const viewed = JSON.stringify(await view(made.browser));
    expect(viewed).not.toContain(String(made.account.request.device?.id));
  });
});
