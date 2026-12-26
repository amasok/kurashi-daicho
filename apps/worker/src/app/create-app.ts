import {
  type ErrorResponse,
  type HealthResponse,
  healthResponseSchema,
} from '@torisetsu/contract/system';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { authenticate } from '../contexts/identity/application/session.ts';
import { sessionToken } from '../contexts/identity/http/cookies.ts';
import type { IdentityVariables } from '../contexts/identity/http/env.ts';
import { identityRoutes } from '../contexts/identity/http/routes.ts';
import { accountStore, deviceStore } from '../contexts/identity/infrastructure/account-store.ts';
import { emailCodeStore } from '../contexts/identity/infrastructure/email-code-store.ts';
import { emailProtector } from '../contexts/identity/infrastructure/email-protector.ts';
import { localMailer, resendMailer } from '../contexts/identity/infrastructure/mailer.ts';
import { challengeStore, sessionStore } from '../contexts/identity/infrastructure/session-store.ts';
import { type VaultVariables, vaultRoutes } from '../contexts/vault/http/routes.ts';
import { vaultStore } from '../contexts/vault/infrastructure/vault-store.ts';
import { apiHeaders } from './api-headers.ts';
import { limitBody, limitRate, sameOriginJson } from './guards.ts';
import { logMailFailure, logUnhandledError } from './log.ts';
import { register } from './registration.ts';
import { readAllowlist, readEmailKeys, readEmailLimits } from './settings.ts';

interface AppEnv {
  Bindings: Env;
  Variables: IdentityVariables & VaultVariables;
}

/** @param now いまの時刻。テストで進めるために受け取る */
export function createApp(now: () => number = Date.now) {
  const app = new Hono<AppEnv>();

  app.use(apiHeaders);
  app.use('/api/*', sameOriginJson, limitBody);

  app.get('/api/health', (c) =>
    c.json<HealthResponse>(
      healthResponseSchema.parse({
        status: 'ok',
        environment: c.env.APP_ENV,
        version: c.env.APP_VERSION,
      }),
    ),
  );

  // ポートに実装をつなぐ
  const wire = defineMiddleware<AppEnv>(async (c, next) => {
    // できていない機能のスイッチ (docs/release.md)。切のときは、API がないのと同じにする
    if (c.env.IDENTITY_ENABLED !== 'true') return c.notFound();
    const { DB, APP_ENV, RESEND_API_KEY, EMAIL_SENDER } = c.env;
    c.set('identity', {
      allowlist: readAllowlist(c.env),
      protector: emailProtector(readEmailKeys(c.env)),
      mailer:
        APP_ENV === 'local'
          ? localMailer()
          : resendMailer({ apiKey: RESEND_API_KEY, sender: EMAIL_SENDER }),
      emailCodes: emailCodeStore(DB, readEmailLimits(c.env)),
      accounts: accountStore(DB),
      devices: deviceStore(DB),
      sessions: sessionStore(DB),
      challenges: challengeStore(DB),
      now,
    });
    c.set('vaults', vaultStore(DB));
    c.set('reportMailFailure', logMailFailure);
    c.set('session', await authenticate(c.var.identity, sessionToken(c)));
    return next();
  });

  // だれでも行を書ける API は、少なめにする
  for (const path of ['/api/identity/email-codes', '/api/identity/device-status/challenges']) {
    app.use(path, limitRate('ANONYMOUS_WRITE_LIMITER'));
  }
  for (const path of ['/api/identity/*', '/api/vault/*', '/api/registration']) {
    app.use(path, limitRate('API_LIMITER'), wire);
  }
  app.route('/api/identity', identityRoutes());
  app.route('/api/vault', vaultRoutes());
  app.post('/api/registration', register);

  app.notFound((c) => c.json<ErrorResponse>({ error: 'not_found' }, 404));

  // 例外には利用者の入力が入りうるので、中身は応答にもログにも出さない
  app.onError((_error, c) => {
    logUnhandledError();
    return c.json<ErrorResponse>({ error: 'internal_error' }, 500);
  });

  return app;
}
