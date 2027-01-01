import { idSchema } from '@torisetsu/contract/encoding';
import {
  chooseSuccessorRequestSchema,
  completeTakeoverRequestSchema,
  requestTakeoverRequestSchema,
} from '@torisetsu/contract/household';
import { SHARED_ROUTES } from '@torisetsu/contract/routes';
import { type Context, Hono } from 'hono';
import type { TakeoverOutcome } from '../application/ports.ts';
import { prove } from '../application/prove.ts';
import { type HouseholdEnv, invalid, readJson, refuse, respond, whenEnabled } from './respond.ts';

/** オーナーの引き継ぎ (docs/takeover.md)。スイッチを切っていても、選んだことの取り消しだけはできる */
export function takeoverRoutes() {
  const routes = new Hono<HouseholdEnv>();

  routes.put(SHARED_ROUTES.chooseSuccessor.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, chooseSuccessorRequestSchema);
    if (!body) return invalid(c);
    if (body.accountId !== null && !household.enabled) return refuse(c, 'not-found');
    const proven = await prove(household, opened, body.authKey);
    return respond(c, await household.takeovers.choose(vaultId, body, proven));
  });

  routes.post(SHARED_ROUTES.requestTakeover.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, requestTakeoverRequestSchema);
    if (!body) return invalid(c);
    const proven = await prove(household, opened, body.authKey);
    return respondAndTell(c, await household.takeovers.request(vaultId, body, proven));
  });

  routes.post(SHARED_ROUTES.completeTakeover.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, completeTakeoverRequestSchema);
    if (!body) return invalid(c);
    const proven = await prove(household, opened, body.authKey);
    return respondAndTell(c, await household.takeovers.complete(vaultId, body, proven));
  });

  return routes;
}

function respondAndTell(c: Context<HouseholdEnv>, { outcome, notice }: TakeoverOutcome) {
  if (notice) c.var.announce(notice);
  return respond(c, outcome);
}
