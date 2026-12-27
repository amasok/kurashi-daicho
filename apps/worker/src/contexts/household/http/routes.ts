import { idSchema } from '@torisetsu/contract/encoding';
import {
  approveRequestSchema,
  cancelInviteRequestSchema,
  createHouseholdRequestSchema,
  createInviteRequestSchema,
  getHouseholdQuerySchema,
  type HouseholdResponse,
  openInviteRequestSchema,
  type OpenInviteResponse,
  requestToJoinRequestSchema,
  rewrapRequestSchema,
} from '@torisetsu/contract/household';
import type { ErrorResponse } from '@torisetsu/contract/system';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import { hasState, type OpenSession, type Session } from '../../identity/index.ts';
import type { HouseholdDependencies, Outcome, Refusal } from '../application/ports.ts';
import { prove } from '../application/prove.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface HouseholdVariables {
  household: HouseholdDependencies;
  session: Session | undefined;
}

interface HouseholdEnv {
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
  'key-pair-changed': [409, 'key_pair_changed'],
  'vault-key-changed': [409, 'vault_key_changed'],
  'invite-taken': [409, 'invite_taken'],
  'too-many-invites': [409, 'invite_limit_reached'],
  'household-full': [409, 'household_full'],
  'household-changed': [409, 'household_changed'],
  'daily-limit': [429, 'daily_limit_reached'],
} as const satisfies Record<Refusal, readonly [number, ErrorResponse['error']]>;

function refuse(c: Context<HouseholdEnv>, refusal: Refusal) {
  const [status, error] = REFUSALS[refusal];
  return c.json<ErrorResponse>({ error }, status);
}

const invalid = (c: Context<HouseholdEnv>) =>
  c.json<ErrorResponse>({ error: 'invalid_request' }, 400);

const respond = (c: Context<HouseholdEnv>, outcome: Outcome) =>
  outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);

/** できていない機能のスイッチ (docs/release.md)。切のときは、使えない招待や、API がないのと同じにする */
const whenEnabled: MiddlewareHandler<HouseholdEnv> = (c, next) =>
  c.var.household.enabled ? next() : Promise.resolve(refuse(c, 'not-found'));

/** `/api/household` の下に置く。どれも、開いたセッションが要る */
export function householdRoutes() {
  const routes = new Hono<HouseholdEnv>();

  routes.use(async (c, next) => {
    const { session } = c.var;
    if (!session) return refuse(c, 'unauthenticated');
    if (!hasState(session, 'open')) return refuse(c, 'read-only');
    c.set('opened', session);
    return next();
  });

  routes.get('/', async (c) => {
    const { household, opened } = c.var;
    const query = getHouseholdQuerySchema.safeParse(c.req.query()).data;
    if (!query) return invalid(c);
    const found = await household.households.find(opened, query.since, household.now());
    if ('refusal' in found) return refuse(c, found.refusal);
    const { household: own } = found;
    return c.json<HouseholdResponse>({
      enabled: household.enabled,
      household: own && {
        ...own,
        members: [...own.members],
        invites: [...own.invites],
        events: [...own.events],
      },
    });
  });

  routes.post('/', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, createHouseholdRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...made } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.households.create(made, proven));
  });

  // 認められた後のことなので、スイッチを切っていてもできる
  routes.put('/wrap', async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, rewrapRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...rewrap } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.households.rewrap(rewrap, proven));
  });

  routes.post('/invites', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, createInviteRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...invite } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.create(invite, proven));
  });

  // 探すための値は、招待の秘密の代わりになるので、URL に入れない
  routes.post('/invites/open', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, openInviteRequestSchema);
    if (!body) return invalid(c);
    const found = await household.invites.open(opened, body.lookup, household.now());
    if ('refusal' in found) return refuse(c, found.refusal);
    return c.json<OpenInviteResponse>(found.invite);
  });

  // 取り消すのと、申し込みを断るのは同じ。急いで止められるように、証しもスイッチも求めない
  routes.delete('/invites/:invite', async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    if (!(await readJson(c, cancelInviteRequestSchema))) return invalid(c);
    return respond(c, await household.invites.cancel(opened, inviteId, household.now()));
  });

  routes.post('/invites/:invite/request', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, requestToJoinRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...request } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.request({ ...request, inviteId }, proven));
  });

  routes.post('/invites/:invite/approve', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, approveRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...approval } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.approve({ ...approval, inviteId }, proven));
  });

  return routes;
}

/** 要求の本文を確かめて読む。形が違えば undefined で、どこが違うかは持たない */
async function readJson<Schema extends z.ZodType>(
  c: Context<HouseholdEnv>,
  schema: Schema,
): Promise<z.output<Schema> | undefined> {
  try {
    return schema.safeParse(JSON.parse(await c.req.text())).data;
  } catch {
    return undefined;
  }
}
