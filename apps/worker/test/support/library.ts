// 製品の API のテストの道具
import {
  listProductsResponseSchema,
  type MoveProductRequest,
  type ProductState,
  type PutProductRequest,
  putProductResponseSchema,
  usageResponseSchema,
} from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { type Account, base64Url, type Browser, ORIGIN } from './client.ts';

/** 決まった大きさの、暗号文の形をしたバイト列。サーバーは中身を読めないので、これで足りる */
export function recordOf(bytes = 100): string {
  const record = new Uint8Array(bytes);
  crypto.getRandomValues(record.subarray(0, Math.min(bytes, 65_536)));
  record[0] = 1;
  return base64Url(record);
}

/** 1 つのブラウザから見た、1 つの保管庫 */
export class Library {
  readonly browser: Browser;
  readonly vaultId: string;

  constructor(browser: Browser, account: Account | string) {
    this.browser = browser;
    this.vaultId = typeof account === 'string' ? account : account.request.vault.id;
  }

  path(productId: string): string {
    return `/api/library/vaults/${this.vaultId}/products/${productId}`;
  }

  put(productId: string, baseVersion: number, overrides: Partial<PutProductRequest> = {}) {
    const body: Partial<Record<keyof PutProductRequest, unknown>> = {
      generation: 1,
      writeId: crypto.randomUUID(),
      baseVersion,
      keyVersion: 1,
      record: recordOf(),
      fileIds: [],
      deleted: false,
      ...overrides,
    };
    return this.browser.send(this.path(productId), {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** 書けることを確かめて、新しい版を返す */
  async write(productId: string, baseVersion: number, overrides?: Partial<PutProductRequest>) {
    const response = await this.put(productId, baseVersion, overrides);
    expect([response.status, baseVersion]).toEqual([200, baseVersion]);
    return putProductResponseSchema.parse(await response.json()).version;
  }

  /** 新しい製品を足して、ID を返す */
  async add(overrides?: Partial<PutProductRequest>): Promise<string> {
    const id = crypto.randomUUID();
    await this.write(id, 0, overrides);
    return id;
  }

  purge(productId: string, version: number, generation = 1) {
    return this.browser.post(`${this.path(productId)}/purge`, { generation, version });
  }

  /** ほかの保管庫へ移す要求。共有の保管庫から移すときは、`event` に知らせを渡す */
  newMove(
    to: Library,
    version = 1,
    overrides: {
      to?: Partial<MoveProductRequest['to']>;
      event?: MoveProductRequest['event'];
      generation?: number;
    } = {},
  ): MoveProductRequest {
    return {
      generation: overrides.generation ?? 1,
      version,
      to: {
        vaultId: to.vaultId,
        productId: crypto.randomUUID(),
        keyVersion: 1,
        record: recordOf(),
        ...overrides.to,
      },
      event: overrides.event ?? null,
    };
  }

  move(productId: string, body: MoveProductRequest) {
    return this.browser.post(`${this.path(productId)}/move`, body);
  }

  async page(after = 0, query = '') {
    const response = await this.browser.get(
      `/api/library/vaults/${this.vaultId}/products?after=${String(after)}${query}`,
    );
    expect(response.status).toBe(200);
    return listProductsResponseSchema.parse(await response.json());
  }

  async find(productId: string): Promise<ProductState | undefined> {
    return (await this.page()).products.find(({ id }) => id === productId);
  }

  async usage() {
    const response = await this.browser.get('/api/library/usage');
    expect(response.status).toBe(200);
    return usageResponseSchema.parse(await response.json()).records;
  }
}

/** 数えた使用量と製品の数が、残っている記録と同じことを確かめ、全体の合計を返す */
export async function expectExactUsage(): Promise<number> {
  const { results: products } = await env.DB.prepare(
    'SELECT created_by, record FROM products WHERE record IS NOT NULL',
  ).all<{ created_by: string; record: string }>();
  const expected: Record<string, number> = { all: 0 };
  for (const { created_by: owner, record } of products) {
    const { length } = Uint8Array.fromBase64(record, { alphabet: 'base64url' });
    expected[owner] = (expected[owner] ?? 0) + length;
    expected.all = (expected.all ?? 0) + length;
  }
  const { results } = await env.DB.prepare('SELECT * FROM storage_usage').all<{
    scope: string;
    record_bytes: number;
  }>();
  const counted = results.filter(({ scope, record_bytes }) => scope === 'all' || record_bytes > 0);
  const { results: vaults } = await env.DB.prepare(
    `SELECT counted.vault_id FROM product_counts AS counted WHERE counted.products <>
       (SELECT count(*) FROM products WHERE vault_id = counted.vault_id AND record IS NOT NULL)`,
  ).all();
  expect(vaults).toEqual([]);
  expect(
    Object.fromEntries(counted.map(({ scope, record_bytes }) => [scope, record_bytes])),
  ).toEqual(expected);
  return expected.all ?? 0;
}

export async function setUsage(scope: string, bytes: number): Promise<void> {
  await env.DB.prepare('INSERT OR REPLACE INTO storage_usage (scope, record_bytes) VALUES (?, ?)')
    .bind(scope, bytes)
    .run();
}

/** 保管庫に、小さい製品をまとめて足す */
export async function fillVault(vaultId: string, accountId: string, count: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO products
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
     SELECT ?1, printf('00000000-0000-4000-8000-%012d', i), 1, 1, ?2, i, 0, NULL, ?4 FROM n`,
  )
    .bind(vaultId, accountId, count, recordOf(30))
    .run();
  await env.DB.prepare('INSERT OR REPLACE INTO product_counts VALUES (?, ?)')
    .bind(vaultId, count)
    .run();
}
