import { envelopeSchema, META, rpcMessageSchema } from '@torisetsu/contract/mcp';

// MCP の、版の見分けと、ヘッダと本文の確かめ (docs/stage-4.md の「MCP の作り」)。
// 状態の番号と JSON の形は、公式の SDK の答えとそろえる。違いは test/mcp-conformance.test.ts に書く。
// エラーの文は決まったものだけにし、受け取った値を入れない

/** 要求ごとに版を名乗る、いまの版 */
const CURRENT_VERSION = '2026-07-28';
export const CURRENT_VERSIONS = [CURRENT_VERSION] as const;
/** はじめに `initialize` で版を決める、前の版。新しい順 */
export const EARLIER_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
] as const;

export const ERROR = {
  server: -32000,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

type Id = string | number | null;

/** HTTP の応答にする前の形。通知への答えには本文がない */
export interface Answer {
  readonly status: 200 | 202 | 400 | 403 | 404 | 405 | 406 | 413 | 415 | 500;
  readonly body?: object;
}

/** 形を確かめ終わった 1 つの要求 */
export interface Call {
  readonly id: string | number;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>> | undefined;
  /** いまの版の要求か。違えば、前の版 */
  readonly current: boolean;
}

/** ヘッダを読む。なければ undefined */
export type Header = (name: string) => string | undefined;

export function failure(
  status: Answer['status'],
  code: number,
  message: string,
  id: Id = null,
  data?: object,
): Answer {
  return {
    status,
    body: { jsonrpc: '2.0', error: { code, message, ...(data && { data }) }, id },
  };
}

/** 本文を読む。道具を動かす前に断るものと、答えの要らない通知は、ここで答えを決める */
export function readCall(text: string, header: Header): Call | Answer {
  const value = parseJson(text);
  if (value === undefined) return failure(400, ERROR.parse, 'Parse error');
  // まとめて送る形 (配列) も断る。1 つの要求で、回数の上限を何倍もすり抜けられるため
  const message = rpcMessageSchema.safeParse(value).data;
  if (!message) return failure(400, ERROR.invalidRequest, 'Invalid request', idOf(value));

  const { id, method, params } = message;
  const meta = params?._meta;
  const envelope = envelopeSchema.safeParse(meta).data;
  const claims = meta !== undefined && META.version in meta;
  const version = header('MCP-Protocol-Version');
  const greets = method === 'initialize' && !(envelope && isCurrentEra(envelope[META.version]));
  if (greets || (!claims && !isCurrentEra(version))) {
    return greets && isCurrentEra(version)
      ? mismatch(id)
      : (refuseEarlier(method, header) ??
          (id === undefined ? { status: 202 } : { id, method, params, current: false }));
  }

  // 通知には、版の名乗りがヘッダだけでもよい
  const claimed = claims || id !== undefined ? meta?.[META.version] : version;
  if (typeof claimed !== 'string' || (id !== undefined && !envelope)) {
    return failure(400, ERROR.invalidParams, 'Invalid _meta envelope', id);
  }
  const named = header('Mcp-Method');
  if ((version ?? claimed) !== claimed || (named ?? method) !== method) return mismatch(id);
  if (claimed !== CURRENT_VERSION) return unsupported(claimed, id);
  if (id === undefined) return { status: 202 };
  if (version === undefined || named === undefined) return mismatch(id);
  if (method === 'tools/call' && !namesTool(header('Mcp-Name'), params?.name)) return mismatch(id);
  return { id, method, params, current: true };
}

/** 版は日付なので、文字列の順で比べられる */
const isCurrentEra = (version: string | undefined): boolean =>
  version !== undefined && version >= CURRENT_VERSION;

const mismatch = (id?: Id) =>
  failure(400, ERROR.headerMismatch, 'The request headers and body disagree', id);

/** 相手が版を選び直せるように、使える版を返す。送られた値は、日付の形のときだけ返す */
function unsupported(requested: string, id?: Id): Answer {
  return failure(400, ERROR.unsupportedVersion, 'Unsupported protocol version', id, {
    supported: CURRENT_VERSIONS,
    requested: /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : 'unknown',
  });
}

/** 前の版だけの確かめ */
function refuseEarlier(method: string, header: Header): Answer | undefined {
  const accept = header('Accept') ?? '';
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return failure(
      406,
      ERROR.server,
      'Not Acceptable: Client must accept both application/json and text/event-stream',
    );
  }
  const version = header('MCP-Protocol-Version');
  if (method === 'initialize' || version === undefined || isEarlier(version)) return undefined;
  return failure(
    400,
    ERROR.server,
    `Bad Request: Unsupported protocol version (supported versions: ${EARLIER_VERSIONS.join(', ')})`,
  );
}

export const isEarlier = (version: string): boolean =>
  EARLIER_VERSIONS.some((known) => known === version);

/** ヘッダの道具の名前が、本文と同じか。本文に名前がなければ、後で引数の間違いとして断る */
function namesTool(header: string | undefined, name: unknown): boolean {
  if (header === undefined) return typeof name !== 'string';
  const encoded = /^=\?base64\?(.*)\?=$/.exec(header)?.[1];
  if (encoded === undefined) return typeof name !== 'string' || header === name;
  try {
    const decoded = new TextDecoder().decode(Uint8Array.fromBase64(encoded));
    return typeof name !== 'string' || decoded === name;
  } catch {
    return false;
  }
}

/** 形の違う要求でも、どれへの答えか分かるように、読めた ID は返す */
function idOf(value: unknown): Id {
  if (typeof value !== 'object' || value === null || !('method' in value)) return null;
  if (typeof value.method !== 'string' || !('id' in value)) return null;
  return typeof value.id === 'string' || typeof value.id === 'number' ? value.id : null;
}

/** JSON でなければ undefined。例外の文には本文の一部が入るので、捨てる */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
