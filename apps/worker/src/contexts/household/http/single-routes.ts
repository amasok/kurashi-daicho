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
import { type Context, Hono } from 'hono';
import type { Outcome } from '../application/ports.ts';
import { prove } from '../application/prove.ts';
import {
  type HouseholdEnv,
  invalid,
  readJson,
  refuse,
  requireOpen,
  respond,
  whenEnabled,
} from './respond.ts';

/** どの保管庫かを、前の画面は送らない。入っていなければ、ない保管庫と同じに断らせる */
const current = async ({ var: { household, opened } }: Context<HouseholdEnv>) =>
  (await household.single.reader.current(opened.accountId)) ?? '';

/** 1 人が入れるのは 1 つなので、数の上限に達したことを、もう入っていると伝える */
const respondOnce = (c: Context<HouseholdEnv>, outcome: Outcome) =>
  respond(c, outcome === 'too-many-households' ? 'already-in-household' : outcome);

/**
 * `/api/household` の下に置く。1 人が 1 つだけに入れた、1 つ前の画面のために残す。
 * 画面が `/api/shared` に移ったら、見る分だけにする (5-6)
 */
export function singleHouseholdRoutes() {
  const routes = new Hono<HouseholdEnv>();

  routes.use(requireOpen);

  routes.get('/', async (c) => {
    const { household, opened } = c.var;
    const query = getHouseholdQuerySchema.safeParse(c.req.query()).data;
    if (!query) return invalid(c);
    const found = await household.single.reader.find(opened, query.since, household.now());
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
    return respondOnce(c, await household.single.households.create(made, proven));
  });

  // 認められた後のことなので、スイッチを切っていてもできる
  routes.put('/wrap', async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, rewrapRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...rewrap } = body;
    const proven = await prove(household, opened, authKey);
    return respondOnce(
      c,
      await household.single.households.rewrap(await current(c), rewrap, proven),
    );
  });

  routes.post('/invites', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, createInviteRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...invite } = body;
    const proven = await prove(household, opened, authKey);
    return respondOnce(
      c,
      await household.single.invites.create(await current(c), { ...invite, role: 'edit' }, proven),
    );
  });

  // 探すための値は、招待の秘密の代わりになるので、URL に入れない
  routes.post('/invites/open', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, openInviteRequestSchema);
    if (!body) return invalid(c);
    const found = await household.single.invites.open(opened, body.lookup, household.now());
    if ('refusal' in found) return refuse(c, found.refusal);
    // 1 つ前の画面は、知らない項目があると、応答ごと断る
    const { id, householdId, keyVersion, content, expiresAt } = found.invite;
    const { members, requested, notesVersion } = found.invite;
    return c.json<OpenInviteResponse>({
      ...{ id, householdId, keyVersion, content, expiresAt },
      ...{ members, requested, notesVersion },
    });
  });

  // 取り消すのと、申し込みを断るのは同じ。急いで止められるように、証しもスイッチも求めない
  routes.delete('/invites/:invite', async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    if (!(await readJson(c, cancelInviteRequestSchema))) return invalid(c);
    return respondOnce(
      c,
      await household.single.invites.cancel(opened, await current(c), inviteId, household.now()),
    );
  });

  routes.post('/invites/:invite/request', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, requestToJoinRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...request } = body;
    const proven = await prove(household, opened, authKey);
    return respondOnce(c, await household.single.invites.request({ ...request, inviteId }, proven));
  });

  routes.post('/invites/:invite/approve', whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, approveRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...approval } = body;
    const proven = await prove(household, opened, authKey);
    return respondOnce(
      c,
      await household.single.invites.approve(await current(c), { ...approval, inviteId }, proven),
    );
  });

  return routes;
}
