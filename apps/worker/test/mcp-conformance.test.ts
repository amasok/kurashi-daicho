// 自作の /mcp が、公式の SDK と食い違わないこと。同じ要求を両方に送って、答えを比べる
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  createMcpHandler,
  isLegacyRequest,
  Server as SdkServer,
  ProtocolError,
  SUPPORTED_PROTOCOL_VERSIONS,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { META } from '@torisetsu/contract/mcp';
import { beforeAll, describe, expect, it } from 'vitest';
import { EARLIER_VERSIONS } from '../src/contexts/agent/http/json-rpc.ts';
import { toolsFor } from '../src/contexts/agent/http/tools.ts';
import {
  addProduct,
  type Agent,
  CURRENT,
  current,
  envelope,
  type Headers,
  headersOf,
  ORIGIN,
  rpc,
  setUp,
} from './support/mcp.ts';

const INFO = { name: 'torisetsu', title: 'くらし台帳', version: 'dev' };
const RESULT = { content: [{ type: 'text' as const, text: 'same' }] };

function sdkServer() {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- 応答の形を細かく決めるので、下の層を使う
  const server = new SdkServer(INFO, {
    capabilities: { tools: {} },
    cacheHints: { 'tools/list': { ttlMs: 0, cacheScope: 'private' } },
  });
  server.setRequestHandler('tools/list', () => ({
    tools: toolsFor(
      { canAdd: true, canDelete: false, hasShared: false, reachesPeople: false },
      { reminders: null },
    ) as never,
  }));
  server.setRequestHandler('tools/call', ({ params: { name } }) => {
    if (name === 'find_products') return server.projectCallToolResult(RESULT, undefined);
    throw new ProtocolError(-32602, 'Invalid params');
  });
  return server;
}

/** 前の版は状態なしの transport、いまの版は createMcpHandler で、どちらも 1 つの JSON で答える */
async function askSdk(body: string, headers: Headers): Promise<Response> {
  const request = () =>
    new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: headersOf(headers), body });
  if (await isLegacyRequest(request())) {
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await sdkServer().connect(transport);
    return transport.handleRequest(request());
  }
  const handler = createMcpHandler(sdkServer, {
    legacy: 'reject',
    responseMode: 'json',
    logger: {},
  });
  return handler.fetch(request());
}

/** 比べるところ。エラーの文は、SDK が入力の値を入れるので比べない */
async function shapeOf(response: Response) {
  const text = await response.text();
  const type = response.headers.get('Content-Type');
  if (text === '') return { status: response.status, type, body: null };
  const body = JSON.parse(text) as { error?: { code: number }; result?: { content?: unknown } };
  if (body.result?.content) body.result.content = RESULT.content;
  const { error, ...rest } = body;
  return { status: response.status, type, body: error ? { ...rest, error: error.code } : rest };
}

const initialize = (protocolVersion: unknown, extra: object = {}) =>
  rpc('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
    ...extra,
  });
const notify = (method: string, params?: object) => ({
  jsonrpc: '2.0',
  method,
  ...(params && { params }),
});
const CALL = { name: 'find_products', arguments: {} };
/** いまの版の、要求ごとの名乗りを変えたもの */
const claiming = (version: unknown, headers: Headers = {}) =>
  current('tools/list', { _meta: envelope(version) }, headers);
const without = (key: string) =>
  Object.fromEntries(Object.entries(envelope()).filter(([name]) => name !== key));

type Case = readonly [name: string, body: unknown, headers?: Headers];

const EARLIER: Case[] = [
  ...[...EARLIER_VERSIONS, '1999-01-01', CURRENT].map((version): Case => [
    `initialize ${version}`,
    initialize(version),
  ]),
  [
    'initialize と前の版のヘッダ',
    initialize('2025-11-25'),
    { 'MCP-Protocol-Version': '2025-11-25' },
  ],
  [
    'initialize と知らない版のヘッダ',
    initialize('2025-11-25'),
    { 'MCP-Protocol-Version': '1999-01-01' },
  ],
  ['initialize といまの版のヘッダ', initialize(CURRENT), { 'MCP-Protocol-Version': CURRENT }],
  ['initialize の params なし', rpc('initialize')],
  ['initialize の版が文字列でない', initialize(5)],
  ['initialize の相手の名前なし', initialize('2025-11-25', { clientInfo: undefined })],
  ['initialized の知らせ', notify('notifications/initialized')],
  [
    '版のヘッダが付いた知らせ',
    notify('notifications/initialized'),
    { 'MCP-Protocol-Version': '2025-06-18' },
  ],
  [
    '知らない版の知らせ',
    notify('notifications/initialized'),
    { 'MCP-Protocol-Version': '1999-01-01' },
  ],
  ['取り消しの知らせ', notify('notifications/cancelled', { requestId: 1 })],
  ['知らない知らせ', notify('notifications/unknown')],
  ['ping', rpc('ping')],
  ['文字列の ID', rpc('ping', undefined, 'a')],
  ['空の文字列の ID', rpc('ping', undefined, '')],
  ['知らない版のヘッダ', rpc('ping'), { 'MCP-Protocol-Version': '1999-01-01' }],
  ['道具の一覧', rpc('tools/list'), { 'MCP-Protocol-Version': '2025-11-25' }],
  ['版のヘッダのない道具の一覧', rpc('tools/list', {})],
  ['道具の一覧の、形の違う cursor', rpc('tools/list', { cursor: 5 })],
  ['道具', rpc('tools/call', CALL), { 'MCP-Protocol-Version': '2025-11-25' }],
  ['引数のない道具', rpc('tools/call', { name: 'find_products' })],
  ['知らない道具', rpc('tools/call', { name: 'unknown' })],
  ['名前のない道具', rpc('tools/call', {})],
  ['params のない道具', rpc('tools/call')],
  ['引数が文字列の道具', rpc('tools/call', { ...CALL, arguments: 'x' })],
  ['引数が配列の道具', rpc('tools/call', { ...CALL, arguments: [] })],
  ['引数が null の道具', rpc('tools/call', { ...CALL, arguments: null })],
  ['知らない方法', rpc('unknown/method')],
  ['名乗りのない server/discover', rpc('server/discover')],
  ['resources/list', rpc('resources/list')],
  ['Accept が JSON だけ', rpc('ping'), { Accept: 'application/json' }],
  ['Accept が */*', rpc('ping'), { Accept: '*/*' }],
  ['Accept なし', rpc('ping'), { Accept: null }],
  ['セッションの ID', rpc('ping'), { 'Mcp-Session-Id': 'a' }],
];

const NOW: Case[] = [
  ['server/discover', ...current('server/discover')],
  ['道具の一覧', ...current('tools/list')],
  ['道具の一覧の、形の違う cursor', ...current('tools/list', { cursor: 5 })],
  ['道具', ...current('tools/call', CALL)],
  ['知らない道具', ...current('tools/call', { name: 'unknown' })],
  ['名前のない道具', ...current('tools/call')],
  ['引数が文字列の道具', ...current('tools/call', { ...CALL, arguments: 'x' })],
  ['知らない方法', ...current('unknown/method')],
  ['ping', ...current('ping')],
  ['名乗りのある initialize', ...current('initialize')],
  ['Accept なし', ...current('tools/list', {}, { Accept: null })],
  ['Mcp-Method なし', ...current('tools/list', {}, { 'Mcp-Method': null })],
  ['違う Mcp-Method', ...current('tools/list', {}, { 'Mcp-Method': 'tools/call' })],
  ['Mcp-Name なし', ...current('tools/call', CALL, { 'Mcp-Name': null })],
  ['違う Mcp-Name', ...current('tools/call', CALL, { 'Mcp-Name': 'get_product' })],
  [
    'base64 の Mcp-Name',
    ...current('tools/call', CALL, { 'Mcp-Name': `=?base64?${btoa(CALL.name)}?=` }),
  ],
  ['壊れた base64 の Mcp-Name', ...current('tools/call', CALL, { 'Mcp-Name': '=?base64?!!?=' })],
  ['要らない Mcp-Name', ...current('tools/list', {}, { 'Mcp-Name': 'x' })],
  ['版のヘッダなし', ...current('tools/list', {}, { 'MCP-Protocol-Version': null })],
  ['版のヘッダが前の版', ...current('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' })],
  ['先の版', ...claiming('2099-01-01', { 'MCP-Protocol-Version': '2099-01-01' })],
  ['先の版で、ヘッダなし', ...claiming('2099-01-01', { 'MCP-Protocol-Version': null })],
  ['先の版と、いまの版のヘッダ', ...claiming('2099-01-01')],
  ['前の版の名乗り', ...claiming('2025-11-25', { 'MCP-Protocol-Version': '2025-11-25' })],
  ['文字列でない版', ...claiming(5)],
  ['相手のできることがない', ...current('tools/list', { _meta: without(META.capabilities) })],
  ['相手の名前がない', ...current('tools/list', { _meta: without(META.clientInfo) })],
  [
    '相手の名前の形が違う',
    ...current('tools/list', { _meta: { ...envelope(), [META.clientInfo]: 'x' } }),
  ],
  ['ヘッダだけの名乗り', rpc('tools/list'), { 'MCP-Protocol-Version': CURRENT }],
  ['ヘッダだけの先の版', rpc('tools/list'), { 'MCP-Protocol-Version': '2099-01-01' }],
  ['空の _meta', rpc('tools/list', { _meta: {} }), { 'MCP-Protocol-Version': CURRENT }],
  ['知らせ', notify('notifications/cancelled', { requestId: 1, _meta: envelope() })],
  ['ヘッダだけの知らせ', notify('notifications/initialized'), { 'MCP-Protocol-Version': CURRENT }],
  [
    'Mcp-Method の違う知らせ',
    notify('notifications/initialized'),
    { 'MCP-Protocol-Version': CURRENT, 'Mcp-Method': 'x' },
  ],
  ['先の版の知らせ', notify('notifications/initialized', { _meta: envelope('2099-01-01') })],
  ['文字列でない版の知らせ', notify('notifications/initialized', { _meta: envelope(5) })],
];

const MALFORMED: Case[] = [
  ['壊れた JSON', '{"jsonrpc":'],
  ['空の本文', ''],
  ['null', null],
  ['数', 1],
  ['空のオブジェクト', {}],
  ['空の配列', []],
  ['jsonrpc なし', { id: 1, method: 'ping' }],
  ['違う jsonrpc', { ...rpc('ping'), jsonrpc: '1.0' }],
  ['method なし', { jsonrpc: '2.0', id: 1 }],
  ['文字列でない method', { jsonrpc: '2.0', id: 1, method: 5 }],
  ['知らない項目', { ...rpc('ping'), extra: 1 }],
  ['null の ID', rpc('ping', undefined, null)],
  ['小数の ID', rpc('ping', undefined, 1.5)],
  ['オブジェクトの ID', rpc('ping', undefined, {})],
  ['配列の params', rpc('tools/list', [])],
  ['null の params', rpc('tools/list', null)],
  ['文字列の _meta', rpc('tools/list', { _meta: 'x' })],
  ['いまの版の配列', [current('tools/list')[0]], { 'MCP-Protocol-Version': CURRENT }],
  ['違う Content-Type', rpc('ping'), { 'Content-Type': 'text/plain' }],
  ['似た Content-Type', rpc('ping'), { 'Content-Type': 'application/jsonp' }],
  [
    '文字の種類の付いた Content-Type',
    rpc('ping'),
    { 'Content-Type': 'application/json; charset=utf-8' },
  ],
  ['いまの版の、違う Content-Type', ...current('tools/list', {}, { 'Content-Type': 'text/plain' })],
];

describe('状態の番号・Content-Type・JSON の形が、公式の SDK と同じ', () => {
  let agent: Agent;
  beforeAll(() => {
    expect(EARLIER_VERSIONS).toEqual(SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v < CURRENT));
  });

  it.each([
    ['前の版', EARLIER],
    ['いまの版', NOW],
    ['形の違うもの', MALFORMED],
  ])('%s', async (_, cases) => {
    ({ agent } = await setUp());
    for (const [name, body, headers = {}] of cases) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      const [ours, theirs] = [await agent.send(text, headers), await askSdk(text, headers)];
      expect([name, await shapeOf(ours)]).toEqual([name, await shapeOf(theirs)]);
    }
  });

  it('知らない版への答えの、版を選び直すための値も同じ', async () => {
    ({ agent } = await setUp());
    const [body, headers] = claiming('2099-01-01', { 'MCP-Protocol-Version': '2099-01-01' });
    const dataOf = async (response: Response) =>
      (await response.json<{ error: { data: unknown } }>()).error.data;
    expect(await dataOf(await agent.send(body, headers))).toEqual(
      await dataOf(await askSdk(JSON.stringify(body), headers)),
    );
  });
});

describe('わざと変えた所', () => {
  it('SDK がまとめて動かす配列・受け取るだけの答え・流し続ける方法は、断る', async () => {
    const { agent } = await setUp();
    const statuses = async (body: unknown, headers: Headers = {}) => {
      const text = JSON.stringify(body);
      const theirs = await askSdk(text, headers);
      await theirs.body?.cancel();
      return [(await agent.send(text, headers)).status, theirs.status];
    };
    // 1 つの要求で、回数の上限をすり抜けられるため
    expect(await statuses([rpc('ping'), rpc('ping', undefined, 2)])).toEqual([400, 200]);
    // こちらからは何も聞かないので、答えが届くことはない
    expect(await statuses({ jsonrpc: '2.0', id: 1, result: {} })).toEqual([400, 202]);
    // SSE を持たないので、ない方法にする
    const listen = current('subscriptions/listen', { notifications: {} });
    expect(await statuses(...listen)).toEqual([404, 200]);
  });

  it('日付の形でない版は、値を返さない', async () => {
    const { agent } = await setUp();
    const response = await agent.send(...claiming('secret', { 'MCP-Protocol-Version': 'secret' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: -32022, data: { supported: [CURRENT], requested: 'unknown' } },
    });
  });
});

describe('公式のクライアント', () => {
  it.each([
    ['2025-11-25', { mode: 'legacy' as const }],
    [CURRENT, { mode: { pin: CURRENT } }],
    [CURRENT, { mode: 'auto' as const }],
  ])(
    '%s でつながり、道具の一覧と製品を受け取り、足す (%j)',
    async (version, versionNegotiation) => {
      const { server, account, library, made } = await setUp();
      const id = await addProduct(library, account, { price: 9_800 });
      const client = new Client({ name: 'test', version: '1' }, { versionNegotiation });
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${made.text}` } },
        fetch: (_url, init) => server.fetch('/mcp', init as RequestInit),
      });
      await client.connect(transport);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);

      const { tools } = await client.listTools();
      expect(tools.map(({ name, annotations }) => [name, annotations?.readOnlyHint])).toEqual([
        ['find_products', true],
        ['get_product', true],
        ['add_product', false],
        ['record_purchase', false],
        ['record_stock', false],
        ['record_care', false],
        ['record_fuel', false],
        ['record_trade', false],
        ['record_stock_split', false],
        ['set_fund_plan', false],
        ['update_product', false],
        ['list_stale_assets', true],
        ['update_assets', false],
        ['update_prices', false],
      ]);
      const found = await client.callTool({
        name: 'find_products',
        arguments: { query: '加湿器' },
      });
      expect(JSON.stringify(found.content)).toContain(id);
      const detail = await client.callTool({ name: 'get_product', arguments: { id } });
      expect(JSON.stringify(detail.content)).toContain('9800');
      const added = await client.callTool({ name: 'add_product', arguments: { name: 'ケトル' } });
      expect(JSON.stringify(added.content)).toContain('added\\":true');
      await client.close();
    },
  );

  it('使えないトークンでは、つながらない', async () => {
    const { server } = await setUp();
    const paths: string[] = [];
    const client = new Client({ name: 'test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer trs_${'A'.repeat(43)}` } },
      fetch: (url, init) => {
        const { pathname } = new URL(url);
        paths.push(pathname);
        return server.fetch(pathname, init as RequestInit);
      },
    });
    await expect(client.connect(transport)).rejects.toThrow();
    expect(new Set(paths)).toEqual(new Set(['/mcp']));
  });
});
