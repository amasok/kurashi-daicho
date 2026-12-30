import {
  type AccountStandingResponse,
  emptyRequestSchema,
  type OpenableAccountsResponse,
  type ResetResponse,
  restoreAccountRequestSchema,
  type RestoreStatusResponse,
  selectAccountRequestSchema,
  type SessionResponse,
} from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { Hono } from 'hono';
import { restoreAccount } from '../application/key-change.ts';
import { requestReset, resetStatus } from '../application/reset.ts';
import { hasState } from '../application/session.ts';
import {
  accountStanding,
  openableAccounts,
  restoreNeedsEmailCode,
  selectAccount,
} from '../application/standing.ts';
import { toResponse } from './cookies.ts';
import { fail, type IdentityEnv, refuseSession, respondToChange } from './env.ts';
import { readJson } from './json.ts';

/** 作り直しの申し込みと、切り離したアカウント。確定は app/registration.ts */
export function resetRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.get(IDENTITY_ROUTES.resetStatus.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    return c.json<ResetResponse>(await resetStatus(identity, session));
  });

  routes.post(IDENTITY_ROUTES.requestReset.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    return respondToChange(c, await requestReset(identity, session), 'reset_refused');
  });

  // コードだけで入った人にも返す。鍵は開けず、分かるのは切り離したものがあることと日付だけ
  routes.get(IDENTITY_ROUTES.accounts.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    return c.json<OpenableAccountsResponse>({
      accounts: await openableAccounts(identity, session),
    });
  });

  routes.post(IDENTITY_ROUTES.selectAccount.path, async (c) => {
    const body = await readJson(c, selectAccountRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    const selected = await selectAccount(identity, session, body.accountId);
    return selected ? c.json<SessionResponse>(toResponse(selected)) : fail(c, 403, 'forbidden');
  });

  // 鍵を開いた本人にだけ見せる
  routes.get(IDENTITY_ROUTES.standing.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const standing = await accountStanding(identity, session.accountId);
    return standing ? c.json<AccountStandingResponse>(standing) : fail(c, 404, 'not_found');
  });

  // 鍵を開いてもらう前に、入り直しが要るかを画面が確かめる
  routes.get(IDENTITY_ROUTES.restoreStatus.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return c.json<RestoreStatusResponse>({
      emailCodeRequired: await restoreNeedsEmailCode(identity, session),
    });
  });

  routes.post(IDENTITY_ROUTES.restoreAccount.path, async (c) => {
    const body = await readJson(c, restoreAccountRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToChange(c, await restoreAccount(identity, session, body));
  });

  return routes;
}
