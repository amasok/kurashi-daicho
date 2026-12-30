import {
  agentUsesResponseSchema,
  agentVaultResponseSchema,
  type ChangeAgentTokenRequest,
  type CreateAgentTokenRequest,
  listAgentTokensResponseSchema,
  type SetAgentVaultRequest,
} from '@torisetsu/contract/agent';
import { AGENT_ROUTES, type Url, urlOf } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Bytes } from '@torisetsu/crypto';
import { type AgentApi, AgentError, type AgentErrorCode } from '../application/ports.ts';

const CODES: Partial<
  Record<ErrorResponse['error'] | 'unreachable' | 'unexpected_response', AgentErrorCode>
> = {
  unreachable: 'unreachable',
  too_many_requests: 'too-many-requests',
  daily_limit_reached: 'daily-limit',
  agent_token_limit_reached: 'too-many-agents',
  agent_country_limit_reached: 'too-many-countries',
  not_found: 'closed',
  unauthenticated: 'unauthenticated',
  forbidden: 'read-only',
  proof_rejected: 'rejected',
  invalid_request: 'rejected',
  vault_key_changed: 'rejected',
};

/** 失敗の理由を、AgentError にする */
export const agentError = (failure: keyof typeof CODES): AgentError =>
  new AgentError(CODES[failure] ?? 'trouble');

interface Http {
  readonly get: (path: Url<'GET'>) => Promise<unknown>;
  readonly post: (path: Url<'POST'>, body: object) => Promise<unknown>;
  readonly put: (path: Url<'PUT'>, body: object) => Promise<unknown>;
  readonly delete: (path: Url<'DELETE'>) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

/** @param http 自分の API を呼ぶ。失敗は `agentError` で作った例外になる */
export function agentApi(http: Http, { encode, decode }: Encoding): AgentApi {
  return {
    async list() {
      const { data } = listAgentTokensResponseSchema.safeParse(
        await http.get(urlOf(AGENT_ROUTES.tokens, {}, { shared: 1 })),
      );
      if (!data) throw agentError('unexpected_response');
      const { creatable, tokens } = data;
      return {
        creatable,
        agents: tokens.map(
          ({ sharedVaultIds = [], assetScope, rest = null, places = null, ...token }) => ({
            ...{ ...token, sharedVaultIds, assetScope, rest, places },
            name: decode(token.name),
          }),
        ),
      };
    },
    async create({ name, lookup, keyWrap, shared, idleDays, ...token }, authKey) {
      await http.post(urlOf(AGENT_ROUTES.createToken), {
        // 資産を見せる範囲 (`assetScope`) はいつも送り、知らない前の版の Worker に断らせる。資産を隠せないため
        ...token,
        name: encode(name),
        lookup: encode(lookup),
        keyWrap: encode(keyWrap),
        // 前の版の Worker は、知らない項目があると断る
        ...(shared.length > 0 && {
          shared: shared.map((vault) => ({ ...vault, keyWrap: encode(vault.keyWrap) })),
        }),
        ...(idleDays !== null && { idleDays }),
        authKey: encode(authKey),
      } satisfies CreateAgentTokenRequest);
    },
    async stop(id) {
      await http.delete(urlOf(AGENT_ROUTES.stopToken, { id }));
    },
    async uses(id) {
      const { data } = agentUsesResponseSchema.safeParse(
        await http.get(urlOf(AGENT_ROUTES.tokenUses, { id })),
      );
      if (!data) throw agentError('unexpected_response');
      return data.uses;
    },
    async tighten(id, change) {
      await http.put(
        urlOf(AGENT_ROUTES.changeToken, { id }),
        change satisfies ChangeAgentTokenRequest,
      );
    },
    async loosen(id, change, authKey) {
      await http.put(urlOf(AGENT_ROUTES.changeToken, { id }), {
        ...change,
        authKey: encode(authKey),
      } satisfies ChangeAgentTokenRequest);
    },
    async vault() {
      const { data } = agentVaultResponseSchema.safeParse(
        await http.get(urlOf(AGENT_ROUTES.vault)),
      );
      if (!data) throw agentError('unexpected_response');
      return data;
    },
    async setVault(setting, authKey) {
      await http.put(
        urlOf(AGENT_ROUTES.setVault),
        (authKey
          ? { setting, allowed: true, authKey: encode(authKey) }
          : { setting, allowed: false }) satisfies SetAgentVaultRequest,
      );
    },
  };
}
