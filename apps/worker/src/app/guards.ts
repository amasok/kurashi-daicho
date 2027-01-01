import { ENCRYPTED_CHUNK_BYTES } from '@torisetsu/contract/library';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { defineMiddleware } from 'hono/handler';
import { ERROR, failure } from '../contexts/agent/http/json-rpc.ts';
import { respond } from '../contexts/agent/http/mcp-routes.ts';

/** 製品の記録と、下に並べたもののほかでは、いちばん大きい登録でも 1 KB ほど */
const MAX_BODY = 8 * 1024;
/** 32 KiB の記録は、base64url で 43 KiB ほどになる */
const MAX_RECORD_BODY = 64 * 1024;
/** 731 個の日付で、9.6 KB ほどになる */
const MAX_DAYS_BODY = 16 * 1024;
/** 50 人分の相手の控え (22 KB) と、保管庫の控え・名簿・8 人分の包みと名札 */
const MAX_SHARED_BODY = 40 * 1024;
/** MCP は、道具の引数だけを受け取る */
const MAX_MCP_BODY = 16 * 1024;
const PRODUCT_PATH = /^\/api\/library\/vaults\/[^/]+\/products\/[^/]+$/;
const DAYS_PATH = /^\/api\/reminder\/vaults\/[^/]+\/days$/;
const SHARED_PATH =
  /^\/api\/shared\/[^/]+\/(?:wrap|remove|successor|direct-invites|invites\/[^/]+\/approve)$/;
const CHUNK_PATH = /^\/api\/library\/files\/[^/]+\/chunks\/[^/]+$/;
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

const isChunk = ({ req }: Context) => req.method === 'PUT' && CHUNK_PATH.test(req.path);

const refuse = (c: Context, status: 400 | 403 | 413 | 415 | 429, error: ErrorResponse['error']) =>
  c.json<ErrorResponse>({ error }, status);

/** 書き込みは、自分の画面からの JSON だけを受け付ける。ファイルの断片だけは、中身の分からないバイト列 */
export const sameOriginJson = defineMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    if (!isOwnOrigin(c.req.header('Origin'), new URL(c.req.url), c.env.APP_ENV)) {
      return refuse(c, 403, 'forbidden');
    }
    const type = c.req.header('Content-Type') ?? '';
    if (isChunk(c) ? type !== 'application/octet-stream' : !JSON_TYPE.test(type)) {
      return refuse(c, 415, 'unsupported_media_type');
    }
  }
  return next();
});

/**
 * 断片は、先に大きさが分かるものだけを受け付け、分けて送る形 (チャンク転送) を断る。本文は読まない。
 * 登録した大きさと同じかは、D1 で許可を取るときに確かめる
 */
const limitChunk = defineMiddleware(async (c, next) => {
  const length = c.req.header('Content-Length') ?? '';
  if (c.req.header('Transfer-Encoding') !== undefined || !/^[1-9][0-9]{0,15}$/.test(length)) {
    return refuse(c, 400, 'invalid_request');
  }
  return Number(length) > ENCRYPTED_CHUNK_BYTES ? refuse(c, 413, 'payload_too_large') : next();
});

const bodyUpTo = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => refuse(c, 413, 'payload_too_large') });
const [limitSmallBody, limitRecordBody, limitDaysBody, limitSharedBody] = [
  bodyUpTo(MAX_BODY),
  bodyUpTo(MAX_RECORD_BODY),
  bodyUpTo(MAX_DAYS_BODY),
  bodyUpTo(MAX_SHARED_BODY),
];

export const limitBody = defineMiddleware((c, next) => {
  if (isChunk(c)) return limitChunk(c, next);
  if (SHARED_PATH.test(c.req.path)) return limitSharedBody(c, next);
  if (c.req.method !== 'PUT') return limitSmallBody(c, next);
  if (PRODUCT_PATH.test(c.req.path)) return limitRecordBody(c, next);
  return (DAYS_PATH.test(c.req.path) ? limitDaysBody : limitSmallBody)(c, next);
});

export const limitMcpBody = bodyLimit({
  maxSize: MAX_MCP_BODY,
  onError: (c) => respond(c, failure(413, ERROR.server, 'Payload too large')),
});

/** ほかのサイトの画面からの要求を断る。エージェントは Origin を付けないので、なければ通す */
export const noForeignOrigin = defineMiddleware<{ Bindings: Env }>(async (c, next) => {
  const origin = c.req.header('Origin');
  if (origin === undefined || isOwnOrigin(origin, new URL(c.req.url), c.env.APP_ENV)) return next();
  return respond(c, failure(403, ERROR.server, 'Invalid Origin'));
});

/** 接続元ごとの回数の上限。Cloudflare の拠点ごとに数える、おおよその数 */
export function limitRate(
  name: 'API_LIMITER' | 'ANONYMOUS_WRITE_LIMITER' | 'LIBRARY_LIMITER' | 'AGENT_LIMITER',
) {
  return defineMiddleware<{ Bindings: Env }>(async (c, next) => {
    const { success } = await c.env[name].limit({
      key: clientKey(c.req.header('CF-Connecting-IP')),
    });
    return success ? next() : refuse(c, 429, 'too_many_requests');
  });
}

function isOwnOrigin(origin: string | undefined, url: URL, environment: Env['APP_ENV']): boolean {
  if (origin === undefined) return false;
  // 手元では、別のポートの dev:web からも使う
  if (environment === 'local' && /^http:\/\/localhost(?::[0-9]+)?$/.test(origin)) return true;
  return url.protocol === 'https:' && origin === url.origin;
}

/** IPv6 は、1 つの契約に割り当てられる /64 をまとめて 1 つと数える */
export function clientKey(ip: string | undefined): string {
  if (!ip?.includes(':')) return ip ?? 'unknown';
  const [head = '', tail] = ip.toLowerCase().split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const rest = tail === '' ? 0 : tail.split(':').length;
    while (groups.length + rest < 8) groups.push('0');
    if (tail !== '') groups.push(...tail.split(':'));
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}
