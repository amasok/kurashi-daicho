import {
  IDENTITY_ROUTES,
  REGISTRATION_ROUTES,
  ROOTS,
  SHARED_ROUTES,
  SYSTEM_ROUTES,
} from '@torisetsu/contract/routes';
import {
  type ErrorResponse,
  type HealthResponse,
  healthResponseSchema,
} from '@torisetsu/contract/system';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { mcpRoutes, type McpVariables } from '../contexts/agent/http/mcp-routes.ts';
import { agentRoutes, type AgentVariables } from '../contexts/agent/http/routes.ts';
import { sendNotice } from '../contexts/identity/application/notice.ts';
import { authenticate } from '../contexts/identity/application/session.ts';
import { afterResponse } from '../contexts/identity/http/after-response.ts';
import { sessionToken } from '../contexts/identity/http/cookies.ts';
import { type IdentityVariables, sendAfterResponse } from '../contexts/identity/http/env.ts';
import { type HouseholdVariables, sharedRoutes } from '../contexts/household/http/routes.ts';
import { singleHouseholdRoutes } from '../contexts/household/http/single-routes.ts';
import { identityRoutes } from '../contexts/identity/http/routes.ts';
import { libraryRoutes, type LibraryVariables } from '../contexts/library/http/routes.ts';
import { ratesRoutes, type RatesVariables } from '../contexts/rates/http/routes.ts';
import { rateStore } from '../contexts/rates/infrastructure/rate-store.ts';
import { reminderRoutes, type ReminderVariables } from '../contexts/reminder/http/routes.ts';
import { type VaultVariables, vaultRoutes } from '../contexts/vault/http/routes.ts';
import { vaultStore } from '../contexts/vault/infrastructure/vault-store.ts';
import { apiHeaders } from './api-headers.ts';
import { agentDependencies } from './dependencies/agent.ts';
import { householdDependencies } from './dependencies/household.ts';
import { identityDependencies } from './dependencies/identity.ts';
import { libraryDependencies } from './dependencies/library.ts';
import { mcpDependencies } from './dependencies/mcp.ts';
import { reminderDependencies } from './dependencies/reminder.ts';
import { limitBody, limitMcpBody, limitRate, noForeignOrigin, sameOriginJson } from './guards.ts';
import { logMailFailure, logUnhandledError } from './log.ts';
import { placeOf } from './place.ts';
import { confirmReset, register } from './registration.ts';

interface AppEnv {
  Bindings: Env;
  Variables: IdentityVariables &
    VaultVariables &
    LibraryVariables &
    AgentVariables &
    McpVariables &
    HouseholdVariables &
    ReminderVariables &
    RatesVariables;
}

/**
 * @param now いまの時刻。テストで進めるために受け取る
 * @param reportError 例外があったことだけを知らせる
 */
export function createApp(now: () => number = Date.now, reportError = logUnhandledError) {
  const app = new Hono<AppEnv>();

  app.use(apiHeaders);
  app.use('/api/*', sameOriginJson, limitBody);

  app.get(SYSTEM_ROUTES.health.pattern, (c) =>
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
    c.set('identity', identityDependencies(c.env, now));
    c.set('vaults', vaultStore(c.env.DB));
    c.set('reportMailFailure', logMailFailure);
    const { session, notice } = await authenticate(c.var.identity, sessionToken(c));
    c.set('session', session);
    if (notice) sendAfterResponse(c, [notice]);
    return next();
  });

  const wireLibrary = defineMiddleware<AppEnv>(async (c, next) => {
    if (c.env.LIBRARY_ENABLED !== 'true') return c.notFound();
    c.set('library', libraryDependencies(c.env, now));
    return next();
  });

  // 新しく作るのだけを、スイッチで止める。つないだ後に切っても、止められるようにするため
  const wireAgent = defineMiddleware<AppEnv>(async (c, next) => {
    c.set('agent', agentDependencies(c.env, now));
    c.set('announce', (notice) => {
      sendAfterResponse(c, [notice]);
    });
    return next();
  });

  // 新しく作る・招く・参加するのだけを、`HOUSEHOLD_ENABLED` で止める。入っている人は、切った後も見られる。
  // `LIBRARY_ENABLED` を切ると、すべて止める。D1 を前の時点に戻した後、確かめ直しの印を付けるまでの間に、
  // 戻った人へ鍵を渡さないため
  const wireHousehold = defineMiddleware<AppEnv>(async (c, next) => {
    if (c.env.LIBRARY_ENABLED !== 'true') return c.notFound();
    c.set('household', householdDependencies(c.env, now));
    c.set('announce', (notice) => {
      sendAfterResponse(c, [notice]);
    });
    return next();
  });

  // 書くことと送ることだけを、スイッチで止める。切った後も、宛先は消せる
  const wireReminder = defineMiddleware<AppEnv>(async (c, next) => {
    c.set('reminder', reminderDependencies(c.env, now));
    return next();
  });

  const wireRates = defineMiddleware<AppEnv>(async (c, next) => {
    c.set('rates', rateStore(c.env.DB));
    return next();
  });

  // 画面の API とは別の入口。Cookie を見る `wire` を通さないので、ログインしている人の要求にはならない
  const wireMcp = defineMiddleware<AppEnv>(async (c, next) => {
    const { IDENTITY_ENABLED, LIBRARY_ENABLED, AGENT_ENABLED, APP_VERSION } = c.env;
    const switches = [IDENTITY_ENABLED, LIBRARY_ENABLED, AGENT_ENABLED];
    if (switches.some((value) => value !== 'true')) return c.notFound();
    const later = (task: () => Promise<void>, report = reportError) => {
      c.executionCtx.waitUntil(afterResponse(task).catch(report));
    };
    c.set('mcp', {
      ...mcpDependencies(c.env, now, placeOf(c.req.raw, c.env.APP_ENV)),
      ...{ version: APP_VERSION, reportError },
      later: (task) => {
        later(task);
      },
      announce: (notice) => {
        later(() => sendNotice(identityDependencies(c.env, now), notice), logMailFailure);
      },
    });
    return next();
  });

  // だれでも行を書ける API は、少なめにする。アプリ全体の 1 日の数は、AnonymousWrites が数える
  for (const path of [
    IDENTITY_ROUTES.requestEmailCode.pattern,
    IDENTITY_ROUTES.requestEmailChangeCode.pattern,
    IDENTITY_ROUTES.deviceStatusChallenge.pattern,
    IDENTITY_ROUTES.passkeyLoginChallenge.pattern,
    // 招待のリンクを持つ人なら、だれでも書ける。1 日の数は、共有の保管庫の操作の重さで数える
    SHARED_ROUTES.requestToJoin.pattern,
  ]) {
    app.use(path, limitRate('ANONYMOUS_WRITE_LIMITER'));
  }
  // 開いているかを聞くだけなら、数えない
  app.post(IDENTITY_ROUTES.joinWaitlist.pattern, limitRate('ANONYMOUS_WRITE_LIMITER'));
  for (const path of [
    `${ROOTS.identity}/*`,
    `${ROOTS.vault}/*`,
    REGISTRATION_ROUTES.register.pattern,
    REGISTRATION_ROUTES.confirmReset.pattern,
  ]) {
    app.use(path, limitRate('API_LIMITER'), wire);
  }
  app.use(`${ROOTS.agent}/*`, limitRate('API_LIMITER'), wire, wireAgent);
  app.use(`${ROOTS.library}/*`, limitRate('LIBRARY_LIMITER'), wireLibrary, wire);
  // 受け取るたびに呼ばれるので、同じ回線で分け合う 1 分 60 回のほうは使わない
  for (const path of [`${ROOTS.shared}/*`, `${ROOTS.household}/*`]) {
    app.use(path, limitRate('LIBRARY_LIMITER'), wire, wireHousehold);
  }
  app.use(`${ROOTS.reminder}/*`, limitRate('LIBRARY_LIMITER'), wire, wireReminder);
  // だれのものでもない値だが、ログインした人だけに返す。レートを取ることと同じ `LIBRARY_ENABLED` に従う
  app.use(ROOTS.rates, limitRate('LIBRARY_LIMITER'), wireLibrary, wire, wireRates);
  app.use('/mcp', limitRate('AGENT_LIMITER'), wireMcp, noForeignOrigin, limitMcpBody);
  app.route('/mcp', mcpRoutes());
  app.route(ROOTS.identity, identityRoutes());
  app.route(ROOTS.vault, vaultRoutes());
  app.route(ROOTS.library, libraryRoutes());
  app.route(ROOTS.agent, agentRoutes());
  app.route(ROOTS.shared, sharedRoutes());
  app.route(ROOTS.household, singleHouseholdRoutes());
  app.route(ROOTS.reminder, reminderRoutes());
  app.route(ROOTS.rates, ratesRoutes());
  app.post(REGISTRATION_ROUTES.register.pattern, register);
  app.post(REGISTRATION_ROUTES.confirmReset.pattern, confirmReset);

  app.notFound((c) => c.json<ErrorResponse>({ error: 'not_found' }, 404));

  // 例外には利用者の入力が入りうるので、中身は応答にもログにも出さない
  app.onError((_error, c) => {
    reportError();
    return c.json<ErrorResponse>({ error: 'internal_error' }, 500);
  });

  return app;
}
