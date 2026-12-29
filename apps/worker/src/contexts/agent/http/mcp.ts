import { type AgentToken, parseAgentToken } from '@torisetsu/crypto';
import {
  callToolParamsSchema,
  initializeParamsSchema,
  listToolsParamsSchema,
  META,
} from '@torisetsu/contract/mcp';
import type { AgentLogin, McpDependencies, PausedLogin } from '../application/ports.ts';
import { findSession } from '../application/session.ts';
import {
  type Answer,
  type Call,
  CURRENT_VERSIONS,
  EARLIER_VERSIONS,
  ERROR,
  failure,
  type Header,
  isEarlier,
  readCall,
} from './json-rpc.ts';
import { PAUSED, toolNamed, toolsFor } from './tools.ts';

export interface McpRequest {
  readonly header: Header;
  readonly body: () => Promise<string>;
}

export interface McpServer extends McpDependencies {
  /** 動いているコードの版 */
  readonly version: string;
  /** 例外があったことだけを知らせる */
  readonly reportError: () => void;
}

/** どの理由でも、同じ応答で断る。OAuth の案内は付けない */
export type Unauthenticated = 'unauthenticated';

const JSON_TYPE = /^application\/json\s*(?:;|$)/i;
const CAPABILITIES = { tools: {} } as const;
/** 道具の一覧はトークンの許可で変わるので、共用のキャッシュに置かせない */
const UNCACHED = { ttlMs: 0, cacheScope: 'private' } as const;

/** 1 つの要求に答える。Cookie と URL は見ない */
export async function answerMcp(
  server: McpServer,
  { header, body }: McpRequest,
): Promise<Answer | Unauthenticated> {
  const token = parseAgentToken(/^Bearer +(\S+)$/i.exec(header('Authorization') ?? '')?.[1] ?? '');
  if (!token) return 'unauthenticated';
  try {
    const session = await findSession(server, token);
    if (!session) return 'unauthenticated';
    if (!JSON_TYPE.test(header('Content-Type') ?? '')) {
      return failure(415, ERROR.server, 'Content-Type must be application/json');
    }
    const call = readCall(await body(), header);
    return 'status' in call ? call : await dispatch(server, session, token, call);
  } finally {
    token.fill(0);
  }
}

async function dispatch(
  server: McpServer,
  session: AgentLogin | PausedLogin,
  token: AgentToken,
  call: Call,
): Promise<Answer | Unauthenticated> {
  const { method, params, current } = call;
  /** 正しいトークンだが、止まっている。使おうとされたことを残して、それだけを伝える */
  const paused = async () => {
    // 残せなくても、答えは変えない
    await server.sessions.noteTried(session.id, server.now()).catch(server.reportError);
    return success(server, call, PAUSED);
  };
  const wrong = () => failure(200, ERROR.invalidParams, 'Invalid params', call.id);

  if (method === 'tools/list') {
    if (!listToolsParamsSchema.safeParse(params ?? {}).success) return wrong();
    return success(server, call, { tools: toolsFor(session, server), ...(current && UNCACHED) });
  }
  if (method === 'tools/call') {
    const { data } = callToolParamsSchema.safeParse(params);
    const tool = data && toolNamed(data.name, session, server);
    if (!tool) return wrong();
    if (session.isPaused) return paused();
    try {
      const result = await tool.run(server, session, token, data.arguments);
      if (result !== 'unauthenticated') return success(server, call, result);
      // 確かめた後に止められたのなら、次からと同じ答えにする
      return (await findSession(server, token))?.isPaused ? await paused() : result;
    } catch {
      // 例外には、鍵や中身が入りうる
      server.reportError();
      return failure(200, ERROR.internal, 'Internal error', call.id);
    }
  }
  if (current && method === 'server/discover') {
    const supportedVersions = CURRENT_VERSIONS;
    return success(server, call, { supportedVersions, capabilities: CAPABILITIES, ...UNCACHED });
  }
  if (!current && method === 'ping') return success(server, call, {});
  if (!current && method === 'initialize') {
    const { data } = initializeParamsSchema.safeParse(params);
    if (!data) return wrong();
    const { protocolVersion: asked } = data;
    return success(server, call, {
      protocolVersion: isEarlier(asked) ? asked : EARLIER_VERSIONS[0],
      capabilities: CAPABILITIES,
      serverInfo: infoOf(server),
    });
  }
  return failure(current ? 404 : 200, ERROR.methodNotFound, 'Method not found', call.id);
}

const infoOf = ({ version }: McpServer) => ({ name: 'torisetsu', title: 'くらし台帳', version });

function success(server: McpServer, { id, current }: Call, result: object): Answer {
  const extra = { resultType: 'complete', _meta: { [META.serverInfo]: infoOf(server) } };
  return {
    status: 200,
    body: { jsonrpc: '2.0', id, result: { ...result, ...(current && extra) } },
  };
}
