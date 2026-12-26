import {
  confirmResetRequestSchema,
  type RegisterRequest,
  registerRequestSchema,
} from '@torisetsu/contract/identity';
import { drizzle } from 'drizzle-orm/d1';
import type { Context } from 'hono';
import {
  type PreparedRegistration,
  prepareRegistration,
  resumeRegistration,
} from '../contexts/identity/application/register.ts';
import { prepareReset, resetStatus } from '../contexts/identity/application/reset.ts';
import { hasState } from '../contexts/identity/application/session.ts';
import { respondWithIssued } from '../contexts/identity/http/cookies.ts';
import {
  fail,
  type IdentityVariables,
  refuseSession,
  sendAfterResponse,
} from '../contexts/identity/http/env.ts';
import { readJson } from '../contexts/identity/http/json.ts';
import {
  registrationStatements,
  resetStatements,
} from '../contexts/identity/infrastructure/account-store.ts';
import { personalVaultStatements } from '../contexts/vault/infrastructure/vault-store.ts';

/**
 * 登録。identity のアカウントと vault の保管庫を、両方書くか、両方書かないかにするため、
 * 2 つのコンテキストの文をここで 1 つの batch にする。
 */
export async function register(c: Context<{ Bindings: Env; Variables: IdentityVariables }>) {
  const body = await readJson(c, registerRequestSchema);
  if (!body) return fail(c, 400, 'invalid_request');
  const { identity, session } = c.var;
  if (!hasState(session, 'registration')) return refuseSession(c);
  const registration = await prepareRegistration(identity, session, body);
  if (!registration) return fail(c, 403, 'forbidden');

  try {
    await write(c.env.DB, registrationStatements(c.env.DB, registration), registration, body.vault);
  } catch (error) {
    // 登録済みで一意制約に当たったのか、ほかの失敗なのかは、読み直して見分ける
    const result = await resumeRegistration(identity, registration);
    if (result === 'already-registered') return fail(c, 409, 'already_registered');
    if (result === 'not-registered') throw error;
  }
  return respondWithIssued(c, registration.issued);
}

/** 作り直しの確定。前のアカウントの切り離しと新しいアカウントの登録を、1 つの batch で書く */
export async function confirmReset(c: Context<{ Bindings: Env; Variables: IdentityVariables }>) {
  const body = await readJson(c, confirmResetRequestSchema);
  if (!body) return fail(c, 400, 'invalid_request');
  const { identity, session } = c.var;
  if (!hasState(session, 'key-pending')) return refuseSession(c);
  const prepared = await prepareReset(identity, session, body);
  if (!prepared) return fail(c, 403, 'reset_refused');
  const { registration, notice } = prepared;

  try {
    await write(c.env.DB, resetStatements(c.env.DB, prepared), registration, body.vault);
  } catch (error) {
    // 前に送った分で済んでいたのか、断られたのか、ほかの失敗なのかを、読み直して見分ける
    const result = await resumeRegistration(identity, registration);
    if (result === 'resumed') return respondWithIssued(c, registration.issued);
    const { phase } = await resetStatus(identity, session);
    if (result === 'not-registered' || phase === 'confirmable') throw error;
    // ほかの端末が、先に別の鍵で確定していた
    if (phase === 'not-applicable') return fail(c, 409, 'already_registered');
    return fail(c, 403, 'reset_refused');
  }
  sendAfterResponse(c, [notice]);
  return respondWithIssued(c, registration.issued);
}

async function write(
  d1: D1Database,
  [first, ...rest]: ReturnType<typeof registrationStatements>,
  { accountId: ownerId, createdAt }: PreparedRegistration,
  vault: RegisterRequest['vault'],
) {
  const vaultStatements = personalVaultStatements(d1, { ...vault, ownerId, createdAt });
  await drizzle(d1).batch([first, ...rest, ...vaultStatements]);
}
