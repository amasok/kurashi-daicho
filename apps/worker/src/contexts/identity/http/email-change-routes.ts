import {
  changeEmailRequestSchema,
  requestEmailChangeCodeRequestSchema,
  type RequestEmailCodeResponse,
  verifyEmailChangeCodeRequestSchema,
} from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { type Context, Hono } from 'hono';
import {
  changeEmail,
  checkEmailChange,
  type EmailChangeRefusal,
  requestEmailChange,
} from '../application/email-change.ts';
import { hasState } from '../application/session.ts';
import { afterResponse } from './after-response.ts';
import {
  alarmAfterResponse,
  fail,
  type IdentityEnv,
  refuseForToday,
  refuseSession,
  respondToChange,
} from './env.ts';
import { readJson } from './json.ts';

/** `/api/identity/email-change` の下に置く */
export function emailChangeRoutes() {
  const routes = new Hono<IdentityEnv>();

  // 許可リストにあるか、もう使われているかで、応答を変えない
  routes.post(IDENTITY_ROUTES.requestEmailChangeCode.path, async (c) => {
    const body = await readJson(c, requestEmailChangeCodeRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (email === undefined) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const requested = await requestEmailChange(identity, session, email);
    if (requested === 'limited') return refuseForToday(c);
    if (!requested) return fail(c, 404, 'not_found');
    c.executionCtx.waitUntil(afterResponse(requested.deliver).catch(c.var.reportMailFailure));
    return c.json<RequestEmailCodeResponse>({ requestId: requested.requestId }, 202);
  });

  routes.post(IDENTITY_ROUTES.verifyEmailChangeCode.path, async (c) => {
    const body = await readJson(c, verifyEmailChangeCodeRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const refusal = await checkEmailChange(identity, session, body, alarmAfterResponse(c));
    return refusal ? refuse(c, refusal) : c.body(null, 204);
  });

  routes.post(IDENTITY_ROUTES.changeEmail.path, async (c) => {
    const body = await readJson(c, changeEmailRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (!body || email === undefined) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const changed = await changeEmail(identity, session, { ...body, email }, alarmAfterResponse(c));
    return typeof changed === 'string' ? refuse(c, changed) : respondToChange(c, changed);
  });

  return routes;
}

function refuse(c: Context<IdentityEnv>, refusal: EmailChangeRefusal) {
  switch (refusal) {
    case 'code-rejected':
      return fail(c, 400, 'code_rejected');
    case 'taken':
      return fail(c, 409, 'already_registered');
    case 'proof-rejected':
      return fail(c, 403, 'proof_rejected');
  }
}
