// 1 つのアカウントの片付けが失敗し続けても、ほかの人の分は進む
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { captureMail, count, OTHER_ALLOWED, register, Server } from './support/client.ts';
import { withdraw } from './support/email-change.ts';
import { Files, stored } from './support/files.ts';
import { Library, setUsage } from './support/library.ts';
import { withoutRates } from './support/logs.ts';
import { DAY, runDaily } from './support/reset.ts';

async function setUp() {
  const sent = captureMail();
  const server = new Server();
  const [broken, fine] = [
    await register(server, sent),
    await register(server, sent, OTHER_ALLOWED),
  ].map(({ browser, account }) => ({
    browser,
    account,
    id: account.request.accountId,
    library: new Library(browser, account),
  }));
  if (!broken || !fine) throw new Error('unexpected');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return { server, broken, fine, logs: () => withoutRates(logged.mock.calls.splice(0)) };
}

describe('使用量のずれたアカウントがあるとき', () => {
  it('退会したほかの人は消え、失敗したことだけがログに出る', async () => {
    const { server, broken, fine, logs } = await setUp();
    for (const { library } of [broken, fine]) await library.add();
    await setUsage(broken.id, 1e9);
    for (const { browser, account } of [broken, fine]) await withdraw(browser, account);
    for (const day of [31, 32]) {
      await runDaily(server, server.time + day * DAY);
      expect(await count('accounts', `id = '${fine.id}'`)).toBe(0);
      expect(await count('accounts', `id = '${broken.id}'`)).toBe(1);
      expect(logs()).toEqual([['clean_up_failed']]);
    }
    expect(await count('vaults')).toBe(1);
  });

  it('ほかの人の、消して 30 日たった製品は、完全に消える', async () => {
    const { server, broken, fine, logs } = await setUp();
    for (const { library } of [broken, fine]) {
      await library.write(await library.add(), 1, { deleted: true });
    }
    await setUsage(broken.id, 0);
    await runDaily(server, server.time + 31 * DAY);
    const { results } = await env.DB.prepare(
      'SELECT created_by FROM products WHERE record IS NOT NULL',
    ).all();
    expect(results).toEqual([{ created_by: broken.id }]);
    expect(await count('storage_usage', `scope = '${fine.id}' AND record_bytes = 0`)).toBe(1);
    expect(logs()).toEqual([['clean_up_failed']]);
  });

  it('ファイルは、ずれた人の使用量を 0 にして、どちらの分も消える', async () => {
    const { server, broken, fine, logs } = await setUp();
    for (const { library } of [broken, fine]) await new Files(library).upload();
    await env.DB.prepare('UPDATE storage_usage SET file_bytes = 1, files = 0 WHERE scope = ?')
      .bind(broken.id)
      .run();
    await runDaily(server, server.time + 31 * DAY);
    expect([await count('files'), await stored()]).toEqual([0, []]);
    expect(await count('storage_usage', 'file_bytes <> 0 OR files <> 0')).toBe(0);
    expect(logs()).toEqual([['clean_up_failed']]);
    await runDaily(server, server.time + 32 * DAY);
    expect(logs()).toEqual([]);
  });

  it('全体の使用量が足りなければ、少なく数えずに、消さないで残す', async () => {
    const { server, fine, logs } = await setUp();
    await new Files(fine.library).upload();
    await env.DB.prepare("UPDATE storage_usage SET file_bytes = 1 WHERE scope = 'all'").run();
    await runDaily(server, server.time + 31 * DAY);
    expect(await count('files', "state = 'deleting'")).toBe(1);
    expect(await count('storage_usage', "scope = 'all' AND file_bytes = 1")).toBe(1);
    expect(logs()).toEqual([['unhandled_error']]);
  });
});
