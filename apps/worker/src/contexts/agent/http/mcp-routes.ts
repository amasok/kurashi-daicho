import { type Context, Hono } from 'hono';
import { type Answer, ERROR, failure } from './json-rpc.ts';
import { answerMcp, type McpServer } from './mcp.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface McpVariables {
  mcp: McpServer;
}

/** 応答を JSON-RPC の形で返す。app/ の、道具より手前の確かめでも使う */
export function respond(c: Context, { status, body }: Answer): Response {
  return body ? c.json(body, status) : c.body(null, status);
}

/** `/mcp` に置く。セッションの Cookie では使えない */
export function mcpRoutes() {
  const routes = new Hono<{ Variables: McpVariables }>();
  routes.post('/', async (c) => {
    const answering = answerMcp(c.var.mcp, {
      header: (name) => c.req.header(name),
      body: () => c.req.text(),
    });
    // 相手が答えを待たずに切っても、使った記録を書くところまで続ける
    c.executionCtx.waitUntil(answering.catch(() => undefined));
    const answer = await answering;
    if (answer !== 'unauthenticated') return respond(c, answer);
    return c.json({ error: 'unauthenticated' }, 401, { 'WWW-Authenticate': 'Bearer' });
  });
  // SSE とセッションは持たない
  routes.all('/', (c) => {
    c.header('Allow', 'POST');
    return respond(c, failure(405, ERROR.server, 'Method not allowed'));
  });
  return routes;
}
