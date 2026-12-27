// 公式サイトのページと画像を、壊しにいく (docs/stage-4.md の「取りに行く先の守り」)。サイトは架空のもの
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { count, expectError } from './support/client.ts';
import { setUp } from './support/mcp.ts';
import { lengthy, redirect, serveSites } from './support/site.ts';

const FIND = '/api/library/site-images';
const FETCH = '/api/library/site-images/fetch';
const SITE = 'https://www.example.com/products/hz-100/';
const IMAGE = 'https://www.example.com/hz.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);

afterEach(() => {
  vi.useRealTimers();
});

const encode = (text: string) => new TextEncoder().encode(text);
const og = (url: string) => `<meta property="og:image" content="${url}">`;
const chunked = (chunks: readonly Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

const INNER = [
  'https://127.0.0&#46;1/a.png',
  'https://127.0.0&#x2e;1/a.png',
  'https:&#92;&#92;127.0.0.1&#92;a.png',
  '&#92;&#92;127.0.0.1/a.png',
  'https://www.example.com&#64;127.0.0.1/a.png',
  'https://１２７．０．０．１/a.png',
  'https://127。0。0。1/a.png',
  'https://%31%32%37.0.0.1/a.png',
  'https://2130706433/a.png',
  'https://0x7f.1/a.png',
  'https://[::ffff:127.0.0.1]/a.png',
  'https://loca&#9;lhost/a.png',
  'https://nas.lo&#10;cal/a.png',
  'https://nas.LOCAL./a.png',
  'https://TORISETSU.example./api/me',
  'https://torisetsu%2Eexample/api/me',
  'ht&#13;tps://192.168.0.1/a.png',
  '&#32;//10.0.0.1/a.png',
];

describe('内側への要求', () => {
  it.each(INNER)('ページに書き方を変えて書いても、候補にしない: %s', async (text) => {
    const { browser } = await setUp();
    serveSites({ [SITE]: () => new Response(og(text)) });
    const response = await browser.post(FIND, { url: SITE });
    const body = await response.json<{ images?: string[] }>();
    // 相対の URL として同じサイトに収まるものは、許す
    for (const image of body.images ?? []) {
      expect(new URL(image).host).toBe('www.example.com');
    }
  });

  it.each([
    '//127.0.0.1/',
    '\\\\127.0.0.1\\',
    'http://www.example.com/',
    'https://www.example.com@10.0.0.1/',
    'https://１２７．０．０．１/',
    'https://torisetsu.example./',
    'https://www.example.com:444/',
    'file:///etc/passwd',
  ])('2 回目の転送先が行けない所なら、そこへは要求しない: %s', async (location) => {
    const { browser } = await setUp();
    for (const path of [FIND, FETCH]) {
      const next = 'https://www.example.net/next';
      const requests = serveSites({
        [SITE]: () => redirect(next, 307),
        [next]: () => redirect(location, 308),
      });
      const response = await browser.post(path, { url: SITE });
      expect(await response.json()).toMatchObject({ reason: 'unreachable', retryable: false });
      expect(requests.map(({ request }) => request.url)).toEqual([SITE, next]);
      requests.length = 0;
    }
  });

  it.each([
    [3, 200, 4],
    [4, 422, 4],
  ])('転送 %i 回', async (hops, status, sent) => {
    const { browser } = await setUp();
    const url = (index: number) =>
      index === 0 ? SITE : `https://www.example.net/${String(index)}`;
    const requests = serveSites(
      Object.fromEntries(
        Array.from({ length: hops + 1 }, (_, index) => [
          url(index),
          () => (index === hops ? new Response(og('/a.png')) : redirect(url(index + 1), 301)),
        ]),
      ),
    );
    expect((await browser.post(FIND, { url: SITE })).status).toBe(status);
    expect(requests).toHaveLength(sent);
    for (const { request, init } of requests) {
      expect(init?.redirect).toBe('manual');
      expect(request.headers.get('Cookie')).toBeNull();
    }
  });
});

describe('壊れた返事', () => {
  it.each<[string, string]>([
    ['閉じていない属性', '<meta property="og:image" content="/a.png'],
    ['閉じていないコメント', `<!-- ${og('/a.png')}`],
    ['script の中', `<script>${og('/a.png')}</script>`],
    ['NUL と壊れたタグ', '<\0<<meta <meta property=og:image content=>"\'><'],
    ['とても長い属性', `<meta property="og:image" content="/${'a'.repeat(600_000)}">`],
    ['閉じない head に長い中身', `<head>${'<x>'.repeat(200_000)}`],
  ])('%s でも、500 にせず、決まった理由を返す', async (_, page) => {
    const { browser } = await setUp();
    serveSites({ [SITE]: () => new Response(page) });
    const response = await browser.post(FIND, { url: SITE });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'image_refused' });
  });

  it('ページが細切れや、空のかけらで届いても読める', async () => {
    const { browser } = await setUp();
    const bytes = encode(`<head>${og('/a.png')}</head>`);
    const pieces = Array.from(bytes, (byte) => new Uint8Array([byte]));
    serveSites({
      [SITE]: () => new Response(chunked([new Uint8Array(0), ...pieces, new Uint8Array(0)])),
    });
    const response = await browser.post(FIND, { url: SITE });
    expect(await response.json()).toEqual({ images: ['https://www.example.com/a.png'] });
  });

  it('画像の先頭が 1 バイトずつ届いても、見分けて、そのまま流す', async () => {
    const { browser } = await setUp();
    const pieces = Array.from(PNG, (byte) => new Uint8Array([byte]));
    serveSites({ [IMAGE]: () => lengthy(chunked(pieces), PNG.length) });
    const response = await browser.post(FETCH, { url: IMAGE });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it('受け取る側が途中で切ったら、取得元も切る', async () => {
    const { browser } = await setUp();
    const source = { cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PNG);
      },
      pull(controller) {
        controller.enqueue(new Uint8Array(65_536));
      },
      cancel() {
        source.cancelled = true;
      },
    });
    serveSites({ [IMAGE]: () => lengthy(body, 5_000_000) });
    const response = await browser.post(FETCH, { url: IMAGE });
    expect(response.status).toBe(200);
    await response.body?.cancel();
    await vi.waitFor(() => {
      expect(source.cancelled).toBe(true);
    });
  });
});

describe('止まったままの取得元は、10 秒で切る', () => {
  /** 中止の合図が来るまで、何も返さない。`head` があれば、ヘッダとそこまでは返す */
  function stalled(head: string | null) {
    const reached = Promise.withResolvers<undefined>();
    vi.spyOn(globalThis, 'fetch').mockImplementation((_, init) => {
      reached.resolve(undefined);
      const signal = init?.signal as AbortSignal;
      const aborted = () => new DOMException('aborted', 'AbortError');
      if (head === null) {
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            reject(aborted());
          });
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (head !== '') controller.enqueue(encode(head));
          signal.addEventListener('abort', () => {
            controller.error(aborted());
          });
        },
      });
      return Promise.resolve(new Response(body));
    });
    return reached.promise;
  }

  it.each<[string, string, string | null]>([
    ['ページの応答がない', FIND, null],
    ['ページが途中で止まる', FIND, `<head>${og('/a.png')}`],
    ['画像の応答がない', FETCH, null],
    ['画像の先頭が届かない', FETCH, ''],
  ])('%s', async (_, path, head) => {
    const { browser } = await setUp();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const reached = stalled(head);
    const state = { done: false };
    const answer = browser.post(path, { url: SITE }).then((response) => {
      state.done = true;
      return response;
    });
    await reached;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(state.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await answer;
    expect(await response.json()).toEqual({
      error: 'image_refused',
      reason: 'unreachable',
      retryable: true,
    });
  });
});

describe('回数とセッション', () => {
  it('同時に来ても、上限を超えて外へ行かない', async () => {
    const { browser } = await setUp({ MANUAL_FETCH_DAILY_LIMIT: '3' });
    const requests = serveSites({ [SITE]: () => new Response(og('/a.png')) });
    const statuses = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const response = await browser.post(FIND, { url: SITE });
        await response.arrayBuffer();
        return response.status;
      }),
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    expect(requests).toHaveLength(3);
  });

  it.each([FIND, FETCH])('切れたセッションでは、数えず、取りに行かない: %s', async (path) => {
    const { browser } = await setUp();
    const requests = serveSites({ [SITE]: () => new Response('') });
    await env.DB.prepare('UPDATE sessions SET expires_at = 1').run();
    await expectError(await browser.post(path, { url: SITE }), 401, 'unauthenticated');
    expect(requests).toHaveLength(0);
    expect(await count('manual_fetches')).toBe(0);
  });
});
