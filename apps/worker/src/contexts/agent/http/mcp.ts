import { type AgentToken, parseAgentToken } from '@torisetsu/crypto';
import {
  callToolParamsSchema,
  initializeParamsSchema,
  listToolsParamsSchema,
  META,
} from '@torisetsu/contract/mcp';
import { newNotice, type Notice } from '../../identity/index.ts';
import type { AgentLogin, HeldLogin, McpDependencies } from '../application/ports.ts';
import { findSession } from '../application/session.ts';
import { watchUse } from '../application/uses.ts';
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
import { AWAY, PAUSED, toolNamed, toolsFor } from './tools.ts';

export interface McpRequest {
  readonly header: Header;
  readonly body: () => Promise<string>;
}

export interface McpServer extends McpDependencies {
  /** 動いているコードの版 */
  readonly version: string;
  /** 例外があったことだけを知らせる */
  readonly reportError: () => void;
  /** 応答の後に行う。失敗しても、答えは変わらない */
  readonly later: (task: () => Promise<void>) => void;
  /** 書き終えた知らせを、応答の後に送る */
  readonly announce: (notice: Notice) => void;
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
  session: AgentLogin | HeldLogin,
  token: AgentToken,
  call: Call,
): Promise<Answer | Unauthenticated> {
  const { method, params, current } = call;
  /** 正しいトークンだが、いまは使えない。使おうとされたことを残して、それだけを伝える */
  const refuse = async ({ held, id, accountId }: HeldLogin) => {
    // 残せなくても、答えは変えない
    try {
      if (held === 'paused') {
        await server.sessions.noteTried(id, server.now());
      } else {
        const notice = newNotice('agent-blocked', accountId, server.now());
        if (await server.uses.noteBlocked(id, notice, server.now())) server.announce(notice);
      }
    } catch {
      server.reportError();
    }
    return success(server, call, held === 'paused' ? PAUSED : AWAY);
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
    if (session.held) return refuse(session);
    const { watched, counts } = watchUse(server);
    try {
      const result = await tool.run(watched, session, token, data.arguments);
      if (result !== 'unauthenticated') return success(server, call, result);
      // 確かめた後に止められたか、同時に来た別の国が先に覚えられたのなら、次からと同じ答えにする
      const again = await findSession(server, token);
      return again?.held ? await refuse(again) : result;
    } catch {
      // 例外には、鍵や中身が入りうる
      server.reportError();
      return failure(200, ERROR.internal, 'Internal error', call.id);
    } finally {
      const counted = counts();
      if (counted) server.later(() => server.uses.note(session.id, counted, server.now()));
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
