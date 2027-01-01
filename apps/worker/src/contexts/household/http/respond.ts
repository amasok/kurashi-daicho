import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import { hasState, type Notice, type OpenSession, type Session } from '../../identity/index.ts';
import type { HouseholdDependencies, Outcome, Refusal } from '../application/ports.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface HouseholdVariables {
  household: HouseholdDependencies;
  /** 書き終えた知らせのメールを、応答の後に送る */
  announce: (notice: Notice) => void;
  session: Session | undefined;
}

export interface HouseholdEnv {
  Variables: HouseholdVariables & { opened: OpenSession };
}

const REFUSALS = {
  unauthenticated: [401, 'unauthenticated'],
  'read-only': [403, 'forbidden'],
  'proof-rejected': [403, 'proof_rejected'],
  'not-found': [404, 'not_found'],
  'not-allowed': [403, 'forbidden'],
  'id-taken': [400, 'invalid_request'],
  'already-in-household': [409, 'already_in_household'],
  'too-many-households': [409, 'household_limit_reached'],
  'too-many-owned': [409, 'owned_household_limit_reached'],
  'key-pair-changed': [409, 'key_pair_changed'],
  'vault-key-changed': [409, 'vault_key_changed'],
  'invite-taken': [409, 'invite_taken'],
  'too-many-invites': [409, 'invite_limit_reached'],
  'household-full': [409, 'household_full'],
  'household-changed': [409, 'household_changed'],
  'household-has-members': [409, 'household_has_members'],
  'household-not-empty': [409, 'household_not_empty'],
  'daily-limit': [429, 'daily_limit_reached'],
} as const satisfies Record<Refusal, readonly [number, ErrorResponse['error']]>;

export function refuse(c: Context<HouseholdEnv>, refusal: Refusal) {
  const [status, error] = REFUSALS[refusal];
  return c.json<ErrorResponse>({ error }, status);
}

export const invalid = (c: Context<HouseholdEnv>) =>
  c.json<ErrorResponse>({ error: 'invalid_request' }, 400);

export const respond = (c: Context<HouseholdEnv>, outcome: Outcome) =>
  outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);

/** できていない機能のスイッチ (docs/release.md)。切のときは、使えない招待や、API がないのと同じにする */
export const whenEnabled: MiddlewareHandler<HouseholdEnv> = (c, next) =>
  c.var.household.enabled ? next() : Promise.resolve(refuse(c, 'not-found'));

/** どの要求にも、開いたセッションが要る */
export const requireOpen: MiddlewareHandler<HouseholdEnv> = async (c, next) => {
  const { session } = c.var;
  if (!session) return refuse(c, 'unauthenticated');
  if (!hasState(session, 'open')) return refuse(c, 'read-only');
  c.set('opened', session);
  return next();
};

/** 要求の本文を確かめて読む。形が違えば undefined で、どこが違うかは持たない */
export async function readJson<Schema extends z.ZodType>(
  c: Context<HouseholdEnv>,
  schema: Schema,
): Promise<z.output<Schema> | undefined> {
  try {
    return schema.safeParse(JSON.parse(await c.req.text())).data;
  } catch {
    return undefined;
  }
}
