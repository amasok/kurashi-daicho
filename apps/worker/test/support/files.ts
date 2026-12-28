// ファイルの API のテストの道具
import {
  ENCRYPTED_CHUNK_BYTES,
  fileRefusalResponseSchema,
  type FileStatusResponse,
  fileStatusResponseSchema,
} from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { ORIGIN } from './client.ts';
import type { Library } from './library.ts';

/** 断片の暗号文の形をしたバイト列。サーバーは中身を見ないので、何でもよい */
export const chunkOf = (bytes: number, fill = 7) => new Uint8Array(bytes).fill(fill);

/** 1 つのブラウザから見た、1 つの保管庫のファイル */
export class Files {
  readonly library: Library;

  constructor(library: Library) {
    this.library = library;
  }

  register(id: string, bytes: number) {
    const { browser, vaultId } = this.library;
    return browser.post(`/api/library/vaults/${vaultId}/files`, { id, bytes });
  }

  put(
    id: string,
    number: number | string,
    body: BodyInit,
    headers: Record<string, string | undefined> = {},
  ) {
    const length = body instanceof Uint8Array ? String(body.length) : undefined;
    const all = {
      Origin: ORIGIN,
      'Content-Type': 'application/octet-stream',
      'Content-Length': length,
      ...headers,
    };
    return this.library.browser.send(`/api/library/files/${id}/chunks/${String(number)}`, {
      method: 'PUT',
      headers: Object.entries(all).filter(
        (pair): pair is [string, string] => pair[1] !== undefined,
      ),
      body,
    });
  }

  read(id: string, number: number | string = 0) {
    return this.library.browser.get(`/api/library/files/${id}/chunks/${String(number)}`);
  }

  remove(id: string) {
    return this.library.browser.send(`/api/library/files/${id}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    });
  }

  status(id: string) {
    return this.library.browser.get(`/api/library/files/${id}`);
  }

  async arrived(id: string): Promise<FileStatusResponse> {
    const response = await this.status(id);
    expect(response.status).toBe(200);
    return fileStatusResponseSchema.parse(await response.json());
  }

  /** 登録して、すべての断片を置く */
  async upload(bytes = 100, id: string = crypto.randomUUID()): Promise<string> {
    expect((await this.register(id, bytes)).status).toBe(204);
    for (let number = 0; number * ENCRYPTED_CHUNK_BYTES < bytes; number++) {
      const length = Math.min(ENCRYPTED_CHUNK_BYTES, bytes - number * ENCRYPTED_CHUNK_BYTES);
      expect((await this.put(id, number, chunkOf(length))).status).toBe(204);
    }
    return id;
  }
}

export async function expectFileRefusal(response: Response, error: string, fileIds: string[]) {
  expect(response.status).toBe(409);
  const refusal = fileRefusalResponseSchema.parse(await response.json());
  expect({ ...refusal, fileIds: refusal.fileIds.sort() }).toEqual({
    error,
    fileIds: fileIds.sort(),
  });
}

/** R2 にあるものすべて */
export async function stored(): Promise<{ key: string; size: number }[]> {
  const found: { key: string; size: number }[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list(cursor === undefined ? {} : { cursor });
    found.push(...page.objects.map(({ key, size }) => ({ key, size })));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return found;
}

/** 使用量がファイルの行と同じで、R2 にある量より少なくないこと。数えた量を返す */
export async function expectCovered(): Promise<number> {
  const scopes = (query: string) =>
    env.DB.prepare(query).all<{ scope: string; bytes: number; files: number }>();
  const counted = await scopes(
    'SELECT scope, file_bytes AS bytes, files FROM storage_usage WHERE files > 0 OR file_bytes > 0 ORDER BY scope',
  );
  const rows = await scopes(
    `SELECT scope, sum(bytes) AS bytes, count(*) AS files FROM
       (SELECT 'all' AS scope, bytes FROM files UNION ALL
        SELECT created_by, bytes FROM files WHERE created_by IN (SELECT id FROM accounts))
     GROUP BY scope ORDER BY scope`,
  );
  expect(counted.results).toEqual(rows.results);
  const all = counted.results.find(({ scope }) => scope === 'all')?.bytes ?? 0;
  const actual = (await stored()).reduce((sum, { size }) => sum + size, 0);
  expect(actual).toBeLessThanOrEqual(all);
  return all;
}

/** 数えてある、R2 を呼んだ回数 */
export async function operations(since = 0): Promise<{ write: number; read: number }> {
  const { results } = await env.DB.prepare(
    'SELECT kind, sum(operations) AS n FROM r2_operations WHERE day >= ? GROUP BY kind',
  )
    .bind(new Date(since).toISOString().slice(0, 10))
    .all<{ kind: 'write' | 'read'; n: number }>();
  const of = (kind: string) => results.find((row) => row.kind === kind)?.n ?? 0;
  return { write: of('write'), read: of('read') };
}

type Method = 'put' | 'get' | 'delete' | 'list';

/**
 * 呼ばれた回数を数え、失敗もさせられる R2。`fail` が 'before' を返すと呼ぶ前に、
 * 'after' を返すと書いた後に、例外にする
 */
export function meteredR2(
  fail: (method: Method) => 'before' | 'after' | undefined = () => undefined,
) {
  const calls = { write: 0, read: 0 };
  const wrap =
    <Args extends unknown[], Result>(method: Method, call: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      calls[method === 'get' ? 'read' : 'write']++;
      const failure = fail(method);
      if (failure === 'before') throw new Error('R2 failed');
      const result = await call(...args);
      if (failure === 'after') throw new Error('R2 response lost');
      return result;
    };
  const { FILES } = env;
  const bucket = {
    put: wrap('put', (...args: Parameters<R2Bucket['put']>) => FILES.put(...args)),
    get: wrap('get', (key: string) => FILES.get(key)),
    delete: wrap('delete', (keys: string | string[]) => FILES.delete(keys)),
    list: wrap('list', (options?: R2ListOptions) => FILES.list(options)),
  };
  return { FILES: bucket as unknown as R2Bucket, calls };
}

/** `fail` が返したとおりに、流す前か、書いた後 (応答だけが消えたとき) に例外にする D1 */
export function faultyD1(fail: () => 'before' | 'after' | undefined): D1Database {
  const originals = new WeakMap<object, D1PreparedStatement>();
  const run = async <Result>(call: () => Promise<Result>): Promise<Result> => {
    const failure = fail();
    if (failure === 'before') throw new Error('D1 failed');
    const result = await call();
    if (failure === 'after') throw new Error('D1 response lost');
    return result;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      all: () => run(() => statement.all()),
      run: () => run(() => statement.run()),
      raw: () => run(() => statement.raw()),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  return {
    prepare: (query: string) => wrap(env.DB.prepare(query)),
    batch: (statements: D1PreparedStatement[]) =>
      run(() => env.DB.batch(statements.map((statement) => originals.get(statement) ?? statement))),
  } as unknown as D1Database;
}

/** 本文を好きなときに流せる、断片の送信 */
export function slowBody() {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  return {
    body: readable,
    write: (bytes: Uint8Array) => writer.write(bytes),
    close: () => writer.close(),
    abort: () => writer.abort(new Error('disconnected')),
  };
}
