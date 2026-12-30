import { idSchema } from '@torisetsu/contract/encoding';
import {
  acceptHandoverRequestSchema,
  cancelHandoverRequestSchema,
  completeHandoverRequestSchema,
  requestHandoverRequestSchema,
} from '@torisetsu/contract/household';
import { SHARED_ROUTES } from '@torisetsu/contract/routes';
import { Hono } from 'hono';
import { prove } from '../application/prove.ts';
import { type HouseholdEnv, invalid, readJson, refuse, respond, whenEnabled } from './respond.ts';

/**
 * `/api/shared/:vault/handover` に置く。頼むことだけをスイッチで止める。頼んだ譲渡は、切っていても、
 * 1 日の上限に達していても終えられる
 */
export function handoverRoutes() {
  const routes = new Hono<HouseholdEnv>();

  routes.post(SHARED_ROUTES.askHandover.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, requestHandoverRequestSchema);
    if (!body) return invalid(c);
    const { handovers, now } = household;
    return respond(c, await handovers.request(opened, vaultId, body, now()));
  });

  // オーナーが取り消すのと、相手が断るのは同じ。急いで止められるように、証しを求めない
  routes.delete(SHARED_ROUTES.cancelHandover.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, cancelHandoverRequestSchema);
    if (!body) return invalid(c);
    const { handovers, now } = household;
    return respond(c, await handovers.cancel(opened, vaultId, body.id, now()));
  });

  routes.post(SHARED_ROUTES.acceptHandover.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, acceptHandoverRequestSchema);
    if (!body) return invalid(c);
    const proven = await prove(household, opened, body.authKey);
    return respond(c, await household.handovers.accept(vaultId, body.id, proven));
  });

  routes.post(SHARED_ROUTES.completeHandover.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, completeHandoverRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...handover } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.handovers.complete(vaultId, handover, proven));
  });

  return routes;
}
