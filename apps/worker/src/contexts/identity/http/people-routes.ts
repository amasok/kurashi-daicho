import {
  addPersonRequestSchema,
  type PeopleResponse,
  removePersonRequestSchema,
} from '@torisetsu/contract/identity';
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { type Context, Hono } from 'hono';
import {
  addPerson,
  listPeople,
  operatorSession,
  removePerson,
} from '../application/allowed-people.ts';
import { fail, type IdentityEnv, refuseForToday } from './env.ts';
import { readJson } from './json.ts';

/**
 * `/api/identity/people` の下に置く、「使える人」。運営者でなければ、要求の中身によらず、
 * どれもない道と同じ応答にする。運営者がだれかも、この道があることも知らせないため。
 */
export function peopleRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.get('/', async (c) => {
    if (!(await operatorOf(c))) return notFound(c);
    return c.json<PeopleResponse>(await listPeople(c.var.identity));
  });

  routes.post('/', async (c) => {
    const session = await operatorOf(c);
    if (!session) return notFound(c);
    const body = await readJson(c, addPersonRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (!body || email === undefined) return fail(c, 400, 'invalid_request');
    switch (await addPerson(c.var.identity, session, { authKey: body.authKey, email })) {
      case 'added':
        return c.body(null, 204);
      case 'listed':
        return fail(c, 409, 'already_listed');
      case 'crowded':
        return fail(c, 409, 'people_limit_reached');
      case 'daily-limit':
        return refuseForToday(c);
      case 'refused':
        return fail(c, 403, 'proof_rejected');
    }
  });

  routes.post('/remove', async (c) => {
    const session = await operatorOf(c);
    if (!session) return notFound(c);
    const body = await readJson(c, removePersonRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    switch (await removePerson(c.var.identity, session, body.id)) {
      case 'removed':
        return c.body(null, 204);
      case 'in-use':
        return fail(c, 409, 'person_in_use');
      case 'daily-limit':
        return refuseForToday(c);
      case 'refused':
        return notFound(c);
    }
  });

  return routes;
}

const operatorOf = (c: Context<IdentityEnv>) => operatorSession(c.var.identity, c.var.session);

/** `create-app.ts` の、ない道への応答と同じもの */
const notFound = (c: Context<IdentityEnv>) => fail(c, 404, 'not_found');
