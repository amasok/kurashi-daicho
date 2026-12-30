import { idSchema } from '@torisetsu/contract/encoding';
import {
  setMemberAgentsRequestSchema,
  setVaultAgentsRequestSchema,
} from '@torisetsu/contract/household';
import { SHARED_ROUTES } from '@torisetsu/contract/routes';
import { type Context, Hono } from 'hono';
import type { AgentChange, NewEvent } from '../application/ports.ts';
import { prove } from '../application/prove.ts';
import { type HouseholdEnv, invalid, readJson, refuse, respond } from './respond.ts';

type Asked = { readonly event: NewEvent & { readonly keyVersion: number } } & (
  { readonly allowed: false } | { readonly allowed: true; readonly authKey: string }
);

/**
 * 許すほうだけ、証しとスイッチが要る。止めるほうは、スイッチを切っていてもできる
 * @returns スイッチを切っているので許せなければ undefined
 */
async function changeOf(c: Context<HouseholdEnv>, asked: Asked): Promise<AgentChange | undefined> {
  const { household, opened } = c.var;
  const { event } = asked;
  if (!asked.allowed) return { allowed: false, event };
  if (!household.enabled) return undefined;
  const { authKeyHash } = await prove(household, opened, asked.authKey);
  return { allowed: true, event, authKeyHash };
}

/** エージェントの設定。`/api/shared` の下に置く */
export function agentSettingRoutes() {
  const routes = new Hono<HouseholdEnv>();

  routes.put(SHARED_ROUTES.setVaultAgents.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, setVaultAgentsRequestSchema);
    if (!body) return invalid(c);
    const change = await changeOf(c, body);
    if (!change) return refuse(c, 'not-found');
    const { agents, now } = household;
    return respond(c, await agents.setVault(opened, vaultId, body.setting, change, now()));
  });

  routes.put(SHARED_ROUTES.setMemberAgents.path, async (c) => {
    const { household, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const memberId = idSchema.safeParse(c.req.param('member')).data;
    if (vaultId === undefined || memberId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, setMemberAgentsRequestSchema);
    if (!body) return invalid(c);
    const change = await changeOf(c, body);
    if (!change) return refuse(c, 'not-found');
    const { agents, now } = household;
    return respond(c, await agents.setMember(opened, vaultId, memberId, change, now()));
  });

  return routes;
}
