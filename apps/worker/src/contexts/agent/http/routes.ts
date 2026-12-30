import {
  type AgentUsesResponse,
  type AgentVaultResponse,
  changeAgentTokenRequestSchema,
  createAgentTokenRequestSchema,
  listAgentTokensQuerySchema,
  type ListAgentTokensResponse,
  setAgentVaultRequestSchema,
} from '@torisetsu/contract/agent';
import { idSchema } from '@torisetsu/contract/encoding';
import { AGENT_ROUTES } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import { type Context, Hono } from 'hono';
import { hasState, type Notice, type OpenSession, type Session } from '../../identity/index.ts';
import type { AgentDependencies, CreateRefusal, RestRefusal } from '../application/ports.ts';
import { changeRest, createAgentToken, setAgentVault } from '../application/tokens.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface AgentVariables {
  agent: AgentDependencies;
  session: Session | undefined;
  /** 書き終えた知らせを、応答の後に送る */
  announce: (notice: Notice) => void;
}

interface AgentEnv {
  Variables: AgentVariables & { opened: OpenSession };
}

const REFUSALS = {
  unauthenticated: [401, 'unauthenticated'],
  'read-only': [403, 'forbidden'],
  'proof-rejected': [403, 'proof_rejected'],
  'not-found': [404, 'not_found'],
  'vault-key-changed': [409, 'vault_key_changed'],
  'id-taken': [400, 'invalid_request'],
  'too-many-tokens': [409, 'agent_token_limit_reached'],
  'daily-limit': [429, 'daily_limit_reached'],
  'too-many-countries': [409, 'agent_country_limit_reached'],
} as const satisfies Record<CreateRefusal | RestRefusal, readonly [number, ErrorResponse['error']]>;

function refuse(c: Context<AgentEnv>, refusal: CreateRefusal | RestRefusal) {
  const [status, error] = REFUSALS[refusal];
  return c.json<ErrorResponse>({ error }, status);
}

/** `/api/agent` の下に置く。どれも、開いたセッションが要る */
export function agentRoutes() {
  const routes = new Hono<AgentEnv>();

  routes.use(async (c, next) => {
    const { session } = c.var;
    if (!session) return refuse(c, 'unauthenticated');
    if (!hasState(session, 'open')) return refuse(c, 'read-only');
    c.set('opened', session);
    return next();
  });

  routes.get(AGENT_ROUTES.tokens.path, async (c) => {
    const { agent, opened } = c.var;
    const found = await agent.tokens.list(opened.accountId, agent.now());
    const { data: query } = listAgentTokensQuerySchema.safeParse(c.req.query());
    const tokens = found.map(({ sharedVaultIds, ...token }) => ({
      ...token,
      ...(query?.shared && { sharedVaultIds: [...sharedVaultIds] }),
    }));
    return c.json<ListAgentTokensResponse>({ creatable: agent.creatable, tokens });
  });

  routes.post(AGENT_ROUTES.createToken.path, async (c) => {
    const { agent, opened, announce } = c.var;
    // できていない機能のスイッチ (docs/release.md)。切のときは、API がないのと同じにする
    if (!agent.creatable) return refuse(c, 'not-found');
    const body = createAgentTokenRequestSchema.safeParse(parseJson(await c.req.text())).data;
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const result = await createAgentToken(agent, opened, body);
    if ('refusal' in result) return refuse(c, result.refusal);
    if (result.notice) announce(result.notice);
    return c.body(null, 204);
  });

  routes.get(AGENT_ROUTES.tokenUses.path, async (c) => {
    const { agent, opened } = c.var;
    const { data: id } = idSchema.safeParse(c.req.param('id'));
    const uses =
      id === undefined ? undefined : await agent.uses.list(opened.accountId, id, agent.now());
    return uses ? c.json<AgentUsesResponse>({ uses }) : refuse(c, 'not-found');
  });

  // 急いで止められるように、鍵の証しは求めない
  routes.delete(AGENT_ROUTES.stopToken.path, async (c) => {
    const { agent, opened } = c.var;
    const { data: id } = idSchema.safeParse(c.req.param('id'));
    if (id === undefined) return refuse(c, 'not-found');
    const result = await agent.tokens.stop(opened, id, agent.now());
    return result === 'stopped' ? c.body(null, 204) : refuse(c, result);
  });

  // 止めるほうの変更は、急いでできるように、鍵の証しを求めない
  routes.put(AGENT_ROUTES.changeToken.path, async (c) => {
    const { agent, opened } = c.var;
    const { data: id } = idSchema.safeParse(c.req.param('id'));
    if (id === undefined) return refuse(c, 'not-found');
    const body = changeAgentTokenRequestSchema.safeParse(parseJson(await c.req.text())).data;
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const authKey = 'authKey' in body ? body.authKey : undefined;
    const result = await changeRest(agent, opened, id, body, authKey);
    return result === 'done' ? c.body(null, 204) : refuse(c, result);
  });

  routes.get(AGENT_ROUTES.vault.path, async (c) => {
    const { agent, opened } = c.var;
    const found = await agent.vault.read(opened, agent.now());
    return found ? c.json<AgentVaultResponse>(found) : refuse(c, 'not-found');
  });

  // 止めるのは、急いでできるように、鍵の証しを求めない
  routes.put(AGENT_ROUTES.setVault.path, async (c) => {
    const { agent, opened } = c.var;
    const body = setAgentVaultRequestSchema.safeParse(parseJson(await c.req.text())).data;
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const result = await setAgentVault(agent, opened, body);
    return result === 'done' ? c.body(null, 204) : refuse(c, result);
  });

  return routes;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
