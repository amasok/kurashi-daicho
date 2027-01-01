import type { KeyPairResponse } from '@torisetsu/contract/household';
import {
  type AccountResponse,
  type ChallengeResponse,
  type DeviceStatusResponse,
  deviceStatusRequestSchema,
  emptyRequestSchema,
  endOtherSessionsRequestSchema,
  type RecoveryKeyWrapResponse,
  removeDeviceRequestSchema,
  replaceRecoveryKeyRequestSchema,
  requestEmailCodeRequestSchema,
  type RequestEmailCodeResponse,
  type SecurityResponse,
  type SessionResponse,
  unlockWithAuthKeyRequestSchema,
  unlockWithDeviceRequestSchema,
  verifyEmailCodeRequestSchema,
  withdrawRequestSchema,
} from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { type Context, Hono } from 'hono';
import { operatorSession } from '../application/allowed-people.ts';
import { requestEmailCode, verifyEmailCode } from '../application/email-code.ts';
import {
  endOtherSessions,
  removeDevice,
  replaceRecoveryKey,
  withdraw,
} from '../application/key-change.ts';
import { hasState, logOut } from '../application/session.ts';
import { accountStanding } from '../application/standing.ts';
import {
  deviceStatus,
  issueDeviceStatusChallenge,
  issueUnlockChallenge,
  type Unlocked,
  unlockWithAuthKey,
  unlockWithDevice,
} from '../application/unlock.ts';
import { afterResponse } from './after-response.ts';
import {
  clearEmailCodeCookie,
  clearSessionCookie,
  emailCodeCookie,
  respondWithIssued,
  sessionToken,
  setEmailCodeCookie,
  toResponse,
} from './cookies.ts';
import {
  alarmAfterResponse,
  fail,
  type IdentityEnv,
  refuseForToday,
  refuseSession,
  respondToChange,
  respondToLimitedChange,
  sendAfterResponse,
} from './env.ts';
import { readJson } from './json.ts';
import { emailChangeRoutes } from './email-change-routes.ts';
import { passkeyRoutes } from './passkey-routes.ts';
import { peopleRoutes } from './people-routes.ts';
import { resetRoutes } from './reset-routes.ts';
import { waitlistRoutes } from './waitlist-routes.ts';

/** `/api/identity` の下に置く */
export function identityRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.post(IDENTITY_ROUTES.requestEmailCode.path, async (c) => {
    const body = await readJson(c, requestEmailCodeRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (email === undefined) return fail(c, 400, 'invalid_request');

    const requested = await requestEmailCode(c.var.identity, email, emailCodeCookie(c));
    if (!requested) return refuseForToday(c);
    c.executionCtx.waitUntil(afterResponse(requested.deliver).catch(c.var.reportMailFailure));
    setEmailCodeCookie(c, requested.cookie);
    return c.json<RequestEmailCodeResponse>({ requestId: requested.requestId }, 202);
  });

  routes.post(IDENTITY_ROUTES.verifyEmailCode.path, async (c) => {
    const body = await readJson(c, verifyEmailCodeRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');

    const issued = await verifyEmailCode(
      c.var.identity,
      { ...body, cookie: emailCodeCookie(c) },
      sessionToken(c),
      alarmAfterResponse(c),
    );
    if (!issued) return fail(c, 400, 'code_rejected');
    clearEmailCodeCookie(c);
    return respondWithIssued(c, issued);
  });

  routes.get(IDENTITY_ROUTES.session.path, (c) => {
    const { session } = c.var;
    return session ? c.json<SessionResponse>(toResponse(session)) : refuseSession(c);
  });

  // 鍵を開いた本人にだけ見せる。コードだけで入った人には返さない
  routes.get(IDENTITY_ROUTES.account.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const found = await identity.accounts.findEmail(session.accountId);
    if (!found) return fail(c, 404, 'not_found');
    const email = await identity.protector.decrypt(found, session.accountId);
    // 前の版の画面は知らない項目を読めないので、頼まれたときだけ、運営者にだけ付ける
    const operator =
      c.req.query('with') === 'operator' &&
      (await operatorSession(identity, session)) !== undefined;
    return c.json<AccountResponse>({ email, ...(operator && { operator }) });
  });

  routes.post(IDENTITY_ROUTES.logOut.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    await logOut(c.var.identity, sessionToken(c));
    clearSessionCookie(c);
    return c.body(null, 204);
  });

  routes.get(IDENTITY_ROUTES.recoveryKey.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending', 'open')) return refuseSession(c);
    const found = await identity.accounts.findRecoveryKeyWrap(session.accountId);
    if (!found) return fail(c, 404, 'not_found');
    const { version, wrap } = found;
    return c.json<RecoveryKeyWrapResponse>({ version, wrap });
  });

  // 共有の保管庫の鍵を受け渡しする鍵の組。作るのは、保管庫を作るときか申し込むとき (/api/shared)
  routes.get(IDENTITY_ROUTES.keyPair.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const keyPair = (await identity.keyPairs.find(session.accountId)) ?? null;
    return c.json<KeyPairResponse>({ keyPair });
  });

  routes.post(IDENTITY_ROUTES.replaceRecoveryKey.path, async (c) => {
    const body = await readJson(c, replaceRecoveryKeyRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToLimitedChange(c, await replaceRecoveryKey(identity, session, body));
  });

  // 鍵を開いた本人にだけ見せる
  routes.get(IDENTITY_ROUTES.security.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const { accountId } = session;
    const [recoveryKey, devices] = await Promise.all([
      identity.accounts.findRecoveryKeyWrap(accountId),
      identity.devices.list(accountId, identity.now()),
    ]);
    if (!recoveryKey) return fail(c, 404, 'not_found');
    const { createdAt } = recoveryKey;
    return c.json<SecurityResponse>({ recoveryKey: { createdAt }, devices });
  });

  routes.post(IDENTITY_ROUTES.removeDevice.path, async (c) => {
    const body = await readJson(c, removeDeviceRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToChange(c, await removeDevice(identity, session, body));
  });

  routes.post(IDENTITY_ROUTES.endOtherSessions.path, async (c) => {
    const body = await readJson(c, endOtherSessionsRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToLimitedChange(c, await endOtherSessions(identity, session, body));
  });

  routes.post(IDENTITY_ROUTES.unlockChallenge.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    const challenge = await issueUnlockChallenge(identity, session);
    return challenge === undefined ? refuseForToday(c) : c.json<ChallengeResponse>({ challenge });
  });

  routes.post(IDENTITY_ROUTES.unlockWithDevice.path, async (c) => {
    const body = await readJson(c, unlockWithDeviceRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    const unlocked = await unlockWithDevice(identity, session, body);
    return respondToUnlock(c, unlocked);
  });

  routes.post(IDENTITY_ROUTES.unlockWithAuthKey.path, async (c) => {
    const body = await readJson(c, unlockWithAuthKeyRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending')) return refuseSession(c);
    const unlocked = await unlockWithAuthKey(identity, session, body);
    return respondToUnlock(c, unlocked);
  });

  routes.post(IDENTITY_ROUTES.deviceStatusChallenge.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    const challenge = await issueDeviceStatusChallenge(c.var.identity);
    return challenge === undefined ? refuseForToday(c) : c.json<ChallengeResponse>({ challenge });
  });

  routes.post(IDENTITY_ROUTES.deviceStatus.path, async (c) => {
    const body = await readJson(c, deviceStatusRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity } = c.var;
    const status = await deviceStatus(identity, body);
    if (!status) return fail(c, 403, 'proof_rejected');
    const standing =
      body.withStanding && status === 'active'
        ? await accountStanding(identity, body.accountId)
        : undefined;
    return c.json<DeviceStatusResponse>({ status, ...(standing && { standing }) });
  });

  routes.post(IDENTITY_ROUTES.withdraw.path, async (c) => {
    const body = await readJson(c, withdrawRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const notice = await withdraw(identity, session, body);
    // セッションは、もうすべて消えている
    if (notice) clearSessionCookie(c);
    return respondToChange(c, notice);
  });

  routes.route('/', emailChangeRoutes());
  routes.route('/', passkeyRoutes());
  routes.route('/', peopleRoutes());
  routes.route('/', waitlistRoutes());
  routes.route('/', resetRoutes());

  return routes;
}

function respondToUnlock(c: Context<IdentityEnv>, unlocked: Unlocked | undefined) {
  if (!unlocked) return fail(c, 403, 'proof_rejected');
  sendAfterResponse(c, unlocked.notices);
  return respondWithIssued(c, unlocked.issued);
}
