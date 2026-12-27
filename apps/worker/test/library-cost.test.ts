// 製品の API が 1 回で書く行の数。D1 の無料の枠を使い切らせない (docs/cost.md)。
// tools/deploy/config.test.ts が、この数に 1 日の上限を掛けて確かめる。増えたら、両方と文書を直す
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { captureMail, count, register, Server } from './support/client.ts';
import { fillVault, Library } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY, runDaily } from './support/reset.ts';

async function setUp() {
  const sent = captureMail();
  const { DB, written, read } = meteredD1(env.DB);
  const server = new Server({ DB });
  const { browser, account } = await register(server, sent);
  const library = new Library(browser, account);
  /** 書いた行の数 */
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = written();
    await action();
    return written() - before;
  };
  return { server, account, library, rowsOf, read };
}

it('1 回で書く行は、足す・直す・消す・完全に消すのどれも、片付けを入れて 8 行まで', async () => {
  const { server, library, rowsOf } = await setUp();
  // 使用量と回数の行がもうある、2 回目以降で数える
  await library.add();
  const id = crypto.randomUUID();
  const rows = [
    await rowsOf(() => library.write(id, 0)),
    await rowsOf(() => library.write(id, 1)),
    await rowsOf(() => library.write(id, 2, { deleted: true })),
    await rowsOf(() => library.purge(id, 3)),
  ];
  expect(rows).toEqual([7, 6, 6, 6]);
  // 断るときと読むときは、1 行も書かない
  expect(await rowsOf(() => library.put(id, 1))).toBe(0);
  expect(await rowsOf(() => library.page())).toBe(0);
  // 送信の ID の行は、90 日で 1 行ずつ消える
  expect(await count('product_writes')).toBe(4);
  await runDaily(server, server.time + 90 * DAY);
  expect([await count('product_writes'), await count('product_write_counts')]).toEqual([0, 0]);
});

it('1 日 1 回の片付けは、1 度に 1,000 個までを完全に消し、残りは次の日に続ける', async () => {
  const { server, account, library, rowsOf } = await setUp();
  const { accountId } = account.request;
  await library.add();
  await env.DB.prepare('DELETE FROM products').run();
  await fillVault(library.vaultId, accountId, 1_100);
  await env.DB.batch([
    env.DB.prepare('UPDATE products SET deleted_at = 0'),
    env.DB.prepare('UPDATE storage_usage SET record_bytes = 1100 * 30'),
  ]);
  // 見回りの回数と位置の 2 行を含む
  expect(await rowsOf(() => runDaily(server))).toBe(2_005);
  expect(await count('products', 'record IS NULL')).toBe(1_000);
  await runDaily(server);
  expect(await count('products', 'record IS NULL')).toBe(1_100);
  expect(await count('storage_usage', 'record_bytes <> 0')).toBe(0);
}, 20_000);

it('2,000 個ある保管庫でも、断るときと足すときに読む行は少ない', async () => {
  const { account, library, read } = await setUp();
  await fillVault(library.vaultId, account.request.accountId, 1_999);
  const before = read();
  await library.add();
  expect((await library.put(crypto.randomUUID(), 0)).status).toBe(409);
  expect(read() - before).toBeLessThan(200);
}, 20_000);

it('アカウントを消すときの行は、製品と送信の ID 1 つにつき 1 行ずつ', async () => {
  const { server, account, library, rowsOf } = await setUp();
  const { accountId } = account.request;
  await fillVault(library.vaultId, accountId, 1_000);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO product_writes SELECT vault_id, id, id, 1, ${String(server.time + DAY)} FROM products`,
    ),
    env.DB.prepare("UPDATE accounts SET detached_at = 0, detached_by = 'reset'"),
    env.DB.prepare("UPDATE storage_usage SET record_bytes = 30000 WHERE scope = 'all'"),
    env.DB.prepare('INSERT INTO storage_usage (scope, record_bytes) VALUES (?, 30000)').bind(
      accountId,
    ),
  ]);
  const rows = await rowsOf(() => runDaily(server));
  expect([await count('accounts'), await count('products')]).toEqual([0, 0]);
  expect(rows).toBeGreaterThan(2_000);
  expect(rows).toBeLessThan(2_020);
}, 20_000);
