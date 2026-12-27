// 公式サイトの画像を取ってくる (docs/stage-4.md の「公式サイトの画像」)。サイトも製品も架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_BYTES } from '../src/contexts/library/infrastructure/site-source.ts';
import { Browser, count, dump, expectError } from './support/client.ts';
import { setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { lengthy, PDF_URL, pdfOf, redirect, serve, serveSites } from './support/site.ts';

const FIND = '/api/library/site-images';
const FETCH = '/api/library/site-images/fetch';
const SITE = 'https://www.example.com/products/hz-100/';
const IMAGE = 'https://www.example.com/hz.jpg';
const MAX = 10_000_000;

let logged: () => string;
beforeEach(() => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  logged = () => JSON.stringify(spies.flatMap(({ mock }) => mock.calls));
});

const refusal = (reason: string, retryable = false) => ({
  error: 'image_refused',
  reason,
  retryable,
});
const html = (head: string, body = '<body>ひみつ</body>') =>
  new Response(`<!doctype html><html><head><title>ひみつの題名</title>${head}</head>${body}`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
const meta = (name: string, content: string) => `<meta property="${name}" content="${content}">`;
const ascii = (text: string) => Array.from(text, (letter) => letter.charCodeAt(0));
const imageOf = (mark: readonly number[], length = 100) => {
  const bytes = new Uint8Array(length);
  bytes.set(mark);
  return bytes;
};
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const PNG = [0x89, ...ascii('PNG\r\n\x1a\n')];
const WEBP = [...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBP')];

async function find(page: () => Response, url = SITE) {
  const { browser } = await setUp();
  const requests = serveSites({ [url]: page });
  const response = await browser.post(FIND, { url });
  return { status: response.status, body: await response.json(), requests };
}

describe('画像の候補を探す', () => {
  it('og:image、twitter:image、image_src の順に、https の URL だけを返す。ページの文字は返さない', async () => {
    const { status, body, requests } = await find(() =>
      html(
        [
          '<link rel="image_src" href="/link.png">',
          '<meta name="twitter:image" content="https://cdn.example.net/t.png">',
          meta('og:title', 'ひみつの題名'),
          meta('og:image', '../hz.jpg?w=1200&amp;h=630&#38;q=1&#x26;f=2'),
          meta('og:image:width', '1200'),
          // 同じものと、http と書いてあるもの
          meta('OG:IMAGE:URL', 'http://www.example.com/products/hz.jpg?w=1200&amp;h=630&q=1&f=2'),
        ].join('\n'),
      ),
    );
    expect(status).toBe(200);
    expect(body).toEqual({
      images: [
        'https://www.example.com/products/hz.jpg?w=1200&h=630&q=1&f=2',
        'https://cdn.example.net/t.png',
        'https://www.example.com/link.png',
      ],
    });
    // 画像までは、まだ行かない
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.request.headers ?? [])).toEqual({
      accept: 'text/html',
      'accept-encoding': 'identity',
    });
    expect(await dump()).not.toContain('example.com');
    expect(logged()).toBe('[]');
  });

  it('転送されたら、着いた先のページから相対の URL を読む', async () => {
    const { browser } = await setUp();
    serveSites({
      [SITE]: () => redirect('https://shop.example.net/a/b'),
      'https://shop.example.net/a/b': () => html(meta('og:image', 'c.webp')),
    });
    const response = await browser.post(FIND, { url: SITE });
    expect(await response.json()).toEqual({ images: ['https://shop.example.net/a/c.webp'] });
  });

  it.each([
    'https://127.0.0.1/a.png',
    'http://169.254.169.254/latest',
    'https://[::1]/a.png',
    'https://nas.local/a.png',
    'https://user:pass@www.example.com/a.png',
    'https://www.example.com:8443/a.png',
    'http://www.example.com:8080/a.png',
    'https://torisetsu.example/api/me',
    '//dev.torisetsu.example/a.png',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'blob:https://www.example.com/1',
    `https://www.example.com/${'a'.repeat(2000)}`,
    '&#1114112;https://',
  ])('ページに書いてあっても、行ってはいけない所は返さない: %s', async (url) => {
    const { status, body } = await find(() => html(meta('og:image', url)));
    if (url.startsWith('&#')) {
      // 相対の URL として読むので、同じサイトの中に収まる
      expect(JSON.stringify(body)).toMatch(/^\{"images":\["https:\/\/www\.example\.com\//);
      return;
    }
    expect([status, body]).toEqual([422, refusal('no_image')]);
  });

  it('5 つまでにする', async () => {
    const tags = Array.from({ length: 30 }, (_, index) =>
      meta('og:image', `/${String(index)}.png`),
    );
    const { body } = await find(() => html(tags.join('')));
    expect((body as { images: string[] }).images).toEqual(
      [0, 1, 2, 3, 4].map((index) => `https://www.example.com/${String(index)}.png`),
    );
  });

  it.each<[string, () => Response, string, boolean]>([
    ['画像が書いてない', () => html(''), 'no_image', false],
    [
      '本文にだけ書いてある',
      () => html('', `<body>${meta('og:image', '/a.png')}`),
      'no_image',
      false,
    ],
    ['空', () => new Response(null), 'no_image', false],
    ['ページではない', () => new Response(imageOf(PNG)), 'no_image', false],
    ['ない', () => new Response('x', { status: 404 }), 'not_found', false],
    ['断る', () => new Response('x', { status: 403 }), 'unreachable', false],
    ['混んでいる', () => new Response('x', { status: 503 }), 'unreachable', true],
    ['内側への転送', () => redirect('https://10.0.0.1/'), 'unreachable', false],
  ])('取れなければ、決まった理由だけを返す: %s', async (_, page, reason, retryable) => {
    const { status, body } = await find(page);
    expect([status, body]).toEqual([422, refusal(reason, retryable)]);
    expect(logged()).toBe('[]');
  });

  it('文字コードが UTF-8 でないページも読める', async () => {
    const title = [0x83, 0x67, 0x83, 0x8a, 0x81, 0x5c]; // Shift_JIS
    const page = new Uint8Array([
      ...ascii('<html><head><meta charset="shift_jis"><title>'),
      ...title,
      ...ascii('</title><meta content="'),
      ...title,
      ...ascii(`" name="description">${meta('og:image', '/a.png')}`),
    ]);
    const { body } = await find(() => new Response(page));
    expect(body).toEqual({ images: ['https://www.example.com/a.png'] });
  });

  /** 終わらないページ。読んだ量を数える */
  function endless(first: string, filler: string) {
    const seen = { bytes: 0, cancelled: false };
    const [head, rest] = [first, filler].map((text) => new TextEncoder().encode(text));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = (seen.bytes === 0 ? head : rest) ?? new Uint8Array(1);
          seen.bytes += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { seen, page: () => new Response(body) };
  }

  it('決めた大きさより後ろは読まず、残りを切る', async () => {
    const filler = `<!-- ${'x'.repeat(16_000)} -->`;
    const { seen, page } = endless(`<head>${meta('og:image', '/a.png')}`, filler);
    expect((await find(page)).body).toEqual({ images: ['https://www.example.com/a.png'] });
    expect(seen.bytes).toBeLessThan(PAGE_BYTES + 2 * filler.length);
    await vi.waitFor(() => {
      expect(seen.cancelled).toBe(true);
    });
  });

  it('本文が始まったら、残りを読まない', async () => {
    const filler = `<p>${'x'.repeat(16_000)}</p>`;
    const { seen, page } = endless(`<head>${meta('og:image', '/a.png')}</head><body>`, filler);
    expect((await find(page)).body).toEqual({ images: ['https://www.example.com/a.png'] });
    expect(seen.bytes).toBeLessThan(PAGE_BYTES / 4);
  });
});

describe('選んだ画像を流す', () => {
  it.each([
    ['JPEG', JPEG],
    ['PNG', PNG],
    ['WebP', WEBP],
  ])('%s を、画面として開けない形で、そのまま流す', async (_, mark) => {
    const { browser } = await setUp();
    const bytes = imageOf(mark, 200_000);
    const requests = serveSites({ [IMAGE]: serve(bytes) });
    const response = await browser.post(FETCH, { url: IMAGE });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'content-length': '200000',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(Object.fromEntries(requests[0]?.request.headers ?? [])).toEqual({
      accept: 'image/jpeg, image/png, image/webp',
      'accept-encoding': 'identity',
    });
    expect((await dump()) + logged()).not.toContain('example.com');
  });

  const claimed = { 'Content-Type': 'image/png' };
  it.each<[string, () => Response, string]>([
    ['SVG', () => lengthy(new TextEncoder().encode('<svg xmlns="a">'), 15, claimed), 'not_image'],
    ['HTML', () => lengthy(new TextEncoder().encode('<!doctype html>'), 15, claimed), 'not_image'],
    ['GIF', () => lengthy(imageOf(ascii('GIF89a')), 100, claimed), 'not_image'],
    ['PDF', () => lengthy(pdfOf(100), 100, claimed), 'not_image'],
    ['WebP でない RIFF', () => lengthy(imageOf(ascii('RIFF1234WAVE')), 100), 'not_image'],
    ['空', () => new Response(null), 'not_image'],
    ['大きすぎる', () => lengthy(imageOf(PNG), MAX + 1), 'too_large'],
    ['長さがない', () => lengthy(imageOf(PNG), null), 'unknown_size'],
    ['圧縮された', () => lengthy(imageOf(PNG), 9, { 'Content-Encoding': 'gzip' }), 'unknown_size'],
    ['ない', () => new Response('x', { status: 410 }), 'not_found'],
    ['内側への転送', () => redirect('https://192.168.0.1/a.png'), 'unreachable'],
  ])('種類の申告を信じず、流せないものを断る: %s', async (_, answer, reason) => {
    const { browser } = await setUp();
    serveSites({ [IMAGE]: answer });
    const response = await browser.post(FETCH, { url: IMAGE });
    expect([response.status, await response.json()]).toEqual([422, refusal(reason)]);
  });

  it('10 MB ちょうどは流し、言われた長さより長ければ途中で切る', async () => {
    const { browser } = await setUp();
    const other = 'https://www.example.com/long.png';
    serveSites({
      [IMAGE]: serve(imageOf(PNG, MAX)),
      [other]: () => lengthy(imageOf(PNG, 101), 100),
    });
    const response = await browser.post(FETCH, { url: IMAGE });
    expect((await response.arrayBuffer()).byteLength).toBe(MAX);
    await expect((await browser.post(FETCH, { url: other })).arrayBuffer()).rejects.toThrow();
  });
});

describe.each([FIND, FETCH])('だれでも使える中継にしない: %s', (path) => {
  it('開いたセッションがなければ取りに行かず、数えない', async () => {
    const { server, browser, sent } = await setUp();
    const stranger = new Browser(server);
    const reader = new Browser(server);
    await reader.signIn(sent);
    const requests = serveSites({ [SITE]: () => html('') });
    await expectError(await stranger.post(path, { url: SITE }), 401, 'unauthenticated');
    expect((await reader.post(path, { url: SITE })).status).toBe(403);
    const forged = await browser.post(path, { url: SITE }, { Origin: 'https://evil.example' });
    expect(forged.status).toBe(403);
    for (const body of [{}, { url: 1 }, { url: '' }, { url: SITE, method: 'PUT' }]) {
      await expectError(await browser.post(path, body), 400, 'invalid_request');
    }
    for (const url of ['https://127.0.0.1/', 'https://torisetsu.example/', 'http://example.com/']) {
      expect(await (await browser.post(path, { url })).json()).toEqual(refusal('unreachable'));
    }
    expect(requests).toHaveLength(0);
    expect(await count('manual_fetches')).toBe(0);
  });

  it('1 日の回数を説明書と分け合い、1 回で 1 行だけ書く。達したら書かず、行かない', async () => {
    const { server, browser } = await setUp({ MANUAL_FETCH_DAILY_LIMIT: '2' });
    const requests = serveSites({ [SITE]: () => html(''), [PDF_URL]: serve(pdfOf(100)) });
    await (await browser.post('/api/library/manuals', { url: PDF_URL })).arrayBuffer();
    for (const expected of [1, 0]) {
      const { DB, written } = meteredD1(env.DB);
      server.env.DB = DB;
      await (await browser.post(path, { url: SITE })).arrayBuffer();
      expect(written()).toBe(expected);
    }
    await expectError(await browser.post(path, { url: SITE }), 429, 'daily_limit_reached');
    expect(requests).toHaveLength(2);
  });

  it('エージェントをつなぐ機能が切でも使える', async () => {
    const { server, browser } = await setUp();
    server.env.AGENT_ENABLED = 'false';
    serveSites({ [SITE]: () => html('') });
    expect((await browser.post(path, { url: SITE })).status).toBe(422);
  });
});
