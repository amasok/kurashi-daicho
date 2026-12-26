import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { defineMiddleware } from 'hono/handler';

/** 製品の記録のほかでは、いちばん大きい登録でも 1 KB ほど */
const MAX_BODY = 8 * 1024;
/** 32 KiB の記録は、base64url で 43 KiB ほどになる */
const MAX_RECORD_BODY = 64 * 1024;
const PRODUCT_PATH = /^\/api\/library\/vaults\/[^/]+\/products\/[^/]+$/;
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

const refuse = (c: Context, status: 403 | 413 | 415 | 429, error: ErrorResponse['error']) =>
  c.json<ErrorResponse>({ error }, status);

/** 書き込みは、自分の画面からの JSON だけを受け付ける */
export const sameOriginJson = defineMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    if (!isOwnOrigin(c.req.header('Origin'), new URL(c.req.url), c.env.APP_ENV)) {
      return refuse(c, 403, 'forbidden');
    }
    if (!JSON_TYPE.test(c.req.header('Content-Type') ?? '')) {
      return refuse(c, 415, 'unsupported_media_type');
    }
  }
  return next();
});

const bodyUpTo = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => refuse(c, 413, 'payload_too_large') });
const [limitSmallBody, limitRecordBody] = [bodyUpTo(MAX_BODY), bodyUpTo(MAX_RECORD_BODY)];

export const limitBody = defineMiddleware((c, next) => {
  const isRecord = c.req.method === 'PUT' && PRODUCT_PATH.test(c.req.path);
  return (isRecord ? limitRecordBody : limitSmallBody)(c, next);
});

/** 接続元ごとの回数の上限。Cloudflare の拠点ごとに数える、おおよその数 */
export function limitRate(name: 'API_LIMITER' | 'ANONYMOUS_WRITE_LIMITER' | 'LIBRARY_LIMITER') {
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
