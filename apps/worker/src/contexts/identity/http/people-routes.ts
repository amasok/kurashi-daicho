import {
  addPersonRequestSchema,
  approveWaitingRequestSchema,
  dismissWaitingRequestSchema,
  type PeopleResponse,
  removePersonRequestSchema,
  type WaitingCountResponse,
  type WaitlistResponse,
} from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { type Context, Hono } from 'hono';
import {
  addPerson,
  listPeople,
  operatorSession,
  removePerson,
} from '../application/allowed-people.ts';
import { sendNotice } from '../application/notice.ts';
import type { AddPersonOutcome } from '../application/ports.ts';
import { approveWaiting, listWaiting } from '../application/waitlist.ts';
import { fail, type IdentityEnv, refuseForToday } from './env.ts';
import { readJson } from './json.ts';

/**
 * `/api/identity/people` の下に置く、「使える人」。運営者でなければ、要求の中身によらず、
 * どれもない道と同じ応答にする。運営者がだれかも、この道があることも知らせないため。
 */
export function peopleRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.get(IDENTITY_ROUTES.people.path, async (c) => {
    if (!(await operatorOf(c))) return notFound(c);
    return c.json<PeopleResponse>(await listPeople(c.var.identity));
  });

  routes.post(IDENTITY_ROUTES.addPerson.path, async (c) => {
    const session = await operatorOf(c);
    if (!session) return notFound(c);
    const body = await readJson(c, addPersonRequestSchema);
    const email = body && parseEmailAddress(body.email);
    if (!body || email === undefined) return fail(c, 400, 'invalid_request');
    const added = await addPerson(c.var.identity, session, { authKey: body.authKey, email });
    return added === 'added' ? c.body(null, 204) : refuseToAdd(c, added);
  });

  routes.get(IDENTITY_ROUTES.waitingPeople.path, async (c) => {
    if (!(await operatorOf(c))) return notFound(c);
    return c.json<WaitlistResponse>(await listWaiting(c.var.identity));
  });

  // 設定の入口に出す分。アドレスは開かない
  routes.get(IDENTITY_ROUTES.waitingCount.path, async (c) => {
    if (!(await operatorOf(c))) return notFound(c);
    const { allowedPeople, now } = c.var.identity;
    return c.json<WaitingCountResponse>({ count: await allowedPeople.countWaiting(now()) });
  });

  routes.post(IDENTITY_ROUTES.approveWaiting.path, async (c) => {
    const session = await operatorOf(c);
    if (!session) return notFound(c);
    const body = await readJson(c, approveWaitingRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, reportMailFailure } = c.var;
    const approved = await approveWaiting(identity, session, body);
    if (typeof approved === 'string') return refuseToAdd(c, approved);
    // すぐ後に出す一覧で、送れたかどうかが分かるように、送り終えてから返す
    await sendNotice(identity, approved).catch(reportMailFailure);
    return c.body(null, 204);
  });

  routes.post(IDENTITY_ROUTES.dismissWaiting.path, async (c) => {
    const session = await operatorOf(c);
    if (!session) return notFound(c);
    const body = await readJson(c, dismissWaitingRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { allowedPeople, now } = c.var.identity;
    await allowedPeople.dismiss(body.id, session, now());
    return c.body(null, 204);
  });

  routes.post(IDENTITY_ROUTES.removePerson.path, async (c) => {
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

function refuseToAdd(c: Context<IdentityEnv>, outcome: Exclude<AddPersonOutcome, 'added'>) {
  switch (outcome) {
    case 'listed':
      return fail(c, 409, 'already_listed');
    case 'crowded':
      return fail(c, 409, 'people_limit_reached');
    case 'not-waiting':
      return fail(c, 409, 'not_waiting');
    case 'daily-limit':
      return refuseForToday(c);
    case 'refused':
      return fail(c, 403, 'proof_rejected');
  }
}

const operatorOf = (c: Context<IdentityEnv>) => operatorSession(c.var.identity, c.var.session);

/** `create-app.ts` の、ない道への応答と同じもの */
const notFound = (c: Context<IdentityEnv>) => fail(c, 404, 'not_found');
