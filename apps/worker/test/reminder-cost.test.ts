// 通知が 1 回で読み書きする行の数と、外とのやりとりの数 (docs/stage-7.md の「費用」)。
// tools/deploy/config.test.ts が、この数に 1 日の上限を掛けて確かめる。増えたら、両方と文書を直す
import { env } from 'cloudflare:workers';
import { expect, it, vi } from 'vitest';
import { captureMail, count, register, Server } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import {
  addDevices,
  first,
  pushService,
  putDays,
  REMINDER,
  runAt,
  second,
  subscribe,
} from './support/reminder.ts';
import { DAY, runDaily } from './support/reset.ts';

const TOMORROW = '2026-12-27';

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const { DB, written, read } = meteredD1(env.DB);
  const server = new Server({ DB, ...overrides });
  const { browser, account } = await register(server, sent);
  const measure = async (action: () => Promise<unknown>) => {
    const before = [written(), read()] as const;
    await action();
    return { written: written() - before[0], read: read() - before[1] };
  };
  const { accountId, vault } = account.request;
  return { server, browser, accountId, vault: vault.id, measure, DB };
}

const names = (length: number) => Array.from({ length }, (_, index) => `n${String(index)}`);

it('知らせる日は 2 行、宛先は、消えるときも入れて 3 行まで', async () => {
  const { server, browser, accountId, vault, measure } = await setUp();
  await subscribe(browser, 'phone');
  await putDays(browser, vault, []);
  expect((await measure(() => putDays(browser, vault, [TOMORROW]))).written).toBe(2);
  expect((await measure(() => subscribe(browser, 'other'))).written).toBe(2);
  await addDevices(accountId, names(10), TOMORROW);
  expect((await measure(() => subscribe(browser, 'other'))).written).toBe(3);
  // 見るときと断るときは、1 行も書かない
  expect((await measure(() => browser.get(REMINDER))).written).toBe(0);
  expect((await measure(() => putDays(browser, vault, [], { change: 9 }))).written).toBe(0);

  // 受ける人のいなくなった保管庫の分は、片付けで 1 行ずつ。1 日に 15 個まで
  await runDaily(server);
  const idle = await measure(() => runDaily(server));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM push_subscriptions'),
    env.DB.prepare(
      "INSERT INTO vaults WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 19) SELECT 'v' || i, 'household', 1, 0, NULL, 0 FROM n",
    ),
    env.DB.prepare(
      "INSERT INTO reminder_days SELECT id, 1, 0, '[]', '', 1 FROM vaults WHERE kind = 'household'",
    ),
  ]);
  const cleaned = await measure(() => runDaily(server));
  expect([cleaned.written - idle.written, await count('reminder_days')]).toEqual([15, 5]);
  await runDaily(server, server.time + DAY);
  expect([await count('reminder_days'), await count('reminder_counts')]).toEqual([0, 0]);
});

it('1 回に 40 台まで、同時に 5 つずつ送り、外への要求と D1 の呼び出しは、合わせて 48 まで', async () => {
  const { server, browser, accountId, vault } = await setUp();
  await subscribe(browser, 'phone');
  await putDays(browser, vault, [TOMORROW]);
  await addDevices(accountId, names(60), '2026-12-26');

  let [calls, active, most] = [0, 0, 0];
  const { DB } = server.env;
  const called = <T>(run: () => Promise<T>) => {
    calls += 1;
    return run();
  };
  const counting = (statement: D1PreparedStatement): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => counting(statement.bind(...values)),
      all: () => called(() => statement.all()),
      run: () => called(() => statement.run()),
      raw: () => called(() => statement.raw()),
      inner: statement,
    }) as unknown as D1PreparedStatement;
  const counted = new Server({
    DB: {
      prepare: (query: string) => counting(DB.prepare(query)),
      batch: (statements: { inner: D1PreparedStatement }[]) =>
        called(() => DB.batch(statements.map(({ inner }) => inner))),
    },
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    calls += 1;
    active += 1;
    most = Math.max(most, active);
    // ほかの宛先も始められるように、1 度譲る
    await env.DB.prepare('SELECT 1').run();
    active -= 1;
    return new Response(null, { status: 201 });
  });
  expect(await runAt(counted, first(TOMORROW))).toEqual([
    'pushes sent=40 gone=0 retry=0 refused=0',
  ]);
  expect(most).toBe(5);
  expect(calls).toBe(40 + 1 + 4);
});

it('開発環境の上限 (20 台) なら、2 回に分けて 10 台ずつ。1 台につき 1 行', async () => {
  const { server, browser, accountId, vault, measure } = await setUp({
    PUSH_SEND_DAILY_LIMIT: '20',
  });
  await subscribe(browser, 'phone');
  await putDays(browser, vault, [TOMORROW]);
  await addDevices(accountId, names(30), '2026-12-26');
  const push = pushService((name) => (name.endsWith('1') ? 410 : name.endsWith('2') ? 500 : 201));
  expect((await measure(() => runAt(server, first(TOMORROW)))).written).toBe(10);
  expect(push.arrived()).toHaveLength(10);
  expect((await measure(() => runAt(server, second(TOMORROW)))).written).toBe(10);
  expect(push.arrived()).toHaveLength(10);
});

it('100 台が 20 個ずつの保管庫に入っていても、朝の 1 回と片付けで読む行は 1 万行に届かない', async () => {
  const { server, browser, accountId, vault, measure } = await setUp();
  await subscribe(browser, 'phone');
  await putDays(browser, vault, [TOMORROW]);
  await addDevices(accountId, names(99), '2026-12-26');
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO vaults WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20) SELECT 'v' || i, 'household', 1, 0, NULL, 0 FROM n",
    ),
    env.DB.prepare(
      "INSERT INTO household_members SELECT id, ?, 'x', 1, 1, 'x', 1, 1, 0, NULL, 'edit', NULL, 0 FROM vaults WHERE kind = 'household'",
    ).bind(accountId),
    env.DB.prepare(
      "INSERT INTO reminder_days SELECT id, 1, 0, '[]', '', 1 FROM vaults WHERE kind = 'household'",
    ),
  ]);
  pushService();
  // どの保管庫も知らせる日でなく、すべてを見終えるとき
  const morning = (await measure(() => runAt(server, first(TOMORROW)))).read;
  const cleaning = (await measure(() => runDaily(server))).read;
  // 受ける端末が 1 台もなく、すべての人の端末を見終えるとき
  await env.DB.prepare('DELETE FROM push_subscriptions').run();
  const opening = (await measure(() => browser.get(REMINDER))).read;
  expect(morning).toBeLessThan(8_000);
  expect(cleaning).toBeLessThan(8_000);
  expect(opening).toBeLessThan(8_000);
});
