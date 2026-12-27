// 説明書を取ってくる API と manualUrl を、壊しにいく。取得元も製品も架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectError, dump } from './support/client.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  openRecord,
  sealProduct,
  newProduct,
  setUp,
} from './support/mcp.ts';
import { lengthy, PDF_URL, pdfOf, redirect, serve, serveSites } from './support/site.ts';

const MANUALS = '/api/library/manuals';
const MAX = 30_000_000;
const HOST = 'https://manuals.example.com';

let logged: () => string;
beforeEach(() => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  logged = () => JSON.stringify(spies.flatMap(({ mock }) => mock.calls));
});

const refusal = (reason: string, retryable = false) => ({
  error: 'manual_refused',
  reason,
  retryable,
});
const fetches = async () =>
  (await env.DB.prepare('SELECT sum(fetches) AS n FROM manual_fetches').first<{ n: number }>())
    ?.n ?? 0;

interface Result {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly manualProblem?: string;
  readonly message?: string;
  readonly product: { readonly id: string; readonly version: number; readonly manual: string };
}

describe('行き先のすり抜け', () => {
  it.each([
    'https://１２７.０.０.１/a.pdf',
    'https://127。0。0。1/a.pdf',
    'https://ｌｏｃａｌｈｏｓｔ/a.pdf',
    'https://%6c%6f%63%61%6c%68%6f%73%74/a.pdf',
    'https://127.1/a.pdf',
    'https://0x7f.0.0.1/a.pdf',
    'https://0177.0.0.1./a.pdf',
    'https://[::ffff:127.0.0.1]/a.pdf',
    'https://[0:0:0:0:0:0:0:1]/a.pdf',
    'https://a.localhost/a.pdf',
    'https://nas.HOME.ARPA../a.pdf',
    'https://db.internal%2e/a.pdf',
    'https://TORISETSU.Example/a.pdf',
    'https://torisetsu。example/a.pdf',
    `${HOST}/${'a'.repeat(2000 - HOST.length)}`,
  ])('直接は取りに行かない: %s', async (url) => {
    const { browser } = await setUp();
    const requests = serveSites({});
    const response = await browser.post(MANUALS, { url });
    expect([response.status, await response.json()]).toEqual([422, refusal('unreachable')]);
    expect(requests).toHaveLength(0);
  });

  it.each([
    '//127.0.0.1/a.pdf',
    '\\\\127.0.0.1\\a.pdf',
    '/\\localhost/a.pdf',
    '//torisetsu.example./a.pdf',
    '//manuals.example.com:8443/a.pdf',
    '//user@manuals.example.com/a.pdf',
    'https://:secret@manuals.example.com/a.pdf',
    'http://manuals.example.com/a.pdf',
    'data:application/pdf,%25PDF-1.7',
    'file:///etc/hosts',
    `/${'a'.repeat(2000)}`,
  ])('転送先が行けない所なら、そこへは行かない: %s', async (location) => {
    const { browser } = await setUp();
    const requests = serveSites({ [PDF_URL]: () => redirect(location) });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect([response.status, await response.json()]).toEqual([422, refusal('unreachable')]);
    expect(requests.map(({ request }) => request.url)).toEqual([PDF_URL]);
    expect(logged()).toBe('[]');
  });

  it('転送のたびに Range と決まったヘッダだけを送り、相対の転送は 3 回目まで行く', async () => {
    const { agent } = await setUp();
    const requests = serveSites({
      [PDF_URL]: () => redirect('a/1'),
      [`${HOST}/a/1`]: () => redirect('../b', 301),
      [`${HOST}/b`]: () => redirect('?c=1', 307),
      [`${HOST}/b?c=1`]: serve(pdfOf(100)),
    });
    const result = await agent.read<Result>('add_product', {
      name: '架空のケトル',
      manualUrl: PDF_URL,
    });
    expect(result.product.manual).toBe('found');
    expect(requests).toHaveLength(4);
    for (const { request } of requests) {
      expect(Object.fromEntries(request.headers)).toEqual({
        accept: 'application/pdf',
        'accept-encoding': 'identity',
        range: 'bytes=0-1023',
      });
    }
  });

  it('転送が輪になっていても、4 回で止まる', async () => {
    const { browser } = await setUp();
    const requests = serveSites({ [PDF_URL]: () => redirect(PDF_URL) });
    expect((await browser.post(MANUALS, { url: PDF_URL })).status).toBe(422);
    expect(requests).toHaveLength(4);
  });
});

/** 1 かけらずつ届く本文 */
const pieces = (chunks: Uint8Array[], cancel?: () => void) =>
  new ReadableStream<Uint8Array>({
    pull: (controller) => {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    ...(cancel && { cancel }),
  });
const bytewise = (bytes: Uint8Array) => Array.from(bytes, (byte) => Uint8Array.of(byte));

describe('応答の境目', () => {
  it('先頭が 1 バイトずつ届いても、欠けも重なりもなく流す', async () => {
    const { browser } = await setUp();
    const bytes = pdfOf(64);
    serveSites({ [PDF_URL]: () => lengthy(pieces(bytewise(bytes)), 64) });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each(['30000001', '999999999999999', '9999999999999999', '-1', '1e3', '100, 100', '0x64', ''])(
    'Content-Length が %j なら流さない',
    async (length) => {
      const { browser } = await setUp();
      serveSites({
        [PDF_URL]: () =>
          new Response(pieces([pdfOf(100)]), { headers: { 'Content-Length': length } }),
      });
      const response = await browser.post(MANUALS, { url: PDF_URL });
      const tooLarge = length === '30000001' || length === '999999999999999';
      expect(await response.json()).toEqual(refusal(tooLarge ? 'too_large' : 'unknown_size'));
      expect(response.status).toBe(422);
    },
  );

  it.each([
    'bytes 0-1023/99999999999999999',
    'bytes 1-1023/5000',
    'bytes 0-1023/5000, bytes 0-1/5000',
    'items 0-1023/5000',
  ])('おかしな Content-Range は、大きさが分からないとする: %s', async (range) => {
    const { agent } = await setUp();
    serveSites({
      [PDF_URL]: () =>
        new Response(pdfOf(1024), { status: 206, headers: { 'Content-Range': range } }),
    });
    const result = await agent.read<Result>('add_product', {
      name: '架空のケトル',
      manualUrl: PDF_URL,
    });
    expect([result.manualProblem, result.product.manual]).toEqual(['unknown_size', 'none']);
  });

  it('確かめたときは小さいと言い、取るときに大きければ流さない', async () => {
    const { browser, agent } = await setUp();
    serveSites({
      [PDF_URL]: (request) =>
        request.headers.has('Range')
          ? new Response(pdfOf(1024), {
              status: 206,
              headers: { 'Content-Range': 'bytes 0-1023/2000' },
            })
          : lengthy(pdfOf(100), MAX + 1),
    });
    const result = await agent.read<Result>('add_product', {
      name: '架空のケトル',
      manualUrl: PDF_URL,
    });
    expect(result.product.manual).toBe('found');
    const response = await browser.post(MANUALS, { url: PDF_URL });
    expect(await response.json()).toEqual(refusal('too_large'));
  });

  it('受け取る側が途中で切ると、取得元の残りも止める', async () => {
    const { browser } = await setUp();
    let cancelled: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => (cancelled = resolve));
    let sent = 0;
    serveSites({
      [PDF_URL]: () =>
        lengthy(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              controller.enqueue(sent === 0 ? pdfOf(1000) : new Uint8Array(1000));
              sent += 1;
            },
            cancel: () => {
              cancelled();
            },
          }),
          MAX,
        ),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    await stopped;
    expect(sent).toBeLessThan(100);
    expect(logged()).toBe('[]');
  });

  it('受け取る側が 1 バイトも読まずに切っても、取得元を止める', async () => {
    const { browser } = await setUp();
    let cancelled: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => (cancelled = resolve));
    serveSites({
      [PDF_URL]: () =>
        lengthy(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              controller.enqueue(pdfOf(1000));
            },
            cancel: () => {
              cancelled();
            },
          }),
          MAX,
        ),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    await response.body?.cancel();
    await stopped;
    expect(logged()).toBe('[]');
  });

  it('途中で取得元が失敗しても、理由を外に出さない', async () => {
    const { browser } = await setUp();
    let pulls = 0;
    serveSites({
      [PDF_URL]: () =>
        lengthy(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              pulls += 1;
              if (pulls === 1) controller.enqueue(pdfOf(50));
              else controller.error(new Error('ひみつの理由'));
            },
          }),
          100,
        ),
    });
    const response = await browser.post(MANUALS, { url: PDF_URL });
    await expect(response.arrayBuffer()).rejects.toThrow();
    expect(logged() + (await dump())).not.toMatch(/ひみつ|manuals\.example/);
  });
});

describe('止めたセッション', () => {
  it('ログアウトした後の Cookie では、取りに行かない', async () => {
    const { browser } = await setUp();
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    const stale = browser.copy();
    await env.DB.prepare('DELETE FROM sessions').run();
    await expectError(await stale.post(MANUALS, { url: PDF_URL }), 401, 'unauthenticated');
    expect([requests.length, await fetches()]).toEqual([0, 0]);
  });

  it('数える直前に止められても、取りに行かず、数えない', async () => {
    const { server, browser } = await setUp();
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    const { DB } = server.env;
    const counting = new WeakSet<object>();
    server.env.DB = {
      prepare: (query: string) => {
        const statement = DB.prepare(query);
        if (!/insert into "?manual_fetches/i.test(query)) return statement;
        return {
          bind: (...values: unknown[]) => {
            const bound = statement.bind(...values);
            counting.add(bound);
            return bound;
          },
        };
      },
      batch: async (statements: D1PreparedStatement[]) => {
        if (statements.some((statement) => counting.has(statement))) {
          await DB.prepare('DELETE FROM sessions').run();
        }
        return DB.batch(statements);
      },
    } as unknown as D1Database;
    await expectError(await browser.post(MANUALS, { url: PDF_URL }), 401, 'unauthenticated');
    expect([requests.length, await fetches()]).toEqual([0, 0]);
  });
});

describe('manualUrl と update_product', () => {
  const update = (agent: Agent, input: object) => agent.read<Result>('update_product', input);

  it('書く直前にほかで変わったら、書かずに返し、取り直しもしない', async () => {
    const made = await setUp();
    const { account, library, agent } = made;
    const id = await addProduct(library, account);
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    beforeWrite(made, async () => {
      await library.write(id, 1, {
        record: await sealProduct(account, id, newProduct({ name: '直した名前' }), 2),
      });
    });
    const result = await update(agent, { id, version: 1, price: 10, manualUrl: PDF_URL });
    expect([result.updated, result.product.version, result.product.manual]).toEqual([
      false,
      2,
      'none',
    ]);
    expect(requests).toHaveLength(1);
    expect((await openRecord(account, id)).manual).toBeUndefined();
  });

  it('書き方の違う同じ URL の送り直しは、変わりなしで、見にも行かない', async () => {
    const { account, library, agent } = await setUp();
    const id = await addProduct(library, account);
    const requests = serveSites({ [PDF_URL]: serve(pdfOf(100)) });
    const manualUrl = '  HTTPS://Manuals.Example.com:443/kt-1.pdf ';
    expect((await update(agent, { id, version: 1, manualUrl })).updated).toBe(true);
    // いまの版で、同じ書き方のまま呼び直す
    const again = await update(agent, { id, version: 2, manualUrl });
    expect([again.updated, again.manualProblem]).toEqual([false, undefined]);
    expect(requests).toHaveLength(1);
    expect((await openRecord(account, id)).manual?.url).toBe(PDF_URL);
  });

  it('説明書のリンクを外す許可がなければ、manualUrl を付けても見に行かない', async () => {
    const { server, browser, account, library } = await setUp();
    const link = { id: crypto.randomUUID(), type: 'manual', name: '説明書', url: PDF_URL };
    const id = await addProduct(library, account, { links: [link] });
    const made = await connect(browser, account, { canDelete: false });
    const limited = new Agent(server, made.text);
    const requests = serveSites({});
    const { isError } = await limited.result('update_product', {
      id,
      version: 1,
      removeLinkIds: [link.id],
      manualUrl: PDF_URL,
    });
    expect(isError).toBe(true);
    expect(requests).toHaveLength(0);
    expect((await openRecord(account, id)).links).toEqual([link]);
  });

  it('人が確かめた後に URL を差し替えると、また確かめてもらう。ID も新しくする', async () => {
    const { account, library, agent } = await setUp();
    const next = `${HOST}/kt-1-v2.pdf`;
    serveSites({ [next]: serve(pdfOf(100)) });
    const manual = { status: 'found', url: PDF_URL, documentId: crypto.randomUUID() };
    const mark = { name: '架空のお手伝いさん', at: 0, action: 'added', unchecked: [] };
    const id = await addProduct(library, account, { manual, agent: mark });
    expect((await update(agent, { id, version: 1, manualUrl: next })).updated).toBe(true);
    const record = await openRecord(account, id);
    expect(record.agent?.unchecked).toEqual(['manual']);
    expect(record.manual?.url).toBe(next);
    expect(record.manual?.documentId).not.toBe(manual.documentId);
  });

  it('取得元の URL は、どの道具の結果にも、平文の記録にも出ない', async () => {
    const { account, library, agent } = await setUp();
    serveSites({});
    const sourced = {
      id: crypto.randomUUID(),
      type: 'manual',
      name: '説明書',
      sourceUrl: PDF_URL,
      files: [],
    };
    const ids = [
      await addProduct(library, account, {
        manual: { status: 'found', url: PDF_URL, documentId: crypto.randomUUID() },
      }),
      await addProduct(library, account, {
        manual: {
          status: 'failed',
          url: PDF_URL,
          documentId: crypto.randomUUID(),
          reason: 'not_pdf',
        },
      }),
      await addProduct(library, account, { documents: [sourced] }),
    ];
    const texts = [(await agent.result('find_products', {})).text];
    for (const id of ids) texts.push((await agent.result('get_product', { id })).text);
    texts.push((await agent.result('update_product', { id: ids[0], version: 9, price: 1 })).text);
    expect(texts.join()).not.toMatch(/manuals\.example|sourceUrl|documentId/);
    expect(logged() + (await dump())).not.toContain('manuals.example');
  });
});
