import { registerRequestSchema } from '@torisetsu/contract/identity';
import { drizzle } from 'drizzle-orm/d1';
import type { Context } from 'hono';
import {
  type PreparedRegistration,
  prepareRegistration,
  resumeRegistration,
} from '../contexts/identity/application/register.ts';
import { hasState } from '../contexts/identity/application/session.ts';
import { respondWithIssued } from '../contexts/identity/http/cookies.ts';
import { fail, type IdentityVariables, refuseSession } from '../contexts/identity/http/env.ts';
import { readJson } from '../contexts/identity/http/json.ts';
import { registrationStatements } from '../contexts/identity/infrastructure/account-store.ts';
import type { NewPersonalVault } from '../contexts/vault/application/ports.ts';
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
    await write(c.env.DB, registration, {
      ...body.vault,
      ownerId: registration.accountId,
      createdAt: registration.createdAt,
    });
  } catch (error) {
    // 登録済みで一意制約に当たったのか、ほかの失敗なのかは、読み直して見分ける
    const result = await resumeRegistration(identity, registration);
    if (result === 'already-registered') return fail(c, 409, 'already_registered');
    if (result === 'not-registered') throw error;
  }
  return respondWithIssued(c, registration.issued);
}

async function write(d1: D1Database, registration: PreparedRegistration, vault: NewPersonalVault) {
  const [first, ...rest] = registrationStatements(d1, registration);
  await drizzle(d1).batch([first, ...rest, ...personalVaultStatements(d1, vault)]);
}
