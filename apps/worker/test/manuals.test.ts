// 説明書の PDF を取ってくる (docs/stage-4.md の 4-5)。取得元も製品も架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readOwnDomains } from '../src/app/settings.ts';
import { Browser, count, dump, expectError } from './support/client.ts';
import {
  addProduct,
  type Agent,
  beforeWrite,
  connect,
  Agent as AgentClient,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY, runDaily } from './support/reset.ts';
import { lengthy, PDF_URL, pdfOf, redirect, serve, serveSites } from './support/site.ts';

const MANUALS = '/api/library/manuals';
const MAX = 30_000_000;
const KETTLE = { name: '架空のケトル', model: 'KT-1' };

let logged: () => string;
beforeEach(() => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  logged = () => JSON.stringify(spies.flatMap(({ mock }) => mock.calls));
});

const fetches = async () =>
  (await env.DB.prepare('SELECT sum(fetches) AS n FROM manual_fetches').first<{ n: number }>())?.n;
const refusal = (reason: string, retryable = false) => ({
  error: 'manual_refused',
  reason,
  retryable,
});

interface Result {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly manualProblem?: string;
  readonly manualMessage?: string;
  readonly message?: string;
  readonly product: { readonly id: string; readonly version: number; readonly manual: string };
}
const add = (agent: Agent, input: object) =>
  agent.read<Result>('add_product', { ...KETTLE, manualUrl: PDF_URL, ...input });
const update = (agent: Agent, input: object) =>
  agent.read<Result>('update_product', { manualUrl: PDF_URL, ...input });

describe('端末に流す', () => {
  it('PDF をそのまま流す。画面として開けず、Cookie も利用者の情報も取得元に送らない', async () => {
    const { browser } = await setUp();
    const bytes = pdfOf(200_000);
    const requests = serveSites({
      [PDF_URL]: () => redirect('/moved.pdf'),
      'https://manuals.example.com/moved.pdf': serve(bytes),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'content-length': '200000',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(requests).toHaveLength(2);
    for (const { request, init } of requests) {
      expect(init?.redirect).toBe('manual');
      expect(Object.fromEntries(request.headers)).toEqual({
        accept: 'application/pdf',
        'accept-encoding': 'identity',
      });
    }
    expect(await fetches()).toBe(1);
    expect(logged()).not.toContain('manuals.example.com');
    expect(await dump()).not.toContain('manuals.example.com');
  });

  it.each([
    'http://manuals.example.com/a.pdf',
    'https://127.0.0.1/a.pdf',
    'https://2130706433/a.pdf',
    'https://[::1]/a.pdf',
    'https://localhost./a.pdf',
    'https://nas.local/a.pdf',
    'https://manuals.example.com:8443/a.pdf',
    'https://user:pass@manuals.example.com/a.pdf',
    // このアプリ
    'https://torisetsu.example/a.pdf',
    'https://dev.torisetsu.example./a.pdf',
  ])('行ってはいけない所には、直接でも、転送の先でも行かない: %s', async (url) => {
    const { browser } = await setUp();
    const requests = serveSites({ [PDF_URL]: () => redirect(url) });
    const direct = await browser.post(MANUALS, { url });
    expect([direct.status, await direct.json()]).toEqual([422, refusal('unreachable')]);
    expect(requests).toHaveLength(0);
    // 行かないので、1 日の回数を減らさない
    expect(await count('manual_fetches')).toBe(0);
    const moved = await browser.post(MANUALS, { url: PDF_URL });
    expect([moved.status, await moved.json()]).toEqual([422, refusal('unreachable')]);
    expect(requests.map(({ request }) => request.url)).toEqual([PDF_URL]);
  });

  it('転送は 3 回までたどり、4 回目はたどらない', async () => {
    const { browser } = await setUp();
    const at = (step: number) => `https://manuals.example.com/${String(step)}`;
    const requests = serveSites({
      ...Object.fromEntries(
        [301, 303, 307, 308].map((status, step) => [
          at(step),
          () => redirect(at(step + 1), status),
        ]),
      ),
      [at(4)]: serve(pdfOf(100)),
    });
    expect((await browser.post(MANUALS, { url: at(1) })).status).toBe(200);
    expect(requests).toHaveLength(4);
    const response = await browser.post(MANUALS, { url: at(0) });
    expect([response.status, await response.json()]).toEqual([422, refusal('unreachable')]);
    expect(requests).toHaveLength(8);
  });

  it('圧縮して返すときだけ大きさを付けない取得元には、転送の先に、範囲で頼み直す', async () => {
    const { browser } = await setUp();
    const bytes = pdfOf(200_000);
    const last = 'https://manuals.example.com/moved.pdf';
    const requests = serveSites({
      [PDF_URL]: () => redirect('/moved.pdf'),
      [last]: (request) =>
        request.headers.get('Range') === 'bytes=0-'
          ? new Response(bytes, {
              status: 206,
              headers: { 'Content-Range': 'bytes 0-199999/200000' },
            })
          : lengthy(bytes, null, { 'Content-Encoding': 'gzip' }),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Length')).toBe('200000');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(requests.map(({ request }) => request.url)).toEqual([PDF_URL, last, last]);
    // 頼み直しは、1 日の回数に数えない
    expect(await fetches()).toBe(1);
  });

  it.each<[string, string, number, string]>([
    ['途中までの範囲', 'bytes 0-49/100', 206, 'unknown_size'],
    ['全体の大きさが分からない範囲', 'bytes 0-99/*', 206, 'unknown_size'],
    ['大きすぎる', `bytes 0-${String(MAX)}/${String(MAX + 1)}`, 206, 'too_large'],
    ['範囲を断る', 'bytes */100', 416, 'unknown_size'],
  ])('範囲で頼み直しても受け取らない: %s', async (_name, range, status, reason) => {
    const { browser } = await setUp();
    const requests = serveSites({
      [PDF_URL]: (request) =>
        request.headers.has('Range')
          ? new Response(pdfOf(100), { status, headers: { 'Content-Range': range } })
          : lengthy(pdfOf(100), null),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect([response.status, await response.json()]).toEqual([422, refusal(reason)]);
    expect(requests).toHaveLength(2);
  });

  const pdf = pdfOf(100);
  it.each<[string, () => Response, string, boolean]>([
    ['大きすぎる', () => lengthy(pdf, MAX + 1), 'too_large', false],
    ['長さがない', () => lengthy(pdf, null), 'unknown_size', false],
    ['圧縮された', () => lengthy(pdf, 100, { 'Content-Encoding': 'br' }), 'unknown_size', false],
    [
      'HTML',
      () => lengthy(new TextEncoder().encode('<html>'), 6, { 'Content-Type': 'application/pdf' }),
      'not_pdf',
      false,
    ],
    ['印の途中で終わる', () => lengthy(pdfOf(4), 4), 'not_pdf', false],
    ['空', () => new Response(null), 'not_pdf', false],
    ['ない', () => new Response('x', { status: 404 }), 'not_found', false],
    ['断る', () => new Response('x', { status: 403 }), 'unreachable', false],
    ['行き先のない転送', () => new Response(null, { status: 302 }), 'unreachable', false],
    ['一部だけ', () => new Response(pdf, { status: 206 }), 'unreachable', false],
    ['混んでいる', () => new Response('x', { status: 429 }), 'unreachable', true],
    ['壊れている', () => new Response('x', { status: 503 }), 'unreachable', true],
    [
      'つながらない',
      () => {
        throw new Error('ひみつ');
      },
      'unreachable',
      true,
    ],
  ])('取得元のせいなら 422: %s', async (_, answer, reason, retryable) => {
    const { browser } = await setUp();
    serveSites({ [PDF_URL]: answer });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect([response.status, await response.json()]).toEqual([422, refusal(reason, retryable)]);
    expect(logged()).toBe('[]');
  });

  it('30 MB ちょうどは流す', async () => {
    const { browser } = await setUp();
    serveSites({ [PDF_URL]: serve(pdfOf(MAX)) });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect((await response.arrayBuffer()).byteLength).toBe(MAX);
  });

  it.each([
    ['短い', 99],
    ['長い', 101],
  ])('言われた長さより%sと、最後まで届いたことにしない', async (_, length) => {
    const { browser } = await setUp();
    serveSites({ [PDF_URL]: () => lengthy(pdfOf(length), 100) });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    await expect(response.arrayBuffer()).rejects.toThrow();
    expect(logged()).toBe('[]');
  });

  it('始まらない応答は、10 秒で切る', async () => {
    const { browser } = await setUp();
    let started: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (started = resolve));
    vi.spyOn(globalThis, 'fetch').mockImplementation((_, init) => {
      started();
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const response = browser.post(MANUALS, { url: PDF_URL });
      await reached;
      vi.advanceTimersByTime(10_000);
      expect(await (await response).json()).toEqual(refusal('unreachable', true));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('だれでも使える中継にしない', () => {
  it('開いたセッションがなければ取りに行かず、数えない', async () => {
    const { server, browser, sent } = await setUp();
    const stranger = new Browser(server);
    const reader = new Browser(server);
    await reader.signIn(sent);
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    await expectError(await stranger.post(MANUALS, { url: PDF_URL }), 401, 'unauthenticated');
    expect((await reader.post(MANUALS, { url: PDF_URL })).status).toBe(403);
    // ほかのサイトの画面から
    const forged = await browser.post(
      MANUALS,
      { url: PDF_URL },
      { Origin: 'https://evil.example' },
    );
    expect(forged.status).toBe(403);
    for (const body of [{}, { url: 1 }, { url: '' }, { url: PDF_URL, method: 'PUT' }]) {
      await expectError(await browser.post(MANUALS, body), 400, 'invalid_request');
    }
    expect(requests).toHaveLength(0);
    expect(await count('manual_fetches')).toBe(0);
  });

  it('エージェントをつなぐ機能が切なら、ない', async () => {
    const { server, browser } = await setUp();
    server.env.AGENT_ENABLED = 'false';
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    expect((await browser.post(MANUALS, { url: PDF_URL })).status).toBe(404);
    expect(requests).toHaveLength(0);
  });

  it('1 日の上限に達したら、同時に来ても取りに行かない。次の日はまた使え、前の日の行は消える', async () => {
    const { server, browser } = await setUp({ MANUAL_FETCH_DAILY_LIMIT: '2' });
    await env.DB.prepare('UPDATE sessions SET expires_at = expires_at * 2').run();
    const requests = serveSites({ [PDF_URL]: () => new Response(null, { status: 404 }) });
    const statuses = await Promise.all(
      Array.from({ length: 5 }, async () => (await browser.post(MANUALS, { url: PDF_URL })).status),
    );
    expect(statuses.sort()).toEqual([422, 422, 429, 429, 429]);
    await expectError(await browser.post(MANUALS, { url: PDF_URL }), 429, 'daily_limit_reached');
    expect(requests).toHaveLength(2);
    server.time += DAY;
    expect((await browser.post(MANUALS, { url: PDF_URL })).status).toBe(422);
    expect(await count('manual_fetches')).toBe(2);
    await runDaily(server, server.time);
    expect(await count('manual_fetches')).toBe(1);
  });

  it('1 回で書くのは 1 行。断るときは書かない', async () => {
    const { server, browser } = await setUp({ MANUAL_FETCH_DAILY_LIMIT: '2' });
    serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    for (const expected of [1, 1, 0]) {
      const { DB, written } = meteredD1(env.DB);
      server.env.DB = DB;
      await (await browser.post(MANUALS, { url: PDF_URL })).arrayBuffer();
      expect(written()).toBe(expected);
    }
  });
});

describe('エージェントが URL を渡す', () => {
  it('先頭だけを確かめて、found と、これから作る書類の ID を書く。説明書は、まだない', async () => {
    const { account, agent } = await setUp();
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(5000)) });
    const { added, product, manualProblem } = await add(agent, {});
    expect([added, product.manual, manualProblem]).toEqual([true, 'found', undefined]);
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.request.headers ?? [])).toEqual({
      accept: 'application/pdf',
      'accept-encoding': 'identity',
      range: 'bytes=0-1023',
    });
    const record = await openRecord(account, product.id);
    expect(record.manual).toEqual({
      status: 'found',
      url: PDF_URL,
      documentId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
    });
    expect(record.agent?.unchecked).toContain('manual');
    const { products } = await agent.read('find_products', { waitingForManual: true });
    expect(products).toMatchObject([{ id: product.id, manual: 'found' }]);
    // 平文は残らない
    expect(logged() + (await dump())).not.toContain('manuals.example.com');
    expect(await count('manual_fetches')).toBe(0);
  });

  it('範囲の指定に答えない取得元からは、先頭だけを読んで切る', async () => {
    const { agent } = await setUp();
    const cancelled = vi.fn();
    serveSites({
      [PDF_URL]: () =>
        lengthy(
          new ReadableStream({
            start: (controller) => {
              controller.enqueue(pdfOf(1000));
            },
            cancel: cancelled,
          }),
          MAX,
        ),
    });
    expect((await add(agent, {})).product.manual).toBe('found');
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each<[string, () => Response]>([
    ['not_found', () => new Response('ひみつ', { status: 410 })],
    ['not_pdf', () => lengthy(new TextEncoder().encode('<title>ひみつ'), 30)],
    [
      'too_large',
      () =>
        new Response(pdfOf(1024), {
          status: 206,
          headers: { 'Content-Range': `bytes 0-1023/${String(MAX + 1)}` },
        }),
    ],
    [
      'unknown_size',
      () =>
        new Response(pdfOf(1024), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-1023/*' },
        }),
    ],
    ['unreachable', () => new Response('ひみつ', { status: 503 })],
    ['unreachable', () => redirect('https://himitsu.internal/')],
  ])('だめでも製品は足し、決まった理由だけを返す: %s', async (reason, answer) => {
    const { account, agent } = await setUp();
    serveSites({ [PDF_URL]: answer });
    const result = await add(agent, {});
    expect(result).toMatchObject({
      added: true,
      manualProblem: reason,
      product: { manual: 'none' },
    });
    // 乱数の ID には、状態の番号と同じ並びが入りうる
    const shown = JSON.stringify(result).replaceAll(result.product.id, '');
    expect(shown).not.toMatch(/ひみつ|himitsu|internal|50\d|410|example\.com/);
    expect((await openRecord(account, result.product.id)).manual).toEqual({ status: 'not-found' });
  });

  it('引数・許可・似たものの確かめが済むまで、外を見に行かない。書き直しても 1 度だけ', async () => {
    const made = await setUp();
    const { server, browser, account, library, agent } = made;
    const reader = new AgentClient(
      server,
      (await connect(browser, account, { canAdd: false })).text,
    );
    await addProduct(library, account, { name: KETTLE.name });
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    expect((await add(agent, {})).added).toBe(false);
    expect((await agent.result('add_product', { name: '', manualUrl: PDF_URL })).isError).toBe(
      true,
    );
    expect(
      await (await reader.call('add_product', { ...KETTLE, manualUrl: PDF_URL })).json(),
    ).toHaveProperty('error');
    expect(requests).toHaveLength(0);
    beforeWrite(made, (attempt) =>
      attempt === 1 ? addProduct(library, account, { name: '別の品' }) : Promise.resolve(),
    );
    expect((await add(agent, { name: '架空の鍋', model: 'NB-1' })).added).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('説明書のリンクも渡されたら、リンクを残し、見に行かずにそう返す', async () => {
    const { agent } = await setUp();
    const requests = serveSites({});
    const links = [{ type: 'manual', name: '説明書', url: 'https://example.com/m' }];
    expect(await add(agent, { links })).toMatchObject({
      manualProblem: 'already_attached',
      product: { manual: 'attached' },
    });
    expect(requests).toHaveLength(0);
  });

  it('後から渡せる。送り直しは何も変えず、見にも行かない', async () => {
    const { account, library, agent } = await setUp();
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    const id = await addProduct(library, account);
    // 版が違えば、見に行かない
    expect((await update(agent, { id, version: 9 })).updated).toBe(false);
    expect(requests).toHaveLength(0);
    expect(await update(agent, { id, version: 1 })).toMatchObject({
      updated: true,
      product: { version: 2, manual: 'found' },
    });
    const { manual, agent: mark } = await openRecord(account, id);
    expect(mark?.unchecked).toEqual(['manual']);
    for (const version of [1, 2]) {
      expect((await update(agent, { id, version })).updated).toBe(false);
    }
    expect(requests).toHaveLength(1);
    expect((await openRecord(account, id)).manual).toEqual(manual);
  });

  it('だめな URL では、いまの状態を変えない。ほかに直した所は書く', async () => {
    const { account, library, agent } = await setUp();
    const bad = 'https://manuals.example.com/none.pdf';
    serveSites({ [bad]: () => new Response(null, { status: 404 }), [PDF_URL]: serve(pdfOf(99)) });
    const manual = { status: 'found', url: PDF_URL, documentId: crypto.randomUUID() };
    const id = await addProduct(library, account, { manual });
    expect(await update(agent, { id, version: 1, manualUrl: bad })).toMatchObject({
      updated: false,
      manualProblem: 'not_found',
      product: { version: 1 },
    });
    expect(await update(agent, { id, version: 1, manualUrl: bad, price: 100 })).toMatchObject({
      updated: true,
      manualProblem: 'not_found',
      product: { manual: 'found', price: 100 },
    });
    expect((await openRecord(account, id)).manual).toEqual(manual);
  });

  it('取ってこられなかった同じ URL も、確かめ直して待たせられる', async () => {
    const { account, library, agent } = await setUp();
    serveSites({ [PDF_URL]: serve(pdfOf(99)) });
    const id = crypto.randomUUID();
    const manual = { status: 'failed', url: PDF_URL, documentId: id, reason: 'unreachable' };
    await library.write(id, 0, { record: await sealProduct(account, id, newProduct({ manual })) });
    const { products } = await agent.read('find_products', { waitingForManual: true });
    expect(products).toMatchObject([{ manual: 'failed' }]);
    expect(await update(agent, { id, version: 1 })).toMatchObject({ product: { manual: 'found' } });
  });
});

it.each([
  ['torisetsu.apps.example', 'apps.example'],
  ['torisetsu-dev.apps.example', 'apps.example'],
  ['torisetsu.example', 'torisetsu.example'],
])('%s で動いていれば、%s とその下には行かない', (host, domain) => {
  const settings = {
    ...env,
    PASSKEY_RP_ID: host,
    PASSKEY_ORIGINS: `https://${host}`,
  } as unknown as Env;
  expect(readOwnDomains(settings)).toEqual([domain]);
});
