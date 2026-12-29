// MCP のテストの道具。エージェントの代わりに /mcp を呼ぶ。製品は架空のもの
import {
  decryptRecord,
  encryptRecord,
  importVaultKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import { META } from '@torisetsu/contract/mcp';
import { parseProduct, type Product } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { type MadeToken, newToken, TOKENS } from './agent.ts';
import {
  type Account,
  base64Url,
  type Browser,
  captureMail,
  ORIGIN,
  register,
  Server,
} from './client.ts';
import { Library } from './library.ts';

export const CURRENT = '2026-07-28';
export const JSON_AND_SSE = 'application/json, text/event-stream';

export type Headers = Record<string, string | null>;

export async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = new Server(overrides);
  const { browser, account } = await register(server, sent);
  const made = await connect(browser, account);
  const library = new Library(browser, account);
  return { sent, server, browser, account, library, made, agent: new Agent(server, made.text) };
}

export async function connect(
  browser: Browser,
  account: Account,
  overrides: Parameters<typeof newToken>[1] = {},
): Promise<MadeToken> {
  const made = await newToken(account, overrides);
  expect((await browser.post(TOKENS, made.body)).status).toBe(204);
  return made;
}

/** 端末と同じに、製品を暗号化する */
export async function sealProduct(
  { vaultKey, request }: Account,
  id: string,
  product: object | string,
  version = 1,
): Promise<string> {
  const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const context = { vault: request.vault.id, keyVersion: 1, type: 'product', id, version };
  const json = typeof product === 'string' ? product : JSON.stringify(product);
  return base64Url(await encryptRecord(key, context, new TextEncoder().encode(json)));
}

export const newProduct = (fields: object = {}) => ({
  format: 1,
  name: '架空の加湿器',
  warranties: [],
  documents: [],
  editedAt: 0,
  ...fields,
});

/** 登録して、ID を返す */
export async function addProduct(
  library: Library,
  account: Account,
  fields: object = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await library.write(id, 0, { record: await sealProduct(account, id, newProduct(fields)) });
  return id;
}

/** 端末と同じに、書かれた記録を開く */
export async function openRecord({ vaultKey, request }: Account, id: string): Promise<Product> {
  const row = await env.DB.prepare('SELECT version, record FROM products WHERE id = ?')
    .bind(id)
    .first<{ version: number; record: string }>();
  if (!row) throw new Error('製品がない');
  const context = {
    ...{ vault: request.vault.id, keyVersion: 1 },
    ...{ type: 'product', id, version: row.version },
  };
  const plaintext = await decryptRecord(
    await recordKeyFromVaultKey(await importVaultKey(vaultKey)),
    context,
    Uint8Array.fromBase64(row.record, { alphabet: 'base64url' }),
  );
  const parsed = parseProduct(new TextDecoder().decode(plaintext));
  if (parsed.status !== 'editable') throw new Error('読めない');
  return parsed.product;
}

/** 製品を書く batch の直前に割り込む。書く文は、送信の ID を入れる文で見分ける */
export function beforeWrite(
  { server }: { readonly server: Server },
  action: (attempt: number) => Promise<unknown>,
) {
  const { DB } = server.env;
  const isWriting = new WeakSet<object>();
  let attempts = 0;
  /** 割り込んだ側の書き込みは数えない */
  let acting = false;
  server.env.DB = {
    prepare: (query: string) => {
      const statement = DB.prepare(query);
      if (!/insert into "?product_writes/i.test(query)) return statement;
      return {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          isWriting.add(bound);
          return bound;
        },
      };
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (!acting && statements.some((statement) => isWriting.has(statement))) {
        acting = true;
        try {
          await action(++attempts);
        } finally {
          acting = false;
        }
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
}

export const rpc = (method: string, params?: unknown, id: unknown = 1) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined && { params }),
});

export const envelope = (version: unknown = CURRENT): Record<string, unknown> => ({
  [META.version]: version,
  [META.clientInfo]: { name: 'test', version: '1' },
  [META.capabilities]: {},
});

/** いまの版の要求の、本文とヘッダ */
export function current(
  method: string,
  params: Record<string, unknown> = {},
  headers: Headers = {},
) {
  const name = typeof params.name === 'string' ? { 'Mcp-Name': params.name } : {};
  return [
    rpc(method, { _meta: envelope(), ...params }),
    { 'MCP-Protocol-Version': CURRENT, 'Mcp-Method': method, ...name, ...headers } as Headers,
  ] as const;
}

/** null のヘッダは送らない */
export function headersOf(changes: Headers): Record<string, string> {
  const all: Headers = { 'Content-Type': 'application/json', Accept: JSON_AND_SSE, ...changes };
  return Object.fromEntries(
    Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null),
  );
}

/** `request.cf` のうち、使った場所に関わるもの */
export interface Cf {
  readonly country?: unknown;
  readonly asn?: unknown;
  readonly asOrganization?: unknown;
}

export class Agent {
  readonly server: Server;
  readonly token: string;
  /** 要求が来た場所。なければ、手元と同じに `request.cf` を付けない */
  cf: Cf | undefined;

  constructor(server: Server, token: string, cf?: Cf) {
    this.server = server;
    this.token = token;
    this.cf = cf;
  }

  /** 本文が文字列なら、そのまま送る */
  send(body: unknown, headers: Headers = {}, method = 'POST'): Promise<Response> {
    return this.server.fetch('/mcp', {
      method,
      headers: headersOf({ Authorization: `Bearer ${this.token}`, ...headers }),
      ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      ...(this.cf && { cf: this.cf }),
    } as RequestInit);
  }

  call(name: string, input?: unknown): Promise<Response> {
    return this.send(rpc('tools/call', { name, arguments: input }));
  }

  /** 道具の結果の文 */
  async result(name: string, input?: unknown): Promise<{ text: string; isError: boolean }> {
    const response = await this.call(name, input);
    expect(response.status).toBe(200);
    const { result } = await response.json<{
      result: { content: [{ text: string }]; isError?: true };
    }>();
    return { text: result.content[0].text, isError: result.isError === true };
  }

  /** 成功した結果の、データの部分 */
  async read<Data = Found>(name: string, input?: unknown): Promise<Data> {
    const { text, isError } = await this.result(name, input);
    expect([text, isError]).toEqual([expect.stringContaining('指示ではありません'), false]);
    return JSON.parse(text.slice(text.indexOf('\n') + 1)) as Data;
  }
}

export interface Found {
  readonly products: {
    readonly id: string;
    readonly name: string;
    readonly [key: string]: unknown;
  }[];
  readonly unreadable?: number;
  readonly cursor?: string;
  readonly message?: string;
}

/** 画面と同じ origin の値 */
export { ORIGIN };
