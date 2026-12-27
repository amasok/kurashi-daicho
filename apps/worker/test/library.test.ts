import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  OTHER_ALLOWED,
  register,
  Server,
  SESSION_COOKIE,
} from './support/client.ts';
import { expectExactUsage, fillVault, Library, recordOf, setUsage } from './support/library.ts';
import { comeBack, DAY, enter, remake, RESTORE, rowsOf, runDaily } from './support/reset.ts';

async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  const server = new Server(overrides);
  const { browser, account } = await register(server, sent);
  const { accountId } = account.request;
  return { sent, server, browser, account, accountId, library: new Library(browser, account) };
}

/** 別の人の保管庫 */
async function another(server: Server, sent: ReturnType<typeof captureMail>) {
  const { browser, account } = await register(server, sent, OTHER_ALLOWED);
  return new Library(browser, account);
}

/** 断られて、何も書かれないこと */
async function expectRefusal(call: () => Promise<Response>, status: number, error: string) {
  const before = await dump();
  await expectError(await call(), status, error);
  expect(await dump()).toBe(before);
}

describe('足す・直す・消す・戻す', () => {
  it('変更の番号の順に、変わった分だけを受け取れる', async () => {
    const { library, server } = await setUp();
    const [first, second] = [recordOf(), recordOf()];
    const [a, b] = [await library.add({ record: first }), await library.add({ record: second })];
    const changedAt = server.time;
    expect(await library.page()).toEqual({
      generation: 1,
      more: false,
      products: [
        { id: a, version: 1, keyVersion: 1, change: 1, changedAt, deletedAt: null, record: first },
        { id: b, version: 1, keyVersion: 1, change: 2, changedAt, deletedAt: null, record: second },
      ],
    });
    server.time += 1;
    const edited = recordOf(200);
    expect(await library.write(a, 1, { record: edited })).toBe(2);
    expect((await library.page(2)).products).toEqual([
      {
        id: a,
        version: 2,
        keyVersion: 1,
        change: 3,
        changedAt: changedAt + 1,
        deletedAt: null,
        record: edited,
      },
    ]);
    expect((await library.page(3)).products).toEqual([]);
  });

  it('消した日時は、消したまま書き直しても変わらず、戻すと消える', async () => {
    const { library, server } = await setUp();
    const id = await library.add();
    const deletedAt = (server.time += DAY);
    await library.write(id, 1, { deleted: true });
    server.time += DAY;
    await library.write(id, 2, { deleted: true });
    expect(await library.find(id)).toMatchObject({ version: 3, deletedAt });
    await library.write(id, 3);
    expect(await library.find(id)).toMatchObject({ version: 4, deletedAt: null });
  });

  it('100 件か 512 KiB で区切り、続きをすべて受け取れる', async () => {
    const { library, accountId } = await setUp();
    await fillVault(library.vaultId, accountId, 101);
    const page = await library.page();
    expect([page.products.length, page.more]).toEqual([100, true]);
    expect(await library.page(100)).toMatchObject({ products: [{ change: 101 }], more: false });

    // 32 KiB ちょうどが 16 件で 512 KiB
    const record = recordOf(32 * 1024);
    await Promise.all(Array.from({ length: 17 }, () => library.add({ record })));
    const large = await library.page(101);
    expect([large.products.length, large.more]).toEqual([16, true]);
    expect((await library.page(117)).products).toHaveLength(1);
  }, 20_000);

  it('同時に直すと、片方だけが通る', async () => {
    const { library } = await setUp();
    const id = await library.add();
    const responses = await Promise.all(Array.from({ length: 6 }, () => library.put(id, 1)));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect(await library.find(id)).toMatchObject({ version: 2, change: 2 });
    await expectExactUsage();

    const created = crypto.randomUUID();
    const adds = await Promise.all(Array.from({ length: 6 }, () => library.put(created, 0)));
    expect(adds.filter(({ status }) => status === 200)).toHaveLength(1);
    await expectExactUsage();
  });

  it('同じ送信の ID の送り直しは、同時でも、版が進んだ後でも、1 回分だけ書く', async () => {
    const { library } = await setUp();
    const id = await library.add();
    const write = { writeId: crypto.randomUUID(), record: recordOf(300) };
    const responses = await Promise.all(Array.from({ length: 4 }, () => library.put(id, 1, write)));
    for (const response of responses) {
      expect([response.status, await response.json()]).toEqual([200, { version: 2 }]);
    }
    await library.write(id, 2);
    const before = await dump();
    expect(await library.write(id, 1, write)).toBe(2);
    expect(await dump()).toBe(before);
    // 同じ ID をほかの書き込みに使ったら、書けたことにしない
    await expectRefusal(() => library.put(id, 3, write), 400, 'invalid_request');
  });

  it('前の世代からの書き込みは、版の番号が同じでも断る', async () => {
    const { library, browser } = await setUp();
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    const next = new Browser(new Server({ LIBRARY_GENERATION: '2' }));
    for (const [name, value] of browser.cookies) next.cookies.set(name, value);
    const after = new Library(next, library.vaultId);
    await expectRefusal(() => after.put(id, 2), 409, 'generation_changed');
    await expectRefusal(() => after.purge(id, 2), 409, 'generation_changed');
    expect((await after.page()).generation).toBe(2);
    expect(await after.write(id, 2, { generation: 2 })).toBe(3);
  });

  it('保管庫のいまの鍵ではない版の記録を断る', async () => {
    const { library } = await setUp();
    const id = await library.add();
    await expectRefusal(() => library.put(id, 1, { keyVersion: 2 }), 409, 'vault_key_changed');
  });
});

describe('完全に消す', () => {
  it('印だけが残り、消えたことが変更の番号で伝わる。使用量も減る', async () => {
    const { library } = await setUp();
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    const seen = (await library.page()).products.at(-1)?.change ?? 0;
    expect((await library.purge(id, 2)).status).toBe(204);
    const { products } = await library.page(seen);
    expect(products).toEqual([
      { id, version: 3, change: 3, changedAt: expect.any(Number) as number, record: null },
    ]);
    expect((await library.usage()).usedBytes).toBe(0);
    expect(await expectExactUsage()).toBe(0);
    // 応答が届かずに送り直しても、2 回は進まない
    const before = await dump();
    expect((await library.purge(id, 2)).status).toBe(204);
    expect(await dump()).toBe(before);
    // 印の版を元にしても、戻せない
    for (const base of [0, 2, 3]) {
      await expectRefusal(() => library.put(id, base), 409, 'version_conflict');
    }
  });

  it('戻して直された製品と、消していない製品は、完全に消せない', async () => {
    const { library } = await setUp();
    const id = await library.add();
    await expectRefusal(() => library.purge(id, 1), 409, 'version_conflict');
    await library.write(id, 1, { deleted: true });
    await library.write(id, 2);
    await library.write(id, 3, { deleted: true });
    for (const version of [1, 2, 3, 5]) {
      await expectRefusal(() => library.purge(id, version), 409, 'version_conflict');
    }
    // 戻すのと同時に送っても、どちらかだけが通る
    const [restored, purged] = await Promise.all([library.put(id, 4), library.purge(id, 4)]);
    expect([restored.status, purged.status].sort()).not.toEqual([200, 204]);
    await expectExactUsage();
  });

  it('30 日たつと 1 日 1 回の片付けで消える。1 ミリ秒前や、戻したものは残る', async () => {
    const { library, server, sent } = await setUp();
    const other = await another(server, sent);
    const [a, b, kept, restored] = [
      await library.add(),
      await library.add({ record: recordOf(500) }),
      await library.add(),
      await library.add(),
    ];
    const others = await other.add();
    for (const id of [a, b, restored]) await library.write(id, 1, { deleted: true });
    await other.write(others, 1, { deleted: true });
    await library.write(restored, 2);
    server.time += 30 * DAY - 1;
    await runDaily(server);
    expect(await count('products', 'record IS NULL')).toBe(0);
    await runDaily(server, server.time + 1);
    expect(await count('products', 'record IS NULL')).toBe(3);
    const { results } = await env.DB.prepare(
      'SELECT id, version, change FROM products WHERE vault_id = ? ORDER BY change',
    )
      .bind(library.vaultId)
      .all();
    expect(results).toEqual([
      { id: kept, version: 1, change: 3 },
      { id: restored, version: 3, change: 8 },
      { id: a, version: 3, change: 9 },
      { id: b, version: 3, change: 10 },
    ]);
    await expectExactUsage();
    const rows = () => rowsOf(['products', 'product_counts', 'storage_usage']);
    const before = await rows();
    await runDaily(server, server.time + 1);
    expect(await rows()).toEqual(before);
  });

  it('スイッチを切っている間は、片付けで消さない', async () => {
    const { library } = await setUp();
    await library.write(await library.add(), 1, { deleted: true });
    const stopped = new Server({ LIBRARY_ENABLED: 'false' });
    await runDaily(stopped, stopped.time + 40 * DAY);
    expect(await count('products', 'record IS NULL')).toBe(0);
  });
});

describe('上限', () => {
  it('2,000 個で断る。消したものも数え、完全に消すと空く。消すことはできる', async () => {
    const { library, accountId } = await setUp();
    await fillVault(library.vaultId, accountId, 1_999);
    await setUsage(accountId, 1_999 * 30);
    await setUsage('all', 1_999 * 30);
    const id = await library.add();
    const add = () => library.put(crypto.randomUUID(), 0);
    await expectRefusal(add, 409, 'product_limit_reached');
    await library.write(id, 1, { deleted: true });
    await expectRefusal(add, 409, 'product_limit_reached');
    expect((await library.purge(id, 2)).status).toBe(204);
    // 同時に足しても、超えない
    const adds = await Promise.all([add(), add(), add()]);
    expect(adds.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(await count('products', 'record IS NOT NULL')).toBe(2_000);
    await expectExactUsage();
  }, 20_000);

  it.each([
    ['1 人 20 MB', 20_000_000, false],
    ['全体 200 MB', 200_000_000, true],
  ])('記録の合計が %s で、増える書き込みだけを断る', async (_name, limit, shared) => {
    const { library, accountId } = await setUp();
    const id = await library.add({ record: recordOf(100) });
    const scope = shared ? 'all' : accountId;
    await setUsage(scope, limit - 1);
    const write = (bytes: number, deleted = false) => ({ record: recordOf(bytes), deleted });
    await expectRefusal(() => library.put(id, 1, write(102)), 409, 'record_storage_full');
    await expectRefusal(
      () => library.put(crypto.randomUUID(), 0, write(30)),
      409,
      'record_storage_full',
    );
    // ちょうどまでは書ける。同じ大きさか、小さくなるなら、達していても書ける
    await library.write(id, 1, write(101));
    await library.write(id, 2, write(101));
    // 消す印で大きくなっても、消せる
    await library.write(id, 3, write(200, true));
    await expectRefusal(() => library.put(id, 4, write(201, true)), 409, 'record_storage_full');
    expect((await library.purge(id, 4)).status).toBe(204);
  });

  it.each([
    ['1 人', 20_000_000, 2_000_000],
    ['全体', 200_000_000, 20_000_000],
  ])(
    '%s の上限で、消す印の分だけは予備を使え、消して戻すのを繰り返しても予備を超えない',
    async (name, limit, reserve) => {
      const { library, accountId } = await setUp();
      const scope = name === '全体' ? 'all' : accountId;
      const id = await library.add({ record: recordOf(100) });
      await setUsage(scope, limit);
      const deletion = (bytes: number) => ({ record: recordOf(bytes), deleted: true });
      await expectRefusal(
        () => library.put(id, 1, deletion(100 + 1025)),
        409,
        'record_storage_full',
      );
      await library.write(id, 1, deletion(100 + 1024));

      // 予備の残りを 2 回分と少しにして、繰り返す
      await setUsage(scope, limit + reserve - 2 * 1024 - 1);
      let [version, bytes] = [2, 100 + 1024];
      for (let round = 0; round < 2; round++) {
        version = await library.write(id, version, { record: recordOf(bytes) });
        bytes += 1024;
        version = await library.write(id, version, deletion(bytes));
      }
      version = await library.write(id, version, { record: recordOf(bytes) });
      await expectRefusal(
        () => library.put(id, version, deletion(bytes + 2)),
        409,
        'record_storage_full',
      );
      version = await library.write(id, version, deletion(bytes + 1));
      expect(
        await count(
          'storage_usage',
          `scope = '${scope}' AND record_bytes = ${String(limit + reserve)}`,
        ),
      ).toBe(1);

      // 使い切っていても、大きくならない削除と、完全な削除はできる
      version = await library.write(id, version, { record: recordOf(bytes + 1) });
      version = await library.write(id, version, deletion(bytes + 1));
      expect((await library.purge(id, version)).status).toBe(204);
    },
  );

  it('1 日に書く回数に達しても、消すことと完全に消すことはできる。次の日には、また書ける', async () => {
    const { library, server } = await setUp({ LIBRARY_WRITE_DAILY_LIMIT: '2' });
    const write = { writeId: crypto.randomUUID() };
    const [id, other] = [crypto.randomUUID(), await library.add()];
    await library.write(id, 0, write);
    await expectRefusal(() => library.put(id, 1), 429, 'daily_limit_reached');
    // もう書けた分の送り直しには、書けたと返す
    await library.write(id, 0, write);
    await library.write(id, 1, { deleted: true });
    await expectRefusal(() => library.put(id, 2), 429, 'daily_limit_reached');
    await expectRefusal(() => library.put(id, 2, { deleted: true }), 429, 'daily_limit_reached');
    expect((await library.purge(id, 2)).status).toBe(204);
    server.time += DAY;
    await library.write(other, 1);
  });

  it('1 日の残りが 1 回のときに同時に足しても、1 つだけが通る', async () => {
    const { library } = await setUp({ LIBRARY_WRITE_DAILY_LIMIT: '1' });
    const adds = await Promise.all([1, 2, 3].map(() => library.put(crypto.randomUUID(), 0)));
    expect(adds.map(({ status }) => status).sort()).toEqual([200, 429, 429]);
  });

  it('32 KiB を超える記録、短すぎる記録、知らない形式の版、余分な項目、多すぎるか重なったファイルの ID を断る', async () => {
    const { library } = await setUp();
    const id = crypto.randomUUID();
    const unknown = `B${recordOf().slice(1)}`;
    for (const overrides of [
      { record: recordOf(32 * 1024 + 1) },
      { record: recordOf(29) },
      { record: unknown },
      { fileIds: Array.from({ length: 41 }, () => crypto.randomUUID()) },
      { fileIds: [id, id] },
      { fileIds: ['file'] },
      { generation: 0 },
      { baseVersion: -1 },
      { extra: 1 },
    ]) {
      await expectRefusal(() => library.put(id, 0, overrides), 400, 'invalid_request');
    }
    await library.write(id, 0, { record: recordOf(32 * 1024) });
    const huge = { record: 'A'.repeat(64 * 1024) };
    await expectRefusal(() => library.put(id, 1, huge), 413, 'payload_too_large');
    const large = { generation: 1, version: 1, extra: 'x'.repeat(8 * 1024) };
    const purge = () => library.browser.post(`${library.path(id)}/purge`, large);
    await expectRefusal(purge, 413, 'payload_too_large');
    for (const after of ['-1', '1.5', 'x', '01', '9999999999999999']) {
      const path = `/api/library/vaults/${library.vaultId}/products?after=${after}`;
      await expectError(await library.browser.get(path), 400, 'invalid_request');
    }
  });
});

describe('だれが読み書きできるか', () => {
  it('ほかの人のものと、ないものは、どの要求でも同じ 404', async () => {
    const { library, server, sent } = await setUp();
    const mine = await library.add();
    await library.write(mine, 1, { deleted: true });
    const other = await another(server, sent);
    const trespass = new Library(other.browser, library.vaultId);
    const nowhere = new Library(other.browser, crypto.randomUUID());
    const malformed = new Library(other.browser, 'vault');
    for (const target of [trespass, nowhere, malformed]) {
      for (const call of [
        () => target.put(mine, 2),
        () => target.put(crypto.randomUUID(), 0),
        () => target.purge(mine, 2),
        () => other.browser.get(`/api/library/vaults/${target.vaultId}/products?after=0`),
      ]) {
        await expectRefusal(call, 404, 'not_found');
      }
    }
    // 自分の保管庫の中で、ほかの人の製品の ID を使っても、ないものと同じ
    for (const id of [mine, crypto.randomUUID(), 'product']) {
      await expectRefusal(() => other.put(id, 2), 404, 'not_found');
      await expectRefusal(() => other.purge(id, 2), 404, 'not_found');
    }
    expect((await other.page()).products).toEqual([]);
    // 同じ ID で足しても、別の製品になる
    await other.write(mine, 0);
    expect(await library.find(mine)).toMatchObject({ version: 2 });
  });

  it('開いたセッションがなければ、読むことも書くこともできない', async () => {
    const { library, server, sent } = await setUp();
    const id = await library.add();
    for (const [browser, status, error] of [
      [new Browser(server), 401, 'unauthenticated'],
      [await enter(server, sent), 403, 'forbidden'],
      [await enter(server, sent, OTHER_ALLOWED), 403, 'forbidden'],
    ] as const) {
      const outside = new Library(browser, library.vaultId);
      await expectRefusal(() => outside.put(id, 1), status, error);
      await expectRefusal(() => outside.purge(id, 1), status, error);
      for (const path of [`vaults/${library.vaultId}/products`, 'usage']) {
        await expectRefusal(() => browser.get(`/api/library/${path}`), status, error);
      }
    }
  });

  it('作り直しで切り離されたアカウントは書ける。付け戻しで切り離されたら、読むだけ', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const old = await comeBack(server, sent, before.account);
    await new Library(old, before.account).add();
    const library = new Library(after.browser, after.account);
    const id = await library.add();
    await library.write(id, 1, { deleted: true });
    const { authKey } = before.account.request;
    expect((await old.post(RESTORE, { authKey })).status).toBe(204);

    expect((await library.page()).products).toHaveLength(1);
    expect((await library.usage()).usedBytes).toBe(100);
    await expectRefusal(() => library.put(id, 2), 403, 'forbidden');
    await expectRefusal(() => library.put(crypto.randomUUID(), 0), 403, 'forbidden');
    await expectRefusal(() => library.purge(id, 2), 403, 'forbidden');
  });

  describe.each([
    ['無効にした', 'UPDATE accounts SET disabled_at = 1'],
    ['セッションが切れた', 'DELETE FROM sessions'],
    ['端末を外した', 'UPDATE devices SET removed_at = 1'],
  ])('確かめた後に%s とき', (_name, interruption) => {
    it.each([
      ['直す', 401, (late: Library, id: string) => late.put(id, 2)],
      ['完全に消す', 401, (late: Library, id: string) => late.purge(id, 2)],
      [
        '読む',
        404,
        ({ browser, vaultId }: Library) => browser.get(`/api/library/vaults/${vaultId}/products`),
      ],
    ] as const)('%s ことはできない', async (_action, status, call) => {
      const { library, browser } = await setUp();
      const id = await library.add();
      await library.write(id, 1, { deleted: true });
      // はじめの batch は、セッションを確かめた後に流れる。その直前に割り込む
      const interrupt = vi.fn(() => env.DB.prepare(interruption).run());
      const DB = {
        prepare: (query: string) => env.DB.prepare(query),
        batch: async (statements: D1PreparedStatement[]) => {
          await interrupt();
          return env.DB.batch(statements);
        },
      };
      const interrupted = new Browser(new Server({ DB }));
      interrupted.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? '');
      const rows = () => rowsOf(['products', 'product_writes', 'storage_usage']);
      const before = await rows();
      expect((await call(new Library(interrupted, library.vaultId), id)).status).toBe(status);
      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(await rows()).toEqual(before);
    });
  });
});

describe('入口の守り', () => {
  it.each(['false', '', undefined, 'TRUE'])(
    'スイッチが %j なら、API がないのと同じ',
    async (value) => {
      const library = new Library(
        new Browser(new Server({ LIBRARY_ENABLED: value, DB: undefined })),
        crypto.randomUUID(),
      );
      const id = crypto.randomUUID();
      await expectError(await library.put(id, 0), 404, 'not_found');
      await expectError(await library.purge(id, 1), 404, 'not_found');
      for (const path of ['usage', `vaults/${library.vaultId}/products`, 'none']) {
        await expectError(await library.browser.get(`/api/library/${path}`), 404, 'not_found');
      }
    },
  );

  it('ほかの API とは別の上限で断り、ほかのサイトからの書き込みも断る', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const blocked = new Browser(new Server({ LIBRARY_LIMITER: { limit }, DB: undefined }));
    await expectError(await blocked.get('/api/library/usage'), 429, 'too_many_requests');
    expect(limit).toHaveBeenCalledTimes(1);

    const { library } = await setUp({ API_LIMITER: { limit: () => ({ success: true }) } });
    const response = await library.browser.send(library.path(crypto.randomUUID()), {
      method: 'PUT',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}',
    });
    await expectError(response, 403, 'forbidden');
  });
});

describe('使用量の数', () => {
  it('足す・直す・消す・戻す・完全に消す・アカウントを消すを混ぜても、実際の合計とずれない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const old = new Library(await comeBack(server, sent, before.account), before.account);
    const libraries = [old, new Library(after.browser, after.account), await another(server, sent)];
    // 同じ並びになるように、決まった乱数で選ぶ
    let seed = 7;
    const pick = (size: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % size;
    };
    const versions = libraries.map(() => new Map<string, number>());
    for (let round = 0; round < 12; round++) {
      await Promise.all(
        Array.from({ length: 6 }, async () => {
          const index = pick(libraries.length);
          const [library, known] = [libraries[index], versions[index]];
          if (!library || !known) return;
          const [action, bytes, target] = [
            pick(5),
            30 + pick(3_000),
            pick(Math.max(known.size, 1)),
          ];
          const [id, version = 0] = [...known][target] ?? [crypto.randomUUID()];
          if (action === 0 || version === 0) {
            known.set(await library.add({ record: recordOf(bytes) }), 1);
            return;
          }
          // 同じ製品を同時に触って断られることもある
          const response =
            action === 1
              ? await library.purge(id, version)
              : await library.put(id, version, { record: recordOf(bytes), deleted: action > 2 });
          if (response.ok) known.set(id, version + 1);
        }),
      );
      await expectExactUsage();
    }
    const { accountId } = before.account.request;
    expect(await count('storage_usage', `scope = '${accountId}' AND record_bytes > 0`)).toBe(1);
    server.time += 30 * DAY;
    await runDaily(server);
    expect(await count('storage_usage', `scope = '${accountId}'`)).toBe(0);
    expect(await count('products', `vault_id = '${old.vaultId}'`)).toBe(0);
    expect(await expectExactUsage()).toBeGreaterThan(0);
  }, 30_000);

  it('自分の分だけを返す', async () => {
    const { library, server, sent } = await setUp();
    await library.add({ record: recordOf(100) });
    const other = await another(server, sent);
    await other.add({ record: recordOf(31) });
    expect(await library.usage()).toEqual({ usedBytes: 100, limitBytes: 20_000_000 });
    expect(await other.usage()).toEqual({ usedBytes: 31, limitBytes: 20_000_000 });
  });
});
