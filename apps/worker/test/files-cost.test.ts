// R2 の請求を出さないための決まり (docs/stage-3.md の「請求が出る経路の確かめ」)
import { ENCRYPTED_CHUNK_BYTES } from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  Browser,
  captureMail,
  count,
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
import { meteredD1 } from './support/metered.ts';
import { DAY, runDaily } from './support/reset.ts';

type Fault = 'before' | 'after' | undefined;

/** 失敗しない組と、同じセッションで、D1 と R2 を失敗させられる組 */
async function setUp() {
  const sent = captureMail();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const server = new Server();
  const { browser, account } = await register(server, sent);
  // 日を進めても、セッションが切れないようにする
  await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
  const library = new Library(browser, account);
  const files = new Files(library);
  const faulty = (d1: () => Fault, r2: (method: string) => Fault = () => undefined) => {
    const { FILES, calls } = meteredR2(r2);
    const broken = new Server({ DB: faultyD1(d1), FILES });
    broken.time = server.time;
    const copy = new Browser(broken);
    copy.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
    return { server: broken, files: new Files(new Library(copy, account)), calls };
  };
  return { sent, logged, server, browser, account, library, files, faulty };
}

/** n 回目の呼び出しだけを失敗させる */
function failOnce(at: number, fault: Fault) {
  let calls = 0;
  return { next: () => (calls++ === at ? fault : undefined), reached: () => calls > at };
}

describe('D1 が失敗したとき', () => {
  it.each(['before', 'after'] as const)(
    'D1 がずっと使えなければ (%s)、どの操作でも R2 を 1 回も呼ばない',
    async (fault) => {
      const { files, library, faulty } = await setUp();
      const [attached, waiting] = [await files.upload(), crypto.randomUUID()];
      await library.add({ fileIds: [attached] });
      await files.register(waiting, 100);
      // セッションを確かめる 1 回目だけは通し、その先をすべて失敗させる
      for (const passed of [0, 1]) {
        let calls = 0;
        const broken = faulty(() => (calls++ < passed ? undefined : fault));
        for (const call of [
          () => broken.files.put(waiting, 0, chunkOf(100)),
          () => broken.files.read(attached),
          () => broken.files.register(crypto.randomUUID(), 100),
          () => broken.files.remove(waiting),
        ]) {
          calls = 0;
          expect((await call()).status).toBe(500);
        }
        calls = passed;
        await runDaily(broken.server, broken.server.time + 2 * DAY);
        expect(broken.calls).toEqual({ write: 0, read: 0 });
      }
    },
  );

  it('置く・読む・片付けのどこで D1 が失敗しても、数えた回数より多く R2 を呼ばない', async () => {
    const { files, library, faulty, server } = await setUp();
    const attached = await files.upload();
    await library.add({ fileIds: [attached] });
    const actions = [
      async ({ files: target }: ReturnType<typeof faulty>) => {
        const id = crypto.randomUUID();
        await files.register(id, 100);
        await target.put(id, 0, chunkOf(100));
      },
      async ({ files: target }: ReturnType<typeof faulty>) => {
        await (await target.read(attached)).body?.cancel();
      },
      async ({ server: target }: ReturnType<typeof faulty>) => {
        await files.upload();
        server.time += 2 * DAY;
        await runDaily(target, server.time);
      },
    ];
    for (const action of actions) {
      for (const fault of ['before', 'after'] as const) {
        for (let at = 0; ; at++) {
          const { next, reached } = failOnce(at, fault);
          const broken = faulty(next);
          broken.server.time = server.time;
          // 途中の片付けで消える、古い日の分は入れない
          const since = server.time;
          const before = await operations(since);
          await action(broken);
          const after = await operations(since);
          // 操作の準備で使う、失敗しない組の分も数えてあるので、差は多めに出る
          expect(broken.calls.write).toBeLessThanOrEqual(after.write - before.write);
          expect(broken.calls.read).toBeLessThanOrEqual(after.read - before.read);
          await expectCovered();
          if (!reached()) break;
        }
      }
    }
    // 残ったものも、次の日には消える
    server.time += 2 * DAY;
    await runDaily(server);
    expect((await stored()).map(({ key }) => key)).toEqual([`${attached}/0`]);
    expect(await expectCovered()).toBe(100);
  }, 60_000);

  it('置く前の D1 (セッション・許可) が失敗したら、R2 を呼ばない。置いた後の失敗は、送り直せる', async () => {
    const { files, faulty } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const results = [];
    for (let at = 0; at < 3; at++) {
      const { files: broken, calls } = faulty(failOnce(at, 'after').next);
      results.push([(await broken.put(id, 0, chunkOf(100))).status, calls.write]);
      if (at === 2) continue;
      expect((await files.arrived(id)).arrived).toEqual([]);
    }
    expect(results).toEqual([
      [500, 0],
      [500, 0],
      [500, 1],
    ]);
    expect((await files.put(id, 0, chunkOf(100))).status).toBe(204);
  });
});

it('登録・途中で切る・やめる・送り直す・付ける・外す・消すを無作為に混ぜても、数えた量が R2 の量を下回らない', async () => {
  const { sent, server, files, library, faulty } = await setUp();
  const { browser, account } = await register(server, sent, OTHER_ALLOWED);
  await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
  const other = new Files(new Library(browser, account));
  // 同じ並びになるように、決まった乱数で選ぶ。片付けの文の数が変わると並びがずれ、最後に残る
  // ファイルが少なくなることがある。そのときは種を替える (量の確かめは、どの種でも成り立つ)
  let seed = 13;
  const pick = (size: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % size;
  };
  const faults = [undefined, undefined, undefined, 'before', 'after'] as const;
  const broken = faulty(
    () => (pick(12) === 0 ? faults[3 + pick(2)] : undefined),
    () => faults[pick(5)],
  );
  const ids: string[] = [];
  const product = await library.add();
  const some = () => ids[pick(ids.length)] ?? crypto.randomUUID();
  const targets = [files, broken.files, other];

  for (let round = 0; round < 60; round++) {
    broken.server.time = server.time;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const target = targets[pick(3)] ?? files;
        const action = pick(9);
        const id = some();
        if (action <= 1) {
          const [created, large] = [crypto.randomUUID(), pick(8) === 0];
          ids.push(created);
          await target.register(created, large ? ENCRYPTED_CHUNK_BYTES + 100 : 100);
          if (large) await target.put(created, 1, chunkOf(100));
        } else if (action <= 4) {
          await target.put(id, 0, chunkOf(100));
        } else if (action === 5) {
          // 途中で切れる
          await target.put(id, 0, chunkOf(pick(100)), { 'Content-Length': '100' });
        } else if (action === 6) {
          await target.remove(id);
        } else if (action === 7) {
          const version = await env.DB.prepare('SELECT version FROM products').first<number>(
            'version',
          );
          await library.put(product, version ?? 0, { fileIds: pick(3) === 0 ? [] : [id] });
        } else {
          await (await target.read(id)).body?.cancel();
        }
      }),
    );
    await expectCovered();
    if (pick(5) === 0) {
      server.time += pick(3) * DAY;
      await runDaily(pick(2) === 0 ? server : broken.server, server.time);
      await expectCovered();
    }
    const { write, read } = await operations();
    expect(broken.calls.write).toBeLessThanOrEqual(write);
    expect(broken.calls.read).toBeLessThanOrEqual(read);
  }
  expect(await count('files')).toBeGreaterThan(5);
  // すべて外して待てば、R2 も使用量も空になる
  const version = await env.DB.prepare('SELECT version FROM products').first<number>('version');
  await library.write(product, version ?? 0, { fileIds: [] });
  server.time += 31 * DAY;
  await runDaily(server);
  expect([await stored(), await expectCovered(), await count('files')]).toEqual([[], 0, 0]);
}, 60_000);

describe('片付け', () => {
  it('どこで止めても、次の日に続きから終わる', async () => {
    const { server, files, faulty } = await setUp();
    for (const target of ['d1', 'r2'] as const) {
      for (const fault of ['before', 'after'] as const) {
        for (let at = 0; ; at++) {
          for (let index = 0; index < 3; index++) await files.upload();
          server.time += 2 * DAY;
          const { next, reached } = failOnce(at, fault);
          const broken = target === 'd1' ? faulty(next) : faulty(() => undefined, next);
          await runDaily(broken.server, server.time);
          await expectCovered();
          server.time += DAY;
          await runDaily(server);
          expect([await stored(), await expectCovered(), await count('files')]).toEqual([[], 0, 0]);
          if (!reached()) break;
        }
      }
    }
  }, 60_000);

  it('1 回に 1,000 個ずつ、1 日に 3,000 個まで消す。2 つ同時に動いても、2 重に減らさない', async () => {
    const { server, account } = await setUp();
    const { accountId, vault } = account.request;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO files
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
         SELECT printf('00000000-0000-4000-8000-%012d', i), ?1, ?2, NULL, NULL, 30000000, 8, 'deleting', 0, NULL FROM n`,
      ).bind(vault.id, accountId),
      env.DB.prepare(
        "UPDATE storage_usage SET file_bytes = 500 * 30000000, files = 500 WHERE scope = 'all'",
      ),
      env.DB.prepare(
        'INSERT INTO storage_usage VALUES (?, 0, 500 * 30000000, 500) ON CONFLICT DO UPDATE SET file_bytes = excluded.file_bytes, files = 500',
      ).bind(accountId),
    ]);
    const { FILES, calls } = meteredR2();
    const sizes: number[] = [];
    const remove = FILES.delete.bind(FILES);
    FILES.delete = (keys) => {
      sizes.push(keys.length);
      return remove(keys);
    };
    await runDaily(new Server({ FILES }), server.time);
    expect(sizes).toEqual([1_000, 1_000, 1_000]);
    expect([calls.write, await count('files')]).toEqual([4, 125]);
    await expectCovered();
    await Promise.all([1, 2].map(() => runDaily(server, server.time + DAY)));
    expect([await count('files'), await expectCovered()]).toEqual([0, 0]);
  }, 30_000);
});

describe('見回り', () => {
  /** 前の時点に戻した D1 のように、行だけをなくす */
  const forget = async (...ids: string[]) => {
    for (const id of ids) {
      await env.DB.batch([
        env.DB.prepare(
          'UPDATE storage_usage SET files = files - 1, file_bytes = file_bytes - (SELECT bytes FROM files WHERE id = ?)',
        ).bind(id),
        env.DB.prepare('DELETE FROM files WHERE id = ?').bind(id),
      ]);
    }
  };

  it('行のないファイルを数え、2 周しても 2 重に数えない。30 日後に消す', async () => {
    const { server, files, library, logged } = await setUp();
    const kept = await files.upload(300);
    await library.add({ fileIds: [kept] });
    const [large, small] = [await files.upload(ENCRYPTED_CHUNK_BYTES + 100), await files.upload()];
    await forget(large, small);
    const total = 300 + ENCRYPTED_CHUNK_BYTES + 200;
    for (let lap = 0; lap < 3; lap++) {
      await runDaily(server, (server.time += DAY));
      expect(await expectCovered()).toBe(total);
      expect(await count('r2_audit', `finished_at = ${String(server.time)}`)).toBe(1);
    }
    expect(withoutRates(logged.mock.calls)).toEqual([['uncounted_file']]);
    // 持ち主がないので、だれも読めず、付けられない
    expect((await files.status(small)).status).toBe(404);
    expect((await library.put(crypto.randomUUID(), 0, { fileIds: [small] })).status).toBe(409);
    expect((await files.register(small, 100)).status).toBe(409);
    await runDaily(server, (server.time += 30 * DAY));
    expect((await stored()).map(({ key }) => key)).toEqual([`${kept}/0`]);
    expect(await expectCovered()).toBe(300);
  });

  it('断片が別の日に見つかっても、足りない分だけを足す。登録したファイルの断片の行がなくても、足さない', async () => {
    const { server, files } = await setUp();
    const id = crypto.randomUUID();
    await env.FILES.put(`${id}/3`, chunkOf(50));
    await runDaily(server, (server.time += DAY));
    expect(await expectCovered()).toBe(50);
    await env.FILES.put(`${id}/0`, chunkOf(70));
    await runDaily(server, (server.time += DAY));
    expect(await expectCovered()).toBe(120);
    expect(await count('files', 'chunks = 4')).toBe(1);

    const registered = await files.upload();
    await env.DB.prepare('DELETE FROM file_chunks WHERE file_id = ?').bind(registered).run();
    await runDaily(server, server.time);
    expect(await expectCovered()).toBe(220);
    // 断片の行がなくても、R2 から消える
    await files.remove(registered);
    await runDaily(server, (server.time += DAY));
    expect(await stored()).toHaveLength(2);
    expect(await expectCovered()).toBe(120);
  });

  it('1,000 件ずつ、次の日に続きから見て、何周しても数は同じ。途中で止まっても、飛ばさない', async () => {
    const { server, faulty } = await setUp();
    const ids = Array.from({ length: 1_005 }, () => crypto.randomUUID());
    for (let start = 0; start < ids.length; start += 100) {
      await Promise.all(
        ids.slice(start, start + 100).map((id) => env.FILES.put(`${id}/0`, chunkOf(30))),
      );
    }
    // どの D1 と R2 の失敗でも、数えないまま先へ進まない
    for (let at = 0; ; at++) {
      const { next, reached } = failOnce(at, 'before');
      await runDaily(faulty(next, next).server, server.time);
      const [position, files] = [await count('r2_audit', "position <> ''"), await count('files')];
      expect(files).toBe(position === 1 ? 1_000 : 0);
      if (position === 1 || !reached()) break;
    }
    expect(await count('files')).toBe(1_000);
    for (let day = 0; day < 4; day++) await runDaily(server, (server.time += DAY));
    expect(await count('files')).toBe(1_005);
    expect(await expectCovered()).toBe(1_005 * 30);
  }, 60_000);

  it('アプリが作らない名前があれば、知らせて、先へ進む', async () => {
    const { server, logged } = await setUp();
    for (const key of ['memo.txt', `${crypto.randomUUID()}/100`, `${crypto.randomUUID()}/00`]) {
      await env.FILES.put(key, 'x');
    }
    await runDaily(server);
    expect(withoutRates(logged.mock.calls)).toEqual([['uncounted_file']]);
    expect([await count('files'), await count('r2_audit', 'finished_at > 0')]).toEqual([0, 1]);
  });
});

// tools/deploy/config.test.ts が、この数に 1 日の上限を掛けて確かめる。増えたら、両方と文書を直す
it.each([1, 40])(
  'D1 に書く行は、1 断片のファイル 1 つにつき、登録から消し終わるまでで 12 行、読むのは 1 行まで (%i 個)',
  async (size) => {
    const { server, browser, account } = await setUp();
    const { DB, written } = meteredD1(env.DB);
    const metered = new Browser(new Server({ DB }));
    metered.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
    const library = new Library(metered, account);
    const files = new Files(library);
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = written();
      await action();
      return written() - before;
    };
    // 使用量と回数の行がもうある、2 回目以降で数える
    const first = await files.upload();
    await library.add({ fileIds: [first] });
    await files.read(first);
    const plain = await rowsOf(() => library.add());
    const [ids, product] = [
      Array.from({ length: size }, () => crypto.randomUUID()),
      crypto.randomUUID(),
    ];
    const each = (action: (id: string) => Promise<Response>) => () => Promise.all(ids.map(action));
    const steps = {
      register: await rowsOf(each((id) => files.register(id, 100))),
      put: await rowsOf(each((id) => files.put(id, 0, chunkOf(100)))),
      attach: (await rowsOf(() => library.write(product, 0, { fileIds: ids }))) - plain,
      read: await rowsOf(each((id) => files.read(id))),
    };
    // 断られるときは 1 行も書かない
    expect(await rowsOf(() => files.put(ids[0] ?? '', 0, chunkOf(99)))).toBe(0);
    await library.write(product, 1, { fileIds: ids, deleted: true });
    const purge = (await rowsOf(() => library.purge(product, 2))) - (plain - 1);
    await runDaily(metered.server, server.time + DAY - 1);
    const idle = await rowsOf(() => runDaily(metered.server, server.time + DAY - 1));
    const deletion = (await rowsOf(() => runDaily(metered.server, server.time + DAY))) - idle;
    expect(await count('files')).toBe(1);
    expect({ ...steps, purge, deletion }).toEqual({
      register: 3 * size,
      put: 3 * size,
      attach: 2 * size,
      read: size,
      purge: size,
      // 一緒に消える断片の行は、手元の数には出ないが、見積もりには 1 行と数える。
      // 使用量と回数の 3 行は、1,000 個までまとめて
      deletion: 2 * size + 3,
    });
  },
);

it('付け直しと外しを繰り返しても、製品を書く 1 回につき 8 行の見積もりを超えない', async () => {
  const { browser, account, files } = await setUp();
  const ids = await Promise.all(Array.from({ length: 40 }, () => files.upload(30)));
  const { DB, written } = meteredD1(env.DB);
  const metered = new Browser(new Server({ DB }));
  metered.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
  const library = new Library(metered, account);
  const product = await library.add({ fileIds: ids });
  const writes = () =>
    env.DB.prepare('SELECT writes FROM product_write_counts').first<number>('writes');
  let version = 1;
  for (const fileIds of [[], ids, ids.slice(1), ids.slice(0, 9), ids.slice(0, 9)]) {
    const [rows, counted] = [written(), (await writes()) ?? 0];
    version = await library.write(product, version, { fileIds });
    expect(written() - rows).toBeLessThanOrEqual(8 * (((await writes()) ?? 0) - counted));
  }
}, 20_000);
