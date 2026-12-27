// 製品の API を壊しにいく側のテスト (docs/stage-3.md、docs/cost.md)
import type { ProductState } from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  deleteExpiredWrites,
  purgeDeletedProducts,
} from '../src/contexts/library/infrastructure/cleanup.ts';
import {
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  ORIGIN,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
} from './support/client.ts';
import { expectExactUsage, fillVault, Library, recordOf, setUsage } from './support/library.ts';
import { DAY, runDaily } from './support/reset.ts';

async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  const server = new Server(overrides);
  const { browser, account } = await register(server, sent);
  const { accountId } = account.request;
  return { sent, server, browser, accountId, library: new Library(browser, account) };
}

async function another(server: Server, sent: ReturnType<typeof captureMail>) {
  const { browser, account } = await register(server, sent, OTHER_ALLOWED);
  return { accountId: account.request.accountId, library: new Library(browser, account) };
}

/** 同じ Cookie で、D1 だけを差し替えたサーバーから見る */
function through(browser: Browser, vaultId: string, DB: unknown): Library {
  const swapped = new Browser(new Server({ DB }));
  swapped.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
  return new Library(swapped, vaultId);
}

/** 片付けが、まとめてできなかった */
const failed = () => {
  throw new Error('clean up failed');
};

/** ログインを確かめた後、書く batch の直前に割り込む */
const interruptedBy = (interrupt: () => Promise<unknown>) => ({
  prepare: (query: string) => env.DB.prepare(query),
  batch: async (statements: D1PreparedStatement[]) => {
    await interrupt();
    return env.DB.batch(statements);
  },
});

/** D1 には書けたが、応答が届かない */
const losingReply = {
  prepare: (query: string) => env.DB.prepare(query),
  batch: async (statements: D1PreparedStatement[]) => {
    await env.DB.batch(statements);
    throw new Error('lost');
  },
};

/** 書き込みで変わりうる表。割り込みで変える表 (accounts など) は入れない */
async function libraryRows(): Promise<unknown[]> {
  const tables = ['products', 'product_writes', 'product_write_counts', 'storage_usage'];
  const results = await Promise.all(
    tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`).all()),
  );
  return results.map((result) => result.results);
}

interface Row {
  vault_id: string;
  id: string;
  version: number;
  change: number;
  record: string | null;
}

async function productRows(): Promise<Row[]> {
  const { results } = await env.DB.prepare(
    'SELECT vault_id, id, version, change, record FROM products ORDER BY vault_id, change',
  ).all<Row>();
  return results;
}

/** 受け取りの続きを持つ端末 */
class Device {
  after = 0;
  readonly known = new Map<string, ProductState>();
  readonly library: Library;

  #pulling: Promise<unknown> = Promise.resolve();

  constructor(library: Library) {
    this.library = library;
  }

  /** 1 台の端末は、受け取りを 1 つずつ行う */
  pull(): Promise<boolean> {
    const next = this.#pulling.then(() => this.#receive());
    this.#pulling = next;
    return next;
  }

  async #receive(): Promise<boolean> {
    const { products, more } = await this.library.page(this.after);
    for (const product of products) {
      expect(product.change).toBeGreaterThan(this.after);
      expect(product.version).toBeGreaterThanOrEqual(this.known.get(product.id)?.version ?? 0);
      this.known.set(product.id, product);
      this.after = product.change;
    }
    return more;
  }

  async expectSameAsServer(): Promise<void> {
    while (await this.pull());
    const rows = (await productRows()).filter((row) => row.vault_id === this.library.vaultId);
    const summary = (list: { id: string; version: number; record: string | null }[]) =>
      list.map(({ id, version, record }) => `${id} ${String(version)} ${record ?? '-'}`).toSorted();
    expect(summary([...this.known.values()])).toEqual(summary(rows));
  }
}

/** 決まった乱数。同じ並びで繰り返せる */
function random(seed: number) {
  let state = seed;
  return (size: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % size;
  };
}

describe('同時の要求', () => {
  it.each([11, 29, 4242])(
    '足す・直す・消す・戻す・完全に消す・片付け・受け取りを同時に流しても崩れない (seed %i)',
    async (seed) => {
      const { library, server, sent } = await setUp();
      const other = (await another(server, sent)).library;
      const libraries = [library, other];
      const devices = libraries.map((each) => new Device(each));
      const pick = random(seed);
      const ids = libraries.map(() => [] as string[]);
      const seen = new Map<string, { version: number; change: number }>();
      let later = server.time;

      for (let round = 0; round < 10; round++) {
        const statuses: number[] = [];
        await Promise.all(
          Array.from({ length: 10 }, async () => {
            const index = pick(2);
            const [target, mine] = [libraries[index], ids[index]];
            if (!target || !mine) return;
            const action = pick(9);
            const bytes = 30 + pick(2_000);
            const id = mine[pick(Math.max(mine.length, 1))];
            if (action === 0 || id === undefined) {
              const created = crypto.randomUUID();
              mine.push(created);
              statuses.push((await target.put(created, 0, { record: recordOf(bytes) })).status);
              return;
            }
            if (action === 6) {
              later += 20 * DAY;
              await purgeDeletedProducts(env.DB, later, failed);
              return;
            }
            if (action === 7) {
              await devices[index]?.pull();
              return;
            }
            if (action === 8) {
              await deleteExpiredWrites(env.DB, server.time);
              return;
            }
            // 版は古いことがある。その競争も試す
            const current = (await target.page()).products.find((each) => each.id === id);
            const version = Math.max((current?.version ?? 1) - (pick(4) === 0 ? 1 : 0), 1);
            const response =
              action === 5
                ? await target.purge(id, version)
                : await target.put(id, version, {
                    record: recordOf(bytes),
                    deleted: action === 3 || action === 4,
                  });
            statuses.push(response.status);
          }),
        );
        expect(statuses.filter((status) => ![200, 204, 404, 409].includes(status))).toEqual([]);
        await expectExactUsage();
        const rows = await productRows();
        expect(new Set(rows.map((row) => `${row.vault_id} ${String(row.change)}`)).size).toBe(
          rows.length,
        );
        for (const row of rows) {
          const key = `${row.vault_id} ${row.id}`;
          const before = seen.get(key);
          if (before) {
            // 版と変更の番号は、そろって進むか、そろって変わらない
            expect(row.version).toBeGreaterThanOrEqual(before.version);
            expect(row.change).toBeGreaterThanOrEqual(before.change);
            expect(row.change > before.change).toBe(row.version > before.version);
          }
          seen.set(key, row);
        }
      }
      for (const device of devices) await device.expectSameAsServer();
    },
    60_000,
  );

  it('続きを受け取る途中に、直す・消す・完全に消す・足すが入っても、取りこぼさない', async () => {
    const { library, accountId } = await setUp();
    await fillVault(library.vaultId, accountId, 250);
    await setUsage(accountId, 250 * 30);
    await setUsage('all', 250 * 30);
    const fixed = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const device = new Device(library);
    expect(await device.pull()).toBe(true);
    // 受け取り済みと、まだのものの両方を変える
    await library.write(fixed(5), 1);
    await library.write(fixed(150), 1, { deleted: true });
    await library.write(fixed(220), 1, { deleted: true });
    expect((await library.purge(fixed(220), 2)).status).toBe(204);
    await library.add();
    expect(await device.pull()).toBe(true);
    await library.write(fixed(1), 1, { deleted: true });
    await library.write(fixed(101), 1);
    await device.expectSameAsServer();
  }, 30_000);

  it('アカウントを消す処理と、本人とほかの人の書き込みが重なっても、使用量が合う', async () => {
    const { library, server, sent, accountId } = await setUp();
    const other = (await another(server, sent)).library;
    const ids = [await library.add(), await library.add(), await library.add()];
    const theirs = await other.add({ record: recordOf(700) });
    // いまは使えて、1 ミリ秒後の片付けで消える
    await env.DB.prepare("UPDATE accounts SET detached_at = ?, detached_by = 'reset' WHERE id = ?")
      .bind(server.time + 1 - 30 * DAY, accountId)
      .run();
    const [responses] = await Promise.all([
      Promise.all([
        library.put(ids[0] ?? '', 1, { record: recordOf(900) }),
        library.put(crypto.randomUUID(), 0),
        library.put(ids[1] ?? '', 1, { deleted: true }),
        other.put(theirs, 1, { record: recordOf(800) }),
        library.put(ids[2] ?? '', 1),
        other.put(crypto.randomUUID(), 0),
      ]),
      runDaily(server, server.time + 1),
    ]);
    for (const { status } of responses) expect([200, 401]).toContain(status);
    expect([responses[3].status, responses[5].status]).toEqual([200, 200]);
    expect(await count('products', `vault_id = '${library.vaultId}'`)).toBe(0);
    expect(await count('product_writes', `vault_id = '${library.vaultId}'`)).toBe(0);
    expect(await count('storage_usage', `scope = '${accountId}'`)).toBe(0);
    expect(await expectExactUsage()).toBe(900);
  });

  it('同じ製品の完全な削除を重ねても、1 回分だけ進み、使用量は 1 回だけ減る', async () => {
    const { library } = await setUp();
    const kept = await library.add({ record: recordOf(500) });
    const id = await library.add({ record: recordOf(300) });
    await library.write(id, 1, { record: recordOf(300), deleted: true });
    const responses = await Promise.all(Array.from({ length: 5 }, () => library.purge(id, 2)));
    expect(responses.map(({ status }) => status)).toEqual([204, 204, 204, 204, 204]);
    expect(await library.find(id)).toMatchObject({ version: 3, change: 4 });
    expect(await library.find(kept)).toMatchObject({ version: 1, change: 1 });
    expect(await expectExactUsage()).toBe(500);
  });
});

describe('同時に上限へ達する', () => {
  it('1 人 20 MB は、残りに入る数だけが通り、ちょうどで止まる', async () => {
    const { library, accountId } = await setUp();
    await setUsage(accountId, 20_000_000 - 300);
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => library.put(crypto.randomUUID(), 0)),
    );
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(3);
    expect(responses.filter(({ status }) => status === 409)).toHaveLength(5);
    expect(await count('storage_usage', `scope = '${accountId}' AND record_bytes = 20000000`)).toBe(
      1,
    );
  });

  it('全体の 200 MB を 2 人が同時に取りにいっても、超えない', async () => {
    const { library, server, sent } = await setUp();
    const other = (await another(server, sent)).library;
    await setUsage('all', 200_000_000 - 100);
    const responses = await Promise.all(
      [library, other, library, other].map((each) => each.put(crypto.randomUUID(), 0)),
    );
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(await count('storage_usage', "scope = 'all' AND record_bytes = 200000000")).toBe(1);
    expect(await count('products')).toBe(1);
  });

  it('1 日の回数は、2 人の足す・直すを合わせて、ちょうどで止まる', async () => {
    const { library, server, sent } = await setUp({ LIBRARY_WRITE_DAILY_LIMIT: '7' });
    const other = (await another(server, sent)).library;
    const ids = [await library.add(), await library.add()];
    const responses = await Promise.all([
      ...ids.map((id) => library.put(id, 1)),
      ...Array.from({ length: 10 }, (_, i) =>
        (i % 2 ? library : other).put(crypto.randomUUID(), 0),
      ),
    ]);
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(5);
    expect(responses.filter(({ status }) => status === 429)).toHaveLength(7);
    expect(await count('product_write_counts', 'writes = 7')).toBe(1);
    await expectExactUsage();
  });

  it('1 日の区切りは UTC の 0 時。時計が前の日に戻っても、前の日の回数で数える', async () => {
    const { library, server } = await setUp({ LIBRARY_WRITE_DAILY_LIMIT: '1' });
    const midnight = Math.ceil(server.time / DAY) * DAY;
    server.time = midnight - 1;
    await library.add();
    await expectError(await library.put(crypto.randomUUID(), 0), 429, 'daily_limit_reached');
    server.time = midnight;
    await library.add();
    server.time = midnight - 1;
    await expectError(await library.put(crypto.randomUUID(), 0), 429, 'daily_limit_reached');
  });
});

describe('消すための例外を、ほかに使えない', () => {
  it('どの上限にも達した保管庫で、消すことと完全に消すことはでき、新しい「消した製品」は足せない', async () => {
    const { library, accountId, server } = await setUp();
    await fillVault(library.vaultId, accountId, 1_999);
    const id = await library.add();
    await setUsage(accountId, 30_000_000);
    await setUsage('all', 300_000_000);
    await env.DB.prepare('UPDATE product_write_counts SET writes = 1000000').run();
    const add = () => library.put(crypto.randomUUID(), 0, { deleted: true });
    const before = await dump();
    expect((await add()).status).toBe(409);
    expect(await dump()).toBe(before);
    expect((await library.put(id, 1, { deleted: true })).status).toBe(200);
    expect((await library.purge(id, 2)).status).toBe(204);
    // 数に空きができても、残りの上限は効いたまま
    await expectError(await add(), 409, 'record_storage_full');
    await setUsage(accountId, 0);
    await setUsage('all', 0);
    await expectError(await add(), 429, 'daily_limit_reached');
    server.time += DAY;
    expect((await add()).status).toBe(200);
  }, 20_000);

  it('完全に消した印は、戻す・消し直すで記録を入れられない', async () => {
    const { library } = await setUp();
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    expect((await library.purge(id, 2)).status).toBe(204);
    const before = await dump();
    for (const base of [1, 2, 3, 4]) {
      for (const deleted of [true, false]) {
        const response = await library.put(id, base, { deleted });
        await expectError(response, 409, 'version_conflict');
      }
    }
    expect(await dump()).toBe(before);
  });
});

describe('送信の ID の使い回し', () => {
  it('別の製品と別の保管庫では、別の送信として書く', async () => {
    const { library, server, sent } = await setUp();
    const other = (await another(server, sent)).library;
    const writeId = crypto.randomUUID();
    const id = crypto.randomUUID();
    await library.write(id, 0, { writeId, record: recordOf(100) });
    const second = await library.add({ writeId, record: recordOf(200) });
    await other.write(id, 0, { writeId, record: recordOf(400) });
    expect((await library.page()).products.map((each) => each.id)).toEqual([id, second]);
    expect((await other.page()).products).toHaveLength(1);
    expect(await expectExactUsage()).toBe(700);
    expect(await count('product_writes')).toBe(3);
  });

  it('90 日を過ぎて片付けた後の送り直しは、書き直さず、版の衝突になる', async () => {
    const { library } = await setUp();
    const [added, edited] = [{ writeId: crypto.randomUUID() }, { writeId: crypto.randomUUID() }];
    const id = crypto.randomUUID();
    await library.write(id, 0, added);
    await library.write(id, 1, edited);
    await deleteExpiredWrites(env.DB, Date.UTC(2027, 6, 1));
    expect(await count('product_writes')).toBe(0);
    const before = await dump();
    await expectError(await library.put(id, 0, added), 409, 'version_conflict');
    await expectError(await library.put(id, 1, edited), 409, 'version_conflict');
    expect(await dump()).toBe(before);
  });

  it('完全に消した後に届いた送り直しは、記録を戻さない', async () => {
    const { library } = await setUp();
    const id = await library.add();
    const write = { writeId: crypto.randomUUID(), deleted: true, record: recordOf(200) };
    await library.write(id, 1, write);
    expect((await library.purge(id, 2)).status).toBe(204);
    const before = await dump();
    expect(await library.write(id, 1, write)).toBe(2);
    expect(await dump()).toBe(before);
    expect(await library.find(id)).toMatchObject({ record: null });
  });
});

describe('応答が届かないときと、途中で変わるとき', () => {
  it('足す・直す・消す・完全に消すの応答を捨てて送り直しても、1 回分だけ書く', async () => {
    const { library, browser } = await setUp();
    const lossy = through(browser, library.vaultId, losingReply);
    const id = crypto.randomUUID();
    const steps = [
      { base: 0, body: { writeId: crypto.randomUUID(), record: recordOf(100) } },
      { base: 1, body: { writeId: crypto.randomUUID(), record: recordOf(900) } },
      { base: 2, body: { writeId: crypto.randomUUID(), record: recordOf(300), deleted: true } },
    ];
    for (const { base, body } of steps) {
      await expectError(await lossy.put(id, base, body), 500, 'internal_error');
      expect(await library.write(id, base, body)).toBe(base + 1);
      expect(await library.find(id)).toMatchObject({ version: base + 1, change: base + 1 });
      await expectExactUsage();
    }
    await expectError(await lossy.purge(id, 3), 500, 'internal_error');
    expect((await library.purge(id, 3)).status).toBe(204);
    expect(await library.find(id)).toMatchObject({ version: 4, change: 4 });
    expect(await expectExactUsage()).toBe(0);
    expect(await count('product_write_counts', 'writes = 4')).toBe(1);
  });

  it('D1 が失敗したら 500 で、何も書かず、理由を返さない', async () => {
    const { library, browser } = await setUp();
    const id = await library.add();
    const broken = through(
      browser,
      library.vaultId,
      interruptedBy(() => Promise.reject(new Error('secret detail'))),
    );
    const before = await dump();
    for (const response of [await broken.put(id, 1), await broken.purge(id, 1)]) {
      expect([response.status, await response.json()]).toEqual([500, { error: 'internal_error' }]);
    }
    expect(await dump()).toBe(before);
  });

  it.each([
    [
      '付け戻しで切り離された',
      ["UPDATE accounts SET detached_at = 1798000000000, detached_by = 'restore'"],
      { status: 403, error: 'forbidden' },
    ],
    [
      '切り離して 30 日が過ぎた',
      ["UPDATE accounts SET detached_at = 1, detached_by = 'reset'"],
      { status: 401, error: 'unauthenticated' },
    ],
    ['保管庫の鍵が外された', ['DELETE FROM vault_key_wraps'], { status: 404, error: 'not_found' }],
  ] as const)('確かめた後に%s ときも、書けない', async (_name, statements, { status, error }) => {
    const { library, browser } = await setUp();
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    const late = through(
      browser,
      library.vaultId,
      interruptedBy(() => env.DB.batch(statements.map((query) => env.DB.prepare(query)))),
    );
    const before = await libraryRows();
    await expectError(await late.put(id, 2), status, error);
    await expectError(await late.purge(id, 2), status, error);
    expect(await libraryRows()).toEqual(before);
  });

  it('書く直前に片付けが完全に消したら、戻せず、版の衝突になる', async () => {
    const { library, browser, server } = await setUp();
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    const late = through(
      browser,
      library.vaultId,
      interruptedBy(() => purgeDeletedProducts(env.DB, server.time + 30 * DAY, failed)),
    );
    await expectError(await late.put(id, 2), 409, 'version_conflict');
    expect(await library.find(id)).toMatchObject({ version: 3, record: null });
    expect(await expectExactUsage()).toBe(0);
  });
});

describe('入口を抜けられない', () => {
  const send = (browser: Browser, method: string, path: string, size: number) =>
    browser.send(path, {
      method,
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ extra: 'x'.repeat(size) }),
    });

  it('記録の大きい本文は、製品の PUT だけに許す', async () => {
    const { library, browser } = await setUp();
    const product = library.path(crypto.randomUUID());
    for (const [method, path] of [
      ['POST', product],
      ['PATCH', product],
      ['DELETE', product],
      ['PUT', `${product}/`],
      ['PUT', `${product}/purge`],
      ['PUT', `${product}%2Fpurge/x`],
      ['PUT', `/api/library/vaults/${library.vaultId}/products`],
      ['PUT', `/api/library//vaults/${library.vaultId}/products/x`],
      ['POST', `${product}/purge`],
      ['POST', '/api/identity/email-codes'],
      ['PUT', '/api/vault'],
    ] as const) {
      const response = await send(browser, method, path, 9 * 1024);
      expect([method, path, response.status]).toEqual([method, path, 413]);
    }
    expect((await send(browser, 'PUT', product, 9 * 1024)).status).toBe(400);
    expect((await send(browser, 'PUT', product, 64 * 1024)).status).toBe(413);
  });

  it('形の違う記録と ID は断る', async () => {
    const { library } = await setUp();
    const id = crypto.randomUUID();
    const good = recordOf(31);
    for (const record of [
      `${good}=`,
      `${good}\n`,
      `${good.slice(0, -1)}+`,
      `${good.slice(0, -2)}AB`,
      `${recordOf(30)}A`,
      '',
    ]) {
      await expectError(await library.put(id, 0, { record }), 400, 'invalid_request');
    }
    for (const overrides of [
      { writeId: 'x' },
      { writeId: crypto.randomUUID().toUpperCase() },
      { baseVersion: 1.5 },
      { deleted: 'false' as unknown as boolean },
    ]) {
      await expectError(await library.put(id, 0, overrides), 400, 'invalid_request');
    }
    await expectError(await library.put(id.toUpperCase(), 0), 404, 'not_found');
    await expectError(await library.put("' OR 1=1 --", 0), 404, 'not_found');
    expect(await count('products')).toBe(0);
  });

  it('1 つの文に渡す値は、D1 の上限の 100 個まで', async () => {
    const { library, browser } = await setUp();
    let most = 0;
    const track = (statement: D1PreparedStatement) => {
      const bind = statement.bind.bind(statement);
      return Object.assign(statement, {
        bind: (...values: unknown[]) => {
          most = Math.max(most, values.length);
          return bind(...values);
        },
      });
    };
    const counting = through(browser, library.vaultId, {
      prepare: (query: string) => track(env.DB.prepare(query)),
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    });
    const id = crypto.randomUUID();
    await counting.write(id, 0);
    await counting.write(id, 1, { deleted: true });
    await counting.page();
    expect((await counting.purge(id, 2)).status).toBe(204);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(100);
  });
});
