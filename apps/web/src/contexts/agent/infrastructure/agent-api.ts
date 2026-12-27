import { listAgentTokensResponseSchema } from '@torisetsu/contract/agent';
import type { CreateAgentTokenRequest } from '@torisetsu/contract/agent';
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
  readonly get: (path: string) => Promise<unknown>;
  readonly post: (path: string, body: object) => Promise<unknown>;
  readonly delete: (path: string) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

const TOKENS = '/api/agent/tokens';

/** @param http 自分の API を呼ぶ。失敗は `agentError` で作った例外になる */
export function agentApi(http: Http, { encode, decode }: Encoding): AgentApi {
  return {
    async list() {
      const { data } = listAgentTokensResponseSchema.safeParse(await http.get(TOKENS));
      if (!data) throw agentError('unexpected_response');
      const { creatable, tokens } = data;
      return {
        creatable,
        agents: tokens.map((token) => ({ ...token, name: decode(token.name) })),
      };
    },
    async create({ name, lookup, keyWrap, ...token }, authKey) {
      await http.post(TOKENS, {
        ...token,
        name: encode(name),
        lookup: encode(lookup),
        keyWrap: encode(keyWrap),
        authKey: encode(authKey),
      } satisfies CreateAgentTokenRequest);
    },
    async stop(id) {
      await http.delete(`${TOKENS}/${id}`);
    },
  };
}
