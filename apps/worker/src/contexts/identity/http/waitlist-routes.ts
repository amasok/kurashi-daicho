import { joinWaitlistRequestSchema } from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { Hono } from 'hono';
import { joinWaitlist } from '../application/waitlist.ts';
import { fail, type IdentityEnv, refuseForToday } from './env.ts';
import { readJson } from './json.ts';

/** `/api/identity/waitlist` の下に置く、だれでも使える申し込み。受け付けていなければ、どちらも 404 */
export function waitlistRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.get(IDENTITY_ROUTES.waitlistOpen.path, (c) =>
    c.var.identity.waitlist ? c.body(null, 204) : fail(c, 404, 'not_found'),
  );

  routes.post(IDENTITY_ROUTES.joinWaitlist.path, async (c) => {
    const { waitlist, ...identity } = c.var.identity;
    if (!waitlist) return fail(c, 404, 'not_found');
    const body = await readJson(c, joinWaitlistRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (email === undefined) return fail(c, 400, 'invalid_request');
    // 1 日の数でも合計の上限でも、だれにでも同じ応答で断る
    return (await joinWaitlist(identity, waitlist, email)) ? c.body(null, 204) : refuseForToday(c);
  });

  return routes;
}
