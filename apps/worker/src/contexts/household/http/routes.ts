import { idSchema } from '@torisetsu/contract/encoding';
import {
  acceptDirectInviteRequestSchema,
  approveRequestSchema,
  cancelDirectInviteRequestSchema,
  cancelInviteRequestSchema,
  changeRoleRequestSchema,
  createDirectInviteRequestSchema,
  createHouseholdRequestSchema,
  createSharedInviteRequestSchema,
  disbandRequestSchema,
  getHouseholdQuerySchema,
  leaveRequestSchema,
  openInviteRequestSchema,
  type OpenSharedInviteResponse,
  removeMembersRequestSchema,
  renameRequestSchema,
  requestToJoinRequestSchema,
  rewrapSharedRequestSchema,
  type SharedEventsResponse,
  type SharedResponse,
} from '@torisetsu/contract/household';
import { SHARED_ROUTES } from '@torisetsu/contract/routes';
import { Hono } from 'hono';
import { prove } from '../application/prove.ts';
import { agentSettingRoutes } from './agent-routes.ts';
import { handoverRoutes } from './handover-routes.ts';
import {
  type HouseholdEnv,
  invalid,
  readJson,
  refuse,
  requireOpen,
  respond,
  whenEnabled,
} from './respond.ts';
import { takeoverRoutes } from './takeover-routes.ts';

export type { HouseholdVariables } from './respond.ts';

/** `/api/shared` の下に置く。`:vault` は保管庫の ID で、入っていなければ、ないものと同じに断る */
export function sharedRoutes() {
  const routes = new Hono<HouseholdEnv>();
  routes.use(requireOpen);
  routes.route('/', agentSettingRoutes());

  routes.get(SHARED_ROUTES.list.path, async (c) => {
    const { household, opened } = c.var;
    const found = await household.households.list(opened, household.now());
    if ('refusal' in found) return refuse(c, found.refusal);
    return c.json<SharedResponse>({
      enabled: household.enabled,
      households: found.households.map((one) => ({
        ...one,
        members: [...one.members],
        invites: [...one.invites],
        previousKeys: [...one.previousKeys],
        left: [...one.left],
        directInvites: [...one.directInvites],
        handoverMessages: [...one.handoverMessages],
      })),
      received: [...found.received],
      contacts: found.contacts,
      ended: [...found.ended],
    });
  });

  routes.post(SHARED_ROUTES.create.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, createHouseholdRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...made } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.households.create(made, proven));
  });

  // 探すための値は、招待の秘密の代わりになるので、URL に入れない
  routes.post(SHARED_ROUTES.openInvite.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const body = await readJson(c, openInviteRequestSchema);
    if (!body) return invalid(c);
    const found = await household.invites.open(opened, body.lookup, household.now());
    if ('refusal' in found) return refuse(c, found.refusal);
    return c.json<OpenSharedInviteResponse>(found.invite);
  });

  routes.post(SHARED_ROUTES.requestToJoin.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, requestToJoinRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...request } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.request({ ...request, inviteId }, proven));
  });

  routes.get(SHARED_ROUTES.events.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const query = getHouseholdQuerySchema.safeParse(c.req.query()).data;
    if (!query) return invalid(c);
    const { households, now } = household;
    const found = await households.events(opened, vaultId, query.since, now());
    if ('refusal' in found) return refuse(c, found.refusal);
    return c.json<SharedEventsResponse>({ events: [...found.events] });
  });

  // 認められた後のことなので、スイッチを切っていてもできる
  routes.put(SHARED_ROUTES.rewrap.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, rewrapSharedRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...rewrap } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.households.rewrap(vaultId, rewrap, proven));
  });

  // 外す・抜ける・権限を下げる・なくすは、スイッチを切っていても、1 日の上限に達していてもできる
  routes.post(SHARED_ROUTES.removeMembers.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, removeMembersRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...removal } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.members.remove(vaultId, removal, proven));
  });

  routes.post(SHARED_ROUTES.leave.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, leaveRequestSchema);
    if (!body) return invalid(c);
    const { members, now } = household;
    return respond(c, await members.leave(opened, vaultId, body.event, now()));
  });

  routes.patch(SHARED_ROUTES.renameSelf.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, renameRequestSchema);
    if (!body) return invalid(c);
    const { members, now } = household;
    return respond(c, await members.renameSelf(opened, vaultId, body, now()));
  });

  routes.patch(SHARED_ROUTES.changeRole.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const memberId = idSchema.safeParse(c.req.param('member')).data;
    if (vaultId === undefined || memberId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, changeRoleRequestSchema);
    if (!body) return invalid(c);
    const { members, now } = household;
    if (body.role === 'view') {
      return respond(c, await members.changeRole(opened, vaultId, memberId, body, now()));
    }
    if (!household.enabled) return refuse(c, 'not-found');
    const { authKey, ...change } = body;
    const { authKeyHash } = await prove(household, opened, authKey);
    return respond(
      c,
      await members.changeRole(opened, vaultId, memberId, { ...change, authKeyHash }, now()),
    );
  });

  routes.patch(SHARED_ROUTES.rename.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, renameRequestSchema);
    if (!body) return invalid(c);
    const { members, now } = household;
    return respond(c, await members.rename(opened, vaultId, body, now()));
  });

  routes.delete(SHARED_ROUTES.disband.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, disbandRequestSchema);
    if (!body) return invalid(c);
    const proven = await prove(household, opened, body.authKey);
    return respond(c, await household.members.disband(vaultId, proven));
  });

  routes.post(SHARED_ROUTES.invite.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, createSharedInviteRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...invite } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.create(vaultId, invite, proven));
  });

  // 取り消すのと、申し込みを断るのは同じ。急いで止められるように、証しもスイッチも求めない
  routes.delete(SHARED_ROUTES.cancelInvite.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (vaultId === undefined || inviteId === undefined) return refuse(c, 'not-found');
    if (!(await readJson(c, cancelInviteRequestSchema))) return invalid(c);
    const { invites, now } = household;
    return respond(c, await invites.cancel(opened, vaultId, inviteId, now()));
  });

  routes.post(SHARED_ROUTES.approve.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (vaultId === undefined || inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, approveRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...approval } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.invites.approve(vaultId, { ...approval, inviteId }, proven));
  });

  routes.post(SHARED_ROUTES.inviteDirectly.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, createDirectInviteRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...invite } = body;
    const proven = await prove(household, opened, authKey);
    return respond(c, await household.directInvites.create(vaultId, invite, proven));
  });

  // オーナーが取り消すのと、宛先の人が断るのは同じ。どちらも、証しもスイッチも求めない
  routes.delete(SHARED_ROUTES.endDirectInvite.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (vaultId === undefined || inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, cancelDirectInviteRequestSchema);
    if (!body) return invalid(c);
    const { directInvites, now } = household;
    return respond(c, await directInvites.cancel(opened, vaultId, inviteId, body, now()));
  });

  routes.post(SHARED_ROUTES.acceptDirectInvite.path, whenEnabled, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const inviteId = idSchema.safeParse(c.req.param('invite')).data;
    if (vaultId === undefined || inviteId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, acceptDirectInviteRequestSchema);
    if (!body) return invalid(c);
    const { authKey, ...acceptance } = body;
    const proven = await prove(household, opened, authKey);
    return respond(
      c,
      await household.directInvites.accept(vaultId, { ...acceptance, inviteId }, proven),
    );
  });

  routes.route('/', handoverRoutes());
  routes.route('/', takeoverRoutes());

  return routes;
}
