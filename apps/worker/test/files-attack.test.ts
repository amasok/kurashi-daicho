// ファイルの API を壊しにいくテスト。files.test.ts と files-cost.test.ts の外側を確かめる
import { ENCRYPTED_CHUNK_BYTES } from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { warmUp } from '../src/app/warm-up.ts';
import { deleteFiles } from '../src/contexts/library/infrastructure/file-cleanup.ts';
import {
  Browser,
  captureMail,
  count,
  expectError,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
} from './support/client.ts';
import {
  chunkOf,
  expectCovered,
  faultyD1,
  Files,
  meteredR2,
  operations,
  stored,
} from './support/files.ts';
import { Library } from './support/library.ts';
import { withoutRates } from './support/logs.ts';
import { DAY, runDaily } from './support/reset.ts';

async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { FILES, calls } = meteredR2();
  const server = new Server({ FILES, ...overrides });
  const { browser, account } = await register(server, sent);
  await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
  const library = new Library(browser, account);
  return { sent, server, browser, account, library, files: new Files(library), calls };
}

/** もう 1 人。同じサーバーを使う */
async function another(server: Server, sent: ReturnType<typeof captureMail>) {
  const { browser, account } = await register(server, sent, OTHER_ALLOWED);
  await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
  const library = new Library(browser, account);
  return { browser, account, library, files: new Files(library) };
}

const allUsage = () =>
  env.DB.prepare("SELECT file_bytes AS bytes, files FROM storage_usage WHERE scope = 'all'").first<{
    bytes: number;
    files: number;
  }>();

describe('同じ ID の登録を同時に送る', () => {
  it('大きさが違っても、人が違っても、通るのは 1 つで、その大きさだけを数える', async () => {
    const { server, sent, files } = await setUp();
    const other = await another(server, sent);
    for (let round = 0; round < 5; round++) {
      const id = crypto.randomUUID();
      const before = (await allUsage()) ?? { bytes: 0, files: 0 };
      const sizes = [100, 30_000_000, 101, 30];
      const results = await Promise.all(
        sizes.map((bytes, index) => (index % 2 ? other.files : files).register(id, bytes)),
      );
      const won = sizes.filter((_size, index) => results[index]?.status === 204);
      expect(won).toHaveLength(1);
      // 負けた方は、例外 (500) ではなく、使われていると返す
      expect(results.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409]);
      expect(await allUsage()).toEqual({
        bytes: before.bytes + (won[0] ?? 0),
        files: before.files + 1,
      });
      await expectCovered();
    }
  });
});

describe('大きさと番号を偽る', () => {
  it('重ねた Content-Length や、番号に合わない長さは、R2 を呼ばず、回数も数えない', async () => {
    const { files, calls } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, ENCRYPTED_CHUNK_BYTES + 100);
    for (const length of ['100, 100', '0100', '+100', '100.0', '9999999999999999999']) {
      const response = await files.put(id, 1, chunkOf(100), { 'Content-Length': length });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    // 最後の断片の長さで前の断片を送る。前の断片の長さで最後を送る
    await expectError(await files.put(id, 0, chunkOf(100)), 400, 'invalid_request');
    const full = { 'Content-Length': String(ENCRYPTED_CHUNK_BYTES) };
    await expectError(await files.put(id, 1, chunkOf(100), full), 400, 'invalid_request');
    for (const number of ['0%00', '1e0', '%201', '1%20']) {
      await expectError(await files.put(id, number, chunkOf(100)), 404, 'not_found');
    }
    expect([calls.write, (await operations()).write]).toEqual([0, 0]);
    expect(await count('file_chunks')).toBe(0);
  });

  it('HEAD で読んでも、読み取りの回数に数え、上限を超えて R2 を呼ばない', async () => {
    const { files, library, browser, calls } = await setUp({ R2_READ_DAILY_LIMIT: '3' });
    const id = await files.upload();
    await library.add({ fileIds: [id] });
    const statuses = [];
    for (let index = 0; index < 6; index++) {
      const path = `/api/library/files/${id}/chunks/0`;
      statuses.push((await browser.send(path, { method: 'HEAD' })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429, 429]);
    expect([calls.read, (await operations()).read]).toEqual([3, 3]);
  });
});

it('1,000 件の区切りがファイルの途中に来ても、何周しても 2 重に数えず、30 日後に残らず消す', async () => {
  const { server } = await setUp();
  const idOf = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  // 999 個の 1 断片のファイルの後ろに、3 断片のファイル。2 つ目の断片から次の一覧になる
  const keys = [
    ...Array.from({ length: 999 }, (_, index) => `${idOf(index)}/0`),
    ...[0, 1, 2].map((number) => `${idOf(999)}/${String(number)}`),
  ];
  for (let start = 0; start < keys.length; start += 100) {
    await Promise.all(keys.slice(start, start + 100).map((key) => env.FILES.put(key, chunkOf(30))));
  }
  await runDaily(server, (server.time += DAY));
  expect(await allUsage()).toEqual({ bytes: 1_000 * 30, files: 1_000 });
  for (let day = 0; day < 5; day++) {
    await runDaily(server, (server.time += DAY));
    expect(await allUsage()).toEqual({ bytes: 1_002 * 30, files: 1_000 });
    expect(await count('files', 'chunks = 3 AND bytes = 90')).toBe(1);
    // 数え済みのものを見ても止まらず、2 日で 1 周する
    if (day % 2 === 0) {
      expect(await count('r2_audit', `finished_at = ${String(server.time)}`)).toBe(1);
    }
  }
  server.time += 31 * DAY;
  await runDaily(server);
  await runDaily(server, (server.time += DAY));
  expect([await stored(), await expectCovered(), await count('files')]).toEqual([[], 0, 0]);
}, 90_000);

describe('D1 を前の時点に戻す (docs/release.md の手順)', () => {
  const TABLES = ['files', 'file_chunks', 'storage_usage', 'r2_audit'] as const;

  /** 手順の SQL を、文書から読む。時刻だけは、テストの時計にする */
  function restoreSteps(now: number) {
    const [, steps = ''] = /```sql\n([^]*?)```/.exec(env.RELEASE_DOC) ?? [];
    const queries = steps.split(';').map((query) => query.trim().replaceAll(/\s+/g, ' '));
    expect(queries.filter((query) => query !== '')).toHaveLength(7);
    return queries
      .filter((query) => query !== '')
      .map((query) =>
        env.DB.prepare(query.replaceAll('unixepoch()', String(Math.floor(now / 1000)))),
      );
  }

  async function snapshot() {
    const rows = new Map<string, Record<string, unknown>[]>();
    for (const table of TABLES) {
      rows.set(table, (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results);
    }
    return async () => {
      await env.DB.batch(
        [...TABLES].reverse().map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
      );
      for (const table of TABLES) {
        for (const row of rows.get(table) ?? []) {
          const columns = Object.keys(row);
          await env.DB.prepare(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          )
            .bind(...Object.values(row))
            .run();
        }
      }
    };
  }

  it('見回りの途中の位置に戻っても、手順の後の 1 周で、R2 にある量まで数え直す', async () => {
    const { server, files, library } = await setUp();
    const early = await files.upload();
    // 見回りが途中まで進んだ状態。後から足す名前は、位置より前にも後ろにもある
    await env.DB.prepare('UPDATE r2_audit SET position = ?, finished_at = 1')
      .bind('88888888-0000-4000-8000-000000000000/0')
      .run();
    const restore = await snapshot();
    const lost = ['11111111-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000002'];
    for (const id of lost) await files.upload(200, id);
    await library.add({ fileIds: lost });
    await files.remove(early);
    await runDaily(server, (server.time += 2 * DAY));
    await restore();
    await env.DB.batch(restoreSteps(server.time));
    await runDaily(server);
    expect(await count('r2_audit', 'finished_at IS NOT NULL')).toBe(1);
    const actual = (await stored()).reduce((sum, { size }) => sum + size, 0);
    expect(actual).toBe(400);
    // 戻した行の early は、R2 にはもうないが、数えたまま (多い側)
    expect(await expectCovered()).toBe(500);
    await runDaily(server, (server.time += 31 * DAY));
    await runDaily(server, (server.time += DAY));
    expect([await stored(), await expectCovered()]).toEqual([[], 0]);
  });

  it('戻した後の 30 日は、送っている途中に戻ったファイルを消さず、付け直せる', async () => {
    const { server, files, library } = await setUp();
    const id = await files.upload();
    const restore = await snapshot();
    await restore();
    await env.DB.batch(restoreSteps(server.time));
    await runDaily(server, server.time + 29 * DAY);
    expect((await library.put(crypto.randomUUID(), 0, { fileIds: [id] })).status).toBe(200);
    expect((await files.read(id)).status).toBe(200);
  });

  it('同じ ID を大きく登録し直した後に戻したら、数え足りないことを知らせる', async () => {
    const { server, files } = await setUp();
    const id = await files.upload(30);
    const restore = await snapshot();
    await files.remove(id);
    await runDaily(server, (server.time += 2 * DAY));
    await files.upload(100, id);
    await restore();
    await env.DB.batch(restoreSteps(server.time));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runDaily(server);
    expect(withoutRates(logged.mock.calls)).toEqual([['uncounted_file']]);
  });
});

it('片付けが重なる間に同じ ID が登録し直されても、新しいファイルの行と使用量を消さない', async () => {
  const { server, files } = await setUp();
  const id = await files.upload();
  await files.remove(id);
  server.time += 2 * DAY;
  const { FILES } = env;
  const bucket = {
    put: () => Promise.reject(new Error('unused')),
    get: () => Promise.reject(new Error('unused')),
    list: () => Promise.reject(new Error('unused')),
    delete: async (_permit: unknown, keys: string[]) => {
      await FILES.delete(keys);
      await runDaily(server);
      await files.upload(100, id);
    },
  };
  await deleteFiles(env.DB, bucket, { writesPerDay: 100, readsPerDay: 100 }, server.time);
  expect(await stored()).toHaveLength(1);
  expect(await expectCovered()).toBe(100);
});

// 決まった乱数で、上限を小さくして混ぜる。同時に動かすので、seed が同じでも並びは少し変わる
it.each([3, 29, 101])(
  'アカウントの削除・完全な削除・複数の断片を混ぜて同時に動かしても、数えた量と上限を守る (seed %i)',
  async (first) => {
    let seed = first;
    const pick = (size: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % size;
    };
    const limits = { bytes: 3 * ENCRYPTED_CHUNK_BYTES, write: 30, read: 6 };
    const { sent, server, browser, account, library, files } = await setUp({
      R2_STORAGE_LIMIT_BYTES: String(limits.bytes),
      R2_WRITE_DAILY_LIMIT: String(limits.write),
      R2_READ_DAILY_LIMIT: String(limits.read),
    });
    const other = await another(server, sent);
    // D1 と R2 が失敗する組
    const r2 = meteredR2(() => ([undefined, undefined, 'before', 'after'] as const)[pick(4)]);
    const broken = new Server({
      ...server.env,
      DB: faultyD1(() => (pick(15) === 0 ? (['before', 'after'] as const)[pick(2)] : undefined)),
      FILES: r2.FILES,
    });
    const copy = new Browser(broken);
    copy.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
    const flaky = new Files(new Library(copy, account));

    const users = [
      { library, files, products: [await library.add()] },
      { library: other.library, files: other.files, products: [await other.library.add()] },
    ];
    const ids: { id: string; large: boolean }[] = [];
    // 何も通らないまま緑にならないように、通った数を数える
    const done = { attached: 0, read: 0 };
    const current = async (id: string) =>
      (await env.DB.prepare('SELECT version FROM products WHERE id = ?')
        .bind(id)
        .first<number>('version')) ?? 0;

    const idle = () => done.attached === 0 || done.read === 0;
    for (let round = 0; round < 50 || (round < 500 && idle()); round++) {
      broken.time = server.time;
      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const who = pick(4) === 0 ? 1 : 0;
          const user = users[who] ?? users[0];
          if (!user) return;
          const target = who === 0 && pick(3) === 0 ? flaky : user.files;
          const action = pick(12);
          // 自分の生きているファイルを主に選ぶ。ときどき、消したものや人のものも混ぜる
          const { results: own } = await env.DB.prepare(
            "SELECT id, chunks > 1 AS large FROM files WHERE vault_id = ? AND state <> 'deleting' ORDER BY created_at, bytes, state",
          )
            .bind(user.library.vaultId)
            .all<{ id: string; large: number }>();
          const live = own.map(({ id, large }) => ({ id, large: large === 1 }));
          const file = (pick(5) === 0 ? ids[pick(ids.length + 1)] : live[pick(live.length)]) ?? {
            id: crypto.randomUUID(),
            large: false,
          };
          const size = file.large ? ENCRYPTED_CHUNK_BYTES + 100 : 100;
          const product = user.products[pick(user.products.length)] ?? crypto.randomUUID();
          if (action <= 1) {
            const created = { id: crypto.randomUUID(), large: pick(4) === 0 };
            ids.push(created);
            const bytes = created.large ? ENCRYPTED_CHUNK_BYTES + 100 : 100;
            const registered = await target.register(created.id, bytes);
            if (registered.status === 204 && action === 0) {
              await target.put(created.id, created.large ? 1 : 0, chunkOf(100));
            }
          } else if (action <= 3) {
            if (file.large && pick(4) === 0) {
              await target.put(file.id, 0, chunkOf(ENCRYPTED_CHUNK_BYTES));
            } else {
              await target.put(file.id, file.large ? 1 : 0, chunkOf(100));
            }
          } else if (action === 4) {
            await target.register(file.id, size);
          } else if (action === 5) {
            await target.remove(file.id);
          } else if (action === 6) {
            const fileIds = pick(3) === 0 ? [] : [file.id];
            const response = await user.library.put(product, await current(product), {
              fileIds,
              deleted: pick(5) === 0,
            });
            if (response.status === 200 && fileIds.length > 0) done.attached++;
          } else if (action === 7) {
            await user.library.purge(product, await current(product));
          } else if (action === 8) {
            const id = crypto.randomUUID();
            if ((await user.library.put(id, 0, { fileIds: [file.id] })).status === 200) {
              user.products.push(id);
              done.attached++;
            }
          } else {
            const response = await target.read(file.id);
            if (response.status === 200) done.read++;
            await response.body?.cancel();
          }
        }),
      );
      const total = await expectCovered();
      expect(total).toBeLessThanOrEqual(limits.bytes);
      const { results } = await env.DB.prepare('SELECT kind, operations FROM r2_operations').all<{
        kind: 'write' | 'read';
        operations: number;
      }>();
      for (const row of results) expect(row.operations).toBeLessThanOrEqual(limits[row.kind]);
      if (pick(6) === 0) {
        server.time += (1 + pick(3)) * DAY;
        broken.time = server.time;
        await Promise.all([runDaily(server), runDaily(broken, server.time)]);
        await expectCovered();
      }
      // 途中で、もう 1 人のアカウントを消す
      if (round === 30) {
        await env.DB.prepare('UPDATE accounts SET detached_at = 0, detached_by = ?1 WHERE id = ?1')
          .bind(other.account.request.accountId)
          .run();
        await runDaily(server);
        expect(await count('accounts')).toBe(1);
        await expectCovered();
      }
    }
    expect(ids.length).toBeGreaterThan(10);
    expect(done.attached).toBeGreaterThan(0);
    expect(done.read).toBeGreaterThan(0);
    // 製品を残さず消して待てば、R2 も使用量も空になる
    for (const product of users[0]?.products ?? []) {
      const version = await current(product);
      await library.put(product, version, { fileIds: [] });
    }
    for (let day = 0; day < 4; day++) await runDaily(server, (server.time += 31 * DAY));
    expect([await stored(), await expectCovered(), await count('files')]).toEqual([[], 0, 0]);
  },
  120_000,
);

it('起動のときの空の要求は、本物の D1 と R2 に触らない。後の要求はそのまま通る', async () => {
  const spies = [
    vi.spyOn(env.DB, 'prepare'),
    vi.spyOn(env.DB, 'batch'),
    vi.spyOn(env.FILES, 'put'),
    vi.spyOn(env.FILES, 'get'),
    vi.spyOn(env.FILES, 'delete'),
    vi.spyOn(env.FILES, 'list'),
  ];
  await Promise.all([warmUp(createApp()), warmUp(createApp())]);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  const { files } = await setUp();
  await files.upload();
  await expectCovered();
});
