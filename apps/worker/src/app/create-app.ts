import {
  type ErrorResponse,
  type HealthResponse,
  healthResponseSchema,
} from '@torisetsu/contract/system';
import { Hono } from 'hono';
import { logUnhandledError } from './log.ts';
import { apiHeaders } from './api-headers.ts';

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.use(apiHeaders);

  app.get('/api/health', (c) =>
    c.json<HealthResponse>(
      healthResponseSchema.parse({
        status: 'ok',
        environment: c.env.APP_ENV,
        version: c.env.APP_VERSION,
      }),
    ),
  );

  app.notFound((c) => c.json<ErrorResponse>({ error: 'not_found' }, 404));

  // 例外には利用者の入力が入りうるので、中身は応答にもログにも出さない
  app.onError((_error, c) => {
    logUnhandledError();
    return c.json<ErrorResponse>({ error: 'internal_error' }, 500);
  });

  return app;
}
