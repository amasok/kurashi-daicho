// リマインダーの合図が 1 回で読み書きする行の数と、外とのやりとりの数 (docs/stage-8.md の「費用」)。
// tools/deploy/config.test.ts が、この数に 1 日の上限を掛けて確かめる。増えたら、両方と文書を直す
import { env } from 'cloudflare:workers';
import { expect, it, vi } from 'vitest';
import { captureMail, register, Server } from './support/client.ts';
import { Library } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import { addDevices, pushService } from './support/reminder.ts';
import { runDaily } from './support/reset.ts';
import {
  addSignal,
  at,
  complete,
  newSchedule,
  ON,
  receive,
  ringingOf,
  signalsOf,
  tick,
} from './support/signals.ts';

async function setUp() {
  const sent = captureMail();
  const metered = meteredD1(env.DB);
  const { written, read, mostValues } = metered;
  /** D1 を呼んだ回数。batch は 1 回 */
  let calls = 0;
  const DB = {
    prepare: (query: string) => metered.DB.prepare(query),
    batch: (statements: D1PreparedStatement[]) => {
      calls += 1;
      return metered.DB.batch(statements);
    },
  };
  const server = new Server({ DB, ...ON });
  const { browser, account } = await register(server, sent);
  const measure = async (action: () => Promise<unknown>) => {
    const before = [written(), read(), calls] as const;
    await action();
    return {
      written: written() - before[0],
      read: read() - before[1],
      batches: calls - before[2],
    };
  };
  const { accountId, vault } = account.request;
  const library = new Library(browser, account);
  return { server, browser, accountId, vault: vault.id, library, measure, mostValues };
}

const names = (length: number) => Array.from({ length }, (_, index) => `n${String(index)}`);

/** 直接入れた合図。記録も作る */
const fill = (vault: string, size: number, nextAt: number) =>
  env.DB.batch([
    env.DB.prepare(
      `INSERT INTO products WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(size)}) SELECT ?, printf('10000000-0000-4000-8000-%012d', i), 1, 1, 'x', i + 1000, 0, NULL, 'x' FROM n`,
    ).bind(vault),
    env.DB.prepare(
      "INSERT INTO reminder_signals SELECT vault_id, id, ?, NULL, NULL, 0, ? FROM products WHERE id LIKE '10000000-%' AND vault_id = ?",
    ).bind(JSON.stringify(newSchedule()), nextAt, vault),
  ]);

it('合図を書くと 2 行、消えるときに 1 行。「やった」は 2 行。変わらなければ書かない', async () => {
  const { server, browser, vault, library, measure } = await setUp();
  const id = await addSignal(browser, vault);
  await library.write(id, 1);
  const plain = (await measure(() => library.write(id, 2))).written;
  const signal = newSchedule({ time: '08:00' });
  expect((await measure(() => library.write(id, 3, { signal }))).written - plain).toBe(2);
  expect((await measure(() => library.write(id, 4, { signal }))).written - plain).toBe(0);

  const through = server.time;
  expect((await measure(() => complete(browser, vault, id, through))).written).toBe(2);
  expect((await measure(() => complete(browser, vault, id, through))).written).toBe(0);
  expect((await measure(() => signalsOf(browser))).written).toBe(0);
  expect((await measure(() => ringingOf(browser))).written).toBe(0);
  const deleting = { deleted: true } as const;
  const deleted = (await measure(() => library.write(id, 5, deleting))).written;
  const other = await library.add();
  await library.write(other, 1);
  expect(deleted - (await measure(() => library.write(other, 2, deleting))).written).toBe(1);
});

it('1 つの文に渡す値は、合図を付けても 100 個を超えない', async () => {
  const { browser, vault, library, mostValues } = await setUp();
  const to = Array.from({ length: 20 }, () => crypto.randomUUID());
  const id = await addSignal(browser, vault, { repeat: 'weekly', weekdays: [1, 2], to });
  await library.write(id, 1, { signal: newSchedule({ to: to.slice(1) }) });
  expect(mostValues()).toBeLessThanOrEqual(100);
});

it('送るものがなければ、1 行も書かず、1 回だけ読む', async () => {
  const { server, browser, vault, measure } = await setUp();
  await receive(browser, 'phone');
  await addSignal(browser, vault);
  const idle = await measure(() => tick(server, '2026-12-27 06:01'));
  expect(idle).toMatchObject({ written: 0, batches: 1 });
});

it('50 個の合図と 30 台なら、書く行は 1 つにつき 2 行まで。外への要求と D1 は、合わせて 40 まで', async () => {
  const { server, accountId, vault, measure } = await setUp();
  await fill(vault, 60, at('2026-12-27 07:15'));
  await addDevices(accountId, names(40), '2026-12-26', 1);
  let [requests, active, most] = [0, 0, 0];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    requests += 1;
    active += 1;
    most = Math.max(most, active);
    // ほかの宛先も始められるように、1 度譲る
    await env.DB.prepare('SELECT 1').run();
    active -= 1;
    return new Response(null, { status: 201 });
  });
  const { written, batches } = await measure(() => tick(server, '2026-12-27 07:16'));
  expect([requests, most]).toEqual([30, 5]);
  // batch のほかは、署名を読む 1 回だけ
  expect(requests + batches + 1).toBeLessThanOrEqual(40);
  const used = await env.DB.prepare('SELECT sends FROM signal_counts').first<number>('sends');
  // 数を足す 1 行と、署名の 1 行は、別に数えてある
  expect(written - 2).toBeLessThanOrEqual(2 * (used ?? 0));
  expect(used).toBe(50 + 40);
});

it('保管庫が 20 個で 100 個ずつ埋まっていても、1 回と問い合わせで読む行は、文書の計算に収まる', async () => {
  const { server, browser, accountId, vault, measure } = await setUp();
  await receive(browser, 'phone');
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO vaults WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20) SELECT printf('20000000-0000-4000-8000-%012d', i), 'household', 1, 0, NULL, 0 FROM n",
    ),
    env.DB.prepare(
      "INSERT INTO household_members SELECT id, ?, 'x', 1, 1, 'x', 1, 1, 0, NULL, 'edit', NULL, 0 FROM vaults WHERE kind = 'household'",
    ).bind(accountId),
    env.DB.prepare(
      "INSERT INTO households (vault_id, manager_id, term, name, name_key_version, name_version, created_at) SELECT id, NULL, 1, 'x', 1, 1, 0 FROM vaults WHERE kind = 'household'",
    ),
  ]);
  expect((await signalsOf(browser)).vaults).toHaveLength(21);
  const later = at('2026-12-28 07:15');
  await fill(vault, 100, later);
  for (let index = 1; index <= 20; index++) {
    await fill(`20000000-0000-4000-8000-${String(index).padStart(12, '0')}`, 100, later);
  }
  const size = 2_100;
  // 何も時刻が来ていない回は、合図の表を 1 度見るだけ
  const idle = await measure(() => tick(server, '2026-12-27 06:01'));
  expect(idle.read).toBeLessThan(size + 100);
  const opening = await measure(() => ringingOf(browser));
  expect(opening.read).toBeLessThan(size + 300);
  expect((await measure(() => runDaily(server))).read).toBeLessThan(10 * size);
  pushService();
  // すべてが同じ時刻でも、1 回は 50 個まで
  await env.DB.prepare('UPDATE reminder_signals SET next_at = ?')
    .bind(at('2026-12-27 07:15'))
    .run();
  const busy = await measure(() => tick(server, '2026-12-27 07:16'));
  expect(busy.read).toBeLessThan(5 * size);
  // 開ける合図のすべてを、いま知らせているとき。記録の版も 1 つずつ引く
  await env.DB.prepare('UPDATE reminder_signals SET round_at = ?, sent = 1')
    .bind(at('2026-12-27 07:15'))
    .run();
  const ringing = await measure(() => ringingOf(browser));
  expect(ringing.read).toBeGreaterThan(2 * size);
  expect(ringing.read).toBeLessThan(2 * size + 300);
});
