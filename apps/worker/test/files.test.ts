import {
  ENCRYPTED_CHUNK_BYTES,
  MAX_ENCRYPTED_FILE_BYTES,
  usageResponseSchema,
} from '@torisetsu/contract/library';
import { CHUNK_LENGTH, chunkCount } from '@torisetsu/crypto';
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
} from './support/client.ts';
import {
  chunkOf,
  expectCovered,
  expectFileRefusal,
  Files,
  meteredR2,
  operations,
  slowBody,
  stored,
} from './support/files.ts';
import { Library } from './support/library.ts';
import { comeBack, DAY, enter, remake, RESTORE, runDaily } from './support/reset.ts';

async function setUp(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  const { FILES, calls } = meteredR2();
  const server = new Server({ FILES, ...overrides });
  const { browser, account } = await register(server, sent);
  const { accountId } = account.request;
  const library = new Library(browser, account);
  return { sent, server, browser, account, accountId, library, files: new Files(library), calls };
}

type SetUp = Awaited<ReturnType<typeof setUp>>;

/** 別の人の保管庫 */
async function another({ server, sent }: SetUp) {
  const { browser, account } = await register(server, sent, OTHER_ALLOWED);
  const library = new Library(browser, account);
  return { browser, library, files: new Files(library), accountId: account.request.accountId };
}

/** 断られて、何も書かれず、R2 も呼ばれないこと */
async function expectRefusal(
  { calls }: Pick<SetUp, 'calls'>,
  call: () => Promise<Response>,
  status: number,
  error: string,
) {
  const [before, called] = [await dump(), { ...calls }];
  await expectError(await call(), status, error);
  expect([await dump(), calls]).toEqual([before, called]);
}

const setFileUsage = (scope: string, bytes: number, files = 1) =>
  env.DB.prepare(
    `INSERT INTO storage_usage VALUES (?1, 0, ?2, ?3)
     ON CONFLICT DO UPDATE SET file_bytes = excluded.file_bytes, files = excluded.files`,
  )
    .bind(scope, bytes, files)
    .run();

const stateOf = async (id: string) =>
  (await env.DB.prepare('SELECT state FROM files WHERE id = ?').bind(id).first<{ state: string }>())
    ?.state;

describe('入れて、製品に付けて、読む', () => {
  it('断片に分けて置き、製品に付くと、同じバイト列を読める', async () => {
    const { files, library, calls } = await setUp();
    const id = crypto.randomUUID();
    const bytes = ENCRYPTED_CHUNK_BYTES + 500;
    expect((await files.register(id, bytes)).status).toBe(204);
    expect(await files.arrived(id)).toEqual({ chunks: 2, arrived: [] });
    const [first, second] = [chunkOf(ENCRYPTED_CHUNK_BYTES, 1), chunkOf(500, 2)];
    expect((await files.put(id, 1, second)).status).toBe(204);
    expect(await files.arrived(id)).toEqual({ chunks: 2, arrived: [1] });
    // 届いていない断片があれば、製品に付けられない
    await expectFileRefusal(
      await library.put(crypto.randomUUID(), 0, { fileIds: [id] }),
      'files_incomplete',
      [id],
    );
    expect((await files.put(id, 0, first)).status).toBe(204);
    // 付くまでは読めない
    await expectError(await files.read(id), 404, 'not_found');
    await library.add({ fileIds: [id] });

    for (const [number, chunk] of [first, second].entries()) {
      const response = await files.read(id, number);
      expect(response.status).toBe(200);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment',
        'content-length': String(chunk.length),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(chunk);
    }
    expect(calls).toEqual({ write: 2, read: 2 });
    expect(await operations()).toEqual({ write: 2, read: 2 });
    expect(await expectCovered()).toBe(bytes);
  });

  it('大きさの決まりは、暗号の形式と同じ', () => {
    expect(ENCRYPTED_CHUNK_BYTES).toBe(CHUNK_LENGTH + 29);
    expect(MAX_ENCRYPTED_FILE_BYTES).toBe(30_000_000 + chunkCount(30_000_000) * 29);
  });

  it('届いた断片の送り直しは、R2 を呼ばずに、届いたと返す', async () => {
    const { files, library, calls } = await setUp();
    const id = await files.upload();
    expect((await files.put(id, 0, chunkOf(100))).status).toBe(204);
    await library.add({ fileIds: [id] });
    expect((await files.put(id, 0, chunkOf(100))).status).toBe(204);
    expect(calls.write).toBe(1);
  });

  it('登録の送り直しは、同時でも、1 回分だけ数える', async () => {
    const { files, accountId } = await setUp();
    const id = crypto.randomUUID();
    const responses = await Promise.all([1, 2, 3, 4].map(() => files.register(id, 100)));
    expect(responses.map(({ status }) => status)).toEqual([204, 204, 204, 204]);
    expect(await expectCovered()).toBe(100);
    expect(await count('storage_usage', `scope = '${accountId}' AND files = 1`)).toBe(1);
    expect(
      usageResponseSchema.parse(
        await (await files.library.browser.get('/api/library/usage')).json(),
      ).files,
    ).toEqual({ usedBytes: 100, limitBytes: 1_000_000_000, count: 1, limitCount: 5_000 });
  });
});

it('保存の種類は、バケットの設定によらず Standard を指定する', async () => {
  const { files, server } = await setUp();
  const put = vi.fn((...args: Parameters<R2Bucket['put']>) => env.FILES.put(...args));
  Object.assign(server.env, { FILES: { put } });
  await files.upload();
  expect(put.mock.calls.map(([, , options]) => options)).toEqual([{ storageClass: 'Standard' }]);
});

describe('外す・戻す・消す', () => {
  it('並びから外すと 30 日後に消え、戻すと残る', async () => {
    const { files, library, server } = await setUp();
    const [kept, dropped] = [await files.upload(), await files.upload()];
    // 片付けで、30 日のセッションが消えないようにする
    await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
    const product = await library.add({ fileIds: [kept, dropped] });
    await library.write(product, 1, { fileIds: [] });
    expect([await stateOf(kept), await stateOf(dropped)]).toEqual(['detached', 'detached']);
    await expectError(await files.read(kept), 404, 'not_found');
    await library.write(product, 2, { fileIds: [kept] });
    expect((await files.read(kept)).status).toBe(200);

    await runDaily(server, server.time + 30 * DAY - 1);
    expect(await stateOf(dropped)).toBe('detached');
    await runDaily(server, server.time + 30 * DAY);
    expect((await stored()).map(({ key }) => key)).toEqual([`${kept}/0`]);
    expect(await expectCovered()).toBe(100);
    // 先に消えたファイルを指す記録には、その ID を返す
    await expectFileRefusal(
      await library.put(product, 3, { fileIds: [kept, dropped] }),
      'files_missing',
      [dropped],
    );
    expect(await library.write(product, 3, { fileIds: [kept] })).toBe(4);
  });

  it('付いているファイルは直接消せない。外せばすぐに消せて、もう戻せない', async () => {
    const setup = await setUp();
    const { files, library, server } = setup;
    const id = await files.upload();
    const product = await library.add({ fileIds: [id] });
    await expectRefusal(setup, () => files.remove(id), 409, 'file_in_use');
    await library.write(product, 1);
    expect((await files.remove(id)).status).toBe(204);
    expect((await files.remove(id)).status).toBe(204);
    await expectFileRefusal(await library.put(product, 2, { fileIds: [id] }), 'files_missing', [
      id,
    ]);
    // 消し終わるまでは数える
    expect(await expectCovered()).toBe(100);
    await runDaily(server, server.time + DAY);
    expect([await stored(), await expectCovered()]).toEqual([[], 0]);
    await expectRefusal(setup, () => files.remove(id), 404, 'not_found');
  });

  it('製品を完全に消すと、外したものも一緒に消える。30 日たったときも同じ', async () => {
    const { files, library, server } = await setUp();
    const products: string[] = [];
    for (let index = 0; index < 2; index++) {
      const [attached, detached] = [await files.upload(), await files.upload()];
      const product = await library.add({ fileIds: [attached, detached] });
      await library.write(product, 1, { fileIds: [attached] });
      await library.write(product, 2, { fileIds: [attached], deleted: true });
      expect((await files.read(attached)).status).toBe(200);
      products.push(product);
    }
    expect((await library.purge(products[0] ?? '', 3)).status).toBe(204);
    expect(await count('files', "state = 'deleting'")).toBe(2);
    await runDaily(server, server.time + 30 * DAY);
    expect([await stored(), await count('files'), await expectCovered()]).toEqual([[], 0, 0]);
  });

  it('アカウントを消しても、R2 から消すまでは数える', async () => {
    const { files, library, server, accountId } = await setUp();
    await library.add({ fileIds: [await files.upload()] });
    await files.upload();
    await env.DB.prepare("UPDATE accounts SET detached_at = 0, detached_by = 'reset'").run();
    const { FILES } = meteredR2(() => 'before');
    await runDaily(new Server({ FILES }), server.time + DAY);
    expect([await count('accounts'), await count('files')]).toEqual([0, 2]);
    expect(await count('storage_usage', `scope = '${accountId}'`)).toBe(0);
    expect(await expectCovered()).toBe(200);
    await runDaily(server, server.time + DAY);
    expect([await stored(), await expectCovered()]).toEqual([[], 0]);
  });
});

describe('上限', () => {
  it.each<[string, string, Partial<Env>, number]>([
    ['全体', 'all', { R2_STORAGE_LIMIT_BYTES: '8000000000' }, 8_000_000_000],
    ['1 人の量', 'own', { R2_STORAGE_LIMIT_BYTES: '8000000000' }, 1_000_000_000],
    ['開発環境の全体', 'all', {}, 200_000_000],
  ])('%s: 残りが 1 つ分のときに同時に登録しても、1 つだけが通る', async (_n, scope, env, limit) => {
    const setup = await setUp(env);
    const { files, accountId } = setup;
    await setFileUsage(scope === 'all' ? 'all' : accountId, limit - 199);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => files.register(crypto.randomUUID(), 100)),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([204, 409, 409, 409, 409, 409]);
    const register = (bytes: number) => () => files.register(crypto.randomUUID(), bytes);
    await expectRefusal(setup, register(100), 409, 'file_storage_full');
    // ちょうどまでは入る
    expect((await register(99)()).status).toBe(204);
    await expectRefusal(setup, register(30), 409, 'file_storage_full');
  });

  it('1 人 5,000 個まで', async () => {
    const setup = await setUp();
    await setFileUsage(setup.accountId, 0, 4_999);
    expect((await setup.files.register(crypto.randomUUID(), 30)).status).toBe(204);
    const more = () => setup.files.register(crypto.randomUUID(), 30);
    await expectRefusal(setup, more, 409, 'file_storage_full');
  });

  it('1 日に置く回数は、同時に送っても超えない。片付けと見回りの分は残し、次の日にはまた置ける', async () => {
    const setup = await setUp({ R2_WRITE_DAILY_LIMIT: '6' });
    const { files, server, calls } = setup;
    const ids = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const id = crypto.randomUUID();
        await files.register(id, 100);
        return id;
      }),
    );
    const results = await Promise.all(ids.map((id) => files.put(id, 0, chunkOf(100))));
    expect(results.map(({ status }) => status).sort()).toEqual([204, 204, 429, 429, 429, 429]);
    expect(calls.write).toBe(2);
    const refused = ids[results.findIndex(({ status }) => status === 429)] ?? '';
    await expectRefusal(
      setup,
      () => files.put(refused, 0, chunkOf(100)),
      429,
      'daily_limit_reached',
    );
    // 残した分で、片付けと見回りはできる。何度動いても、1 日の上限は超えない
    for (let run = 0; run < 5; run++) await runDaily(server);
    expect([calls.write, await operations()]).toEqual([6, { write: 6, read: 0 }]);
    server.time += DAY;
    expect((await files.put(refused, 0, chunkOf(100))).status).toBe(204);
  });

  it('1 日に読む回数は、同時に読んでも超えない', async () => {
    const setup = await setUp({ R2_READ_DAILY_LIMIT: '3' });
    const { files, library, calls } = setup;
    const id = await files.upload();
    await library.add({ fileIds: [id] });
    const results = await Promise.all(Array.from({ length: 8 }, () => files.read(id)));
    expect(results.filter(({ status }) => status === 200)).toHaveLength(3);
    expect(calls.read).toBe(3);
    await expectRefusal(setup, () => files.read(id), 429, 'daily_limit_reached');
  });

  it.each([
    ['R2_STORAGE_LIMIT_BYTES', '8000000001'],
    ['R2_WRITE_DAILY_LIMIT', '3001'],
    ['R2_READ_DAILY_LIMIT', '20001'],
    ['R2_WRITE_DAILY_LIMIT', undefined],
  ])('設定の %s が %s なら、API を動かさず、R2 も呼ばない', async (name, value) => {
    const { files, library, calls, browser, server } = await setUp();
    await library.add({ fileIds: [await files.upload()] });
    const { FILES, calls: broken } = meteredR2();
    const next = new Browser(new Server({ FILES, [name]: value }));
    for (const pair of browser.cookies) next.cookies.set(...pair);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await new Files(new Library(next, library.vaultId)).register(
      crypto.randomUUID(),
      100,
    );
    await expectError(response, 500, 'internal_error');
    await runDaily(next.server, server.time + DAY);
    expect([calls.write, broken]).toEqual([1, { write: 0, read: 0 }]);
  });

  it('失敗と送り直しも 1 回ずつ数える', async () => {
    const { FILES, calls } = meteredR2(() => 'before');
    const { files } = await setUp({ FILES });
    const id = crypto.randomUUID();
    await files.register(id, 100);
    for (let attempt = 0; attempt < 3; attempt++) {
      await expectError(await files.put(id, 0, chunkOf(100)), 503, 'upload_failed');
    }
    expect([calls.write, (await operations()).write]).toEqual([3, 3]);
    expect((await files.arrived(id)).arrived).toEqual([]);
  });
});

describe('大きさを偽る', () => {
  it('登録できるのは、30 MB までで、断片に分けられる大きさだけ', async () => {
    const setup = await setUp();
    for (const bytes of [
      0,
      29,
      -1,
      1.5,
      MAX_ENCRYPTED_FILE_BYTES + 1,
      // 最後の断片が、中身のない大きさになる
      ENCRYPTED_CHUNK_BYTES + 29,
      ENCRYPTED_CHUNK_BYTES * 2 + 1,
    ]) {
      const call = () => setup.files.register(crypto.randomUUID(), bytes);
      await expectRefusal(setup, call, 400, 'invalid_request');
    }
    for (const bytes of [30, ENCRYPTED_CHUNK_BYTES, MAX_ENCRYPTED_FILE_BYTES]) {
      expect((await setup.files.register(crypto.randomUUID(), bytes)).status).toBe(204);
    }
    expect(await count('files', 'chunks = 8')).toBe(1);
  });

  it('Content-Length が登録と違うか、ないか、分けて送る形なら、R2 を呼ばない', async () => {
    const setup = await setUp();
    const { files } = setup;
    const id = crypto.randomUUID();
    await files.register(id, ENCRYPTED_CHUNK_BYTES + 100);
    const body = chunkOf(100);
    const send = (number: number | string, headers: Record<string, string | undefined>) => () =>
      files.put(id, number, body, headers);
    for (const length of ['99', '101', '0', '-1', '1e2', '0x64', '', undefined]) {
      const call = send(1, { 'Content-Length': length });
      await expectRefusal(setup, call, 400, 'invalid_request');
    }
    await expectRefusal(setup, send(0, {}), 400, 'invalid_request');
    const chunked = send(1, { 'Transfer-Encoding': 'chunked' });
    await expectRefusal(setup, chunked, 400, 'invalid_request');
    const large = send(0, { 'Content-Length': String(ENCRYPTED_CHUNK_BYTES + 1) });
    await expectRefusal(setup, large, 413, 'payload_too_large');
    for (const number of [2, 99, 100, '-1', '01', '1.0', 'x']) {
      await expectRefusal(setup, send(number, {}), 404, 'not_found');
    }
    for (const type of ['application/json', 'text/html', undefined]) {
      const call = send(1, { 'Content-Type': type });
      await expectRefusal(setup, call, 415, 'unsupported_media_type');
    }
    await expectRefusal(setup, send(1, { Origin: 'https://evil.example' }), 403, 'forbidden');
  });

  it.each([
    ['少ない', 99],
    ['多い', 101],
  ])('流れてきたバイト数が、言った大きさより%s と、届いたことにしない', async (_name, bytes) => {
    const { files, library } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const response = await files.put(id, 0, chunkOf(bytes), { 'Content-Length': '100' });
    await expectError(response, 503, 'upload_failed');
    expect((await files.arrived(id)).arrived).toEqual([]);
    await expectFileRefusal(
      await library.put(crypto.randomUUID(), 0, { fileIds: [id] }),
      'files_incomplete',
      [id],
    );
    await expectCovered();
    expect((await files.put(id, 0, chunkOf(100))).status).toBe(204);
  });
});

describe('だれが読み書きできるか', () => {
  it('ほかの人のファイルと、ないものは、どの要求でも同じ 404', async () => {
    const setup = await setUp();
    const { files, library } = setup;
    const [uploading, attached, detached] = [
      crypto.randomUUID(),
      await files.upload(),
      await files.upload(),
    ];
    await files.register(uploading, 100);
    const product = await library.add({ fileIds: [attached, detached] });
    await library.write(product, 1, { fileIds: [attached] });
    const other = await another(setup);
    for (const id of [uploading, attached, detached, crypto.randomUUID(), 'file']) {
      for (const call of [
        () => other.files.status(id),
        () => other.files.put(id, 0, chunkOf(100)),
        () => other.files.read(id),
        () => other.files.remove(id),
      ]) {
        await expectRefusal(setup, call, 404, 'not_found');
      }
    }
    // ほかの人の保管庫に登録することも、ほかの人のファイルを自分の製品に付けることもできない
    const trespass = new Files(new Library(other.browser, library.vaultId));
    const register = () => trespass.register(crypto.randomUUID(), 100);
    await expectRefusal(setup, register, 404, 'not_found');
    const ids = [uploading, attached, detached, crypto.randomUUID()];
    const before = await dump();
    const refused = await other.library.put(crypto.randomUUID(), 0, { fileIds: ids });
    await expectFileRefusal(refused, 'files_missing', ids);
    expect(await dump()).toBe(before);
    // 使われている ID では登録できない
    for (const id of [uploading, attached]) {
      await expectRefusal(setup, () => other.files.register(id, 100), 409, 'file_id_taken');
    }
    await expectRefusal(setup, () => files.register(attached, 101), 409, 'file_id_taken');
  });

  it('ほかの製品に付いたファイルは、外した後でも付けられない', async () => {
    const { files, library } = await setUp();
    const id = await files.upload();
    const product = await library.add({ fileIds: [id] });
    const steal = () => library.put(crypto.randomUUID(), 0, { fileIds: [id] });
    await expectFileRefusal(await steal(), 'files_missing', [id]);
    await library.write(product, 1);
    await expectFileRefusal(await steal(), 'files_missing', [id]);
    // 同時に 2 つの製品に付けても、片方だけ
    const shared = await files.upload();
    const both = await Promise.all(
      [1, 2].map(() => library.put(crypto.randomUUID(), 0, { fileIds: [shared] })),
    );
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it('開いたセッションがなければ、何もできない', async () => {
    const setup = await setUp();
    const { files, library, server, sent } = setup;
    const id = await files.upload();
    for (const [browser, status, error] of [
      [new Browser(server), 401, 'unauthenticated'],
      [await enter(server, sent), 403, 'forbidden'],
    ] as const) {
      const outside = new Files(new Library(browser, library.vaultId));
      for (const call of [
        () => outside.register(crypto.randomUUID(), 100),
        () => outside.status(id),
        () => outside.put(id, 0, chunkOf(100)),
        () => outside.read(id),
        () => outside.remove(id),
      ]) {
        await expectRefusal(setup, call, status, error);
      }
    }
  });

  it('付け戻しで切り離されたアカウントは、読むだけ', async () => {
    const sent = captureMail();
    const { FILES, calls } = meteredR2();
    const server = new Server({ FILES });
    const { before, after } = await remake(server, sent);
    const old = await comeBack(server, sent, before.account);
    const library = new Library(after.browser, after.account);
    const files = new Files(library);
    const [attached, uploading] = [await files.upload(), crypto.randomUUID()];
    await files.register(uploading, 100);
    await library.add({ fileIds: [attached] });
    const { authKey } = before.account.request;
    expect((await old.post(RESTORE, { authKey })).status).toBe(204);

    expect((await files.read(attached)).status).toBe(200);
    for (const call of [
      () => files.register(crypto.randomUUID(), 100),
      () => files.put(uploading, 0, chunkOf(100)),
      () => files.remove(uploading),
    ]) {
      await expectRefusal({ calls }, call, 403, 'forbidden');
    }
  });
});

describe('止めるスイッチ', () => {
  it('新しいファイルと断片だけを断り、読む・付ける・消す・片付けはできる', async () => {
    const setup = await setUp();
    const { files, library, browser, server, calls } = setup;
    const [done, waiting] = [await files.upload(), crypto.randomUUID()];
    await files.register(waiting, 100);
    const paused = new Browser(
      new Server({ FILES: server.env.FILES, FILE_UPLOADS_ENABLED: 'false' }),
    );
    for (const pair of browser.cookies) paused.cookies.set(...pair);
    const stopped = new Files(new Library(paused, library.vaultId));
    const register = () => stopped.register(crypto.randomUUID(), 100);
    await expectRefusal(setup, register, 503, 'uploads_paused');
    const put = () => stopped.put(waiting, 0, chunkOf(100));
    await expectRefusal(setup, put, 503, 'uploads_paused');
    await stopped.library.add({ fileIds: [done] });
    expect((await stopped.read(done)).status).toBe(200);
    expect((await stopped.remove(waiting)).status).toBe(204);
    const before = calls.write;
    await runDaily(paused.server, server.time + DAY);
    expect([await count('files'), calls.write]).toEqual([1, before + 2]);
  });

  it('製品の API を切っている間は、片付けも見回りもせず、R2 を呼ばない', async () => {
    const { files, server, calls } = await setUp();
    await files.upload();
    const stopped = new Server({ FILES: server.env.FILES, LIBRARY_ENABLED: 'false' });
    await runDaily(stopped, server.time + 60 * DAY);
    expect([calls, await count('files')]).toEqual([{ write: 1, read: 0 }, 1]);
  });
});

describe('遅れて届く書き込み', () => {
  it('許可を出してから 1 日は消さず、消した後には残らない', async () => {
    const { files, server } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    server.time += DAY - 1;
    const slow = slowBody();
    const sending = files.put(id, 0, slow.body, { 'Content-Length': '100' });
    await vi.waitFor(async () => {
      expect(await count('file_chunks')).toBe(1);
    });
    expect((await files.remove(id)).status).toBe(204);
    // 登録から 1 日たっても、許可からはたっていない
    await runDaily(server, server.time + 1);
    expect(await stateOf(id)).toBe('deleting');
    void slow.write(chunkOf(100));
    void slow.close();
    expect((await sending).status).toBe(204);
    expect(await stored()).toHaveLength(1);
    await expectCovered();
    await runDaily(server, server.time + DAY);
    expect([await stored(), await expectCovered()]).toEqual([[], 0]);
  });

  it('送り直したときは、最後の許可から 1 日待つ', async () => {
    const { files, server } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const cut = slowBody();
    const first = files.put(id, 0, cut.body, { 'Content-Length': '100' });
    void cut.abort();
    await expectError(await first, 503, 'upload_failed');
    server.time += DAY - 1;
    const slow = slowBody();
    const sending = files.put(id, 0, slow.body, { 'Content-Length': '100' });
    await vi.waitFor(async () => {
      expect((await operations()).write).toBe(2);
    });
    expect((await files.remove(id)).status).toBe(204);
    await runDaily(server, server.time + 1);
    expect(await stateOf(id)).toBe('deleting');
    void slow.write(chunkOf(100));
    void slow.close();
    expect((await sending).status).toBe(204);
    await runDaily(server, server.time + DAY);
    expect([await stored(), await expectCovered()]).toEqual([[], 0]);
  });

  it('10 分たっても受け取り終わらなければ、打ち切る', async () => {
    const { files } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    const slow = slowBody();
    const sending = files.put(id, 0, slow.body, { 'Content-Length': '100' });
    void slow.write(chunkOf(50)).catch(() => undefined);
    const stop = await vi.waitFor(() => {
      const [callback] = timeouts.mock.calls.find(([, delay]) => delay === 600_000) ?? [];
      if (!callback) throw new Error('まだ始まっていない');
      return callback as () => void;
    });
    stop();
    await expectError(await sending, 503, 'upload_failed');
    expect([await stored(), (await files.arrived(id)).arrived]).toEqual([[], []]);
  });

  it('途中で切れても枠は返さず、置けていないものとして送り直せる', async () => {
    const { files, server } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const slow = slowBody();
    const sending = files.put(id, 0, slow.body, { 'Content-Length': '100' });
    void slow.write(chunkOf(50)).catch(() => undefined);
    void slow.abort();
    await expectError(await sending, 503, 'upload_failed');
    expect(await expectCovered()).toBe(100);
    // 放っておくと、最後の許可から 1 日で消える
    await runDaily(server, server.time + DAY - 1);
    expect(await count('files')).toBe(1);
    await runDaily(server, server.time + DAY);
    expect([await count('files'), await expectCovered()]).toEqual([0, 0]);
  });

  it('後から出した許可があれば、前の許可で届いた断片を、届いたことにしない', async () => {
    const { files } = await setUp();
    const id = crypto.randomUUID();
    await files.register(id, 100);
    const slow = slowBody();
    const first = files.put(id, 0, slow.body, { 'Content-Length': '100' });
    await vi.waitFor(async () => {
      expect(await count('file_chunks')).toBe(1);
    });
    const other = slowBody();
    const second = files.put(id, 0, other.body, { 'Content-Length': '100' });
    await vi.waitFor(async () => {
      expect((await operations()).write).toBe(2);
    });
    void slow.write(chunkOf(100));
    void slow.close();
    await expectError(await first, 503, 'upload_failed');
    void other.write(chunkOf(100));
    void other.close();
    expect((await second).status).toBe(204);
  });
});
