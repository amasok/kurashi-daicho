import { defineMiddleware } from 'hono/handler';

/**
 * API の応答に付けるヘッダ。画面のファイルは Worker を通らずに配られるので、
 * そちらの分は apps/web/public/_headers に書く。
 */
const API_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

export const apiHeaders = defineMiddleware(async (c, next) => {
  await next();
  for (const [name, value] of Object.entries(API_HEADERS)) {
    c.res.headers.set(name, value);
  }
});
