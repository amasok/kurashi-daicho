// Service Worker の中の、通知を出すところ (public/push.js)
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../apps/web/public/push.js', import.meta.url), 'utf8');

interface Page {
  readonly focused: boolean;
  readonly focus: () => Promise<Page>;
  readonly postMessage: (message: unknown) => void;
}

function worker(pages: Page[] = [], composeNotice?: () => unknown) {
  const listeners = new Map<string, (event: object) => void>();
  const showNotification = vi.fn<(title: string, options: object) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const openWindow = vi.fn(() => Promise.resolve());
  runInNewContext(source, {
    ...{ setTimeout, clearTimeout },
    self: {
      composeNotice,
      addEventListener: (type: string, listener: (event: object) => void) =>
        listeners.set(type, listener),
      registration: { showNotification },
      clients: { matchAll: () => Promise.resolve(pages), openWindow },
    },
  });
  const fire = async (type: string, event: object = {}) => {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)?.({ ...event, waitUntil: (work: Promise<unknown>) => waits.push(work) });
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
  };
  const tell = (event: object) => listeners.get('message')?.(event);
  return { fire, tell, showNotification, openWindow };
}

const page = (focused: boolean, focus?: () => Promise<Page>) => {
  const postMessage = vi.fn();
  const found: Page = { focused, postMessage, focus: focus ?? (() => Promise.resolve(found)) };
  return { found, postMessage };
};

it.each([null, { json: () => ({ title: '架空の名前', url: 'https://example.com' }) }])(
  '何が届いても、決まった文の通知を 1 つ出す',
  async (data) => {
    const { fire, showNotification } = worker();
    await fire('push', { data });
    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledWith(
      'お知らせがあります',
      expect.objectContaining({ tag: 'reminder', renotify: true }),
    );
    expect(JSON.stringify(showNotification.mock.calls)).not.toMatch(/架空|example/);
  },
);

afterEach(() => {
  vi.useRealTimers();
});

const PLAIN = [
  'お知らせがあります',
  expect.objectContaining({ body: '開いて確かめてください。' }) as object,
];

it('文を作れたら、それを 1 つだけ出す。通知には、文のほかに何も入れない', async () => {
  const found = { title: '植木に水をやる', body: '期限の近いものもあります', data: 'x' };
  const { fire, showNotification } = worker([], () => Promise.resolve(found));
  await fire('push');
  expect(showNotification.mock.calls).toEqual([
    [
      found.title,
      {
        ...{ body: found.body, icon: '/apple-touch-icon.png' },
        ...{ lang: 'ja', tag: 'reminder', renotify: true, vibrate: [200, 100, 200] },
      },
    ],
  ]);
});

it.each<[string, () => unknown]>([
  [
    'すぐに失敗する',
    () => {
      throw new Error('壊れている');
    },
  ],
  ['後で失敗する', () => Promise.reject(new Error('読めない'))],
  ['何も返さない', () => undefined],
  ['文がない', () => Promise.resolve(null)],
  ['形が違う', () => Promise.resolve({ title: 1, body: '' })],
  ['題が空', () => Promise.resolve({ title: '', body: 'a' })],
])('文を作れなければ、決まった文を 1 つだけ出す: %s', async (_name, compose) => {
  const { fire, showNotification } = worker([], compose);
  await fire('push');
  expect(showNotification.mock.calls).toEqual([PLAIN]);
});

it('遅れたら 5 秒のうちに決まった文を出し、後からできた文は出さない', async () => {
  vi.useFakeTimers();
  const late = Promise.withResolvers<object>();
  const compose = () => late.promise;
  const { fire, showNotification } = worker([], compose);
  const firing = fire('push');
  await vi.advanceTimersByTimeAsync(4_000);
  expect(showNotification).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(999);
  expect(showNotification.mock.calls).toEqual([PLAIN]);
  late.resolve({ title: '遅い', body: '' });
  await firing;
  await vi.runAllTimersAsync();
  expect(showNotification).toHaveBeenCalledOnce();
});

it('文を出せなかったら、決まった文でやり直す', async () => {
  const { fire, showNotification } = worker([], () => ({ title: 'あ', body: '' }));
  showNotification.mockRejectedValueOnce(new TypeError('出せない'));
  await fire('push');
  expect(showNotification.mock.calls.map(([title]) => title)).toEqual(['あ', PLAIN[0]]);
});

it('押すと、開いている画面に伝え、なければ期限の画面を開く', async () => {
  const close = vi.fn();
  const [behind, front] = [page(false), page(true)];
  const opened = worker([behind.found, front.found]);
  await opened.fire('notificationclick', { notification: { close } });
  expect(close).toHaveBeenCalledOnce();
  expect(front.postMessage).toHaveBeenCalledWith('open-deadlines');
  expect(behind.postMessage).not.toHaveBeenCalled();
  expect(opened.openWindow).not.toHaveBeenCalled();

  const broken = page(false, () => Promise.reject(new Error('閉じていた')));
  for (const pages of [[], [broken.found]]) {
    const none = worker(pages);
    await none.fire('notificationclick', { notification: { close, data: 'https://example.com' } });
    expect(none.openWindow).toHaveBeenCalledWith('/');
  }
});

it('リマインダーの合図を受けられるかを聞かれたときだけ、答える', () => {
  const { tell, showNotification } = worker();
  const postMessage = vi.fn();
  for (const data of [null, 'open-deadlines', { type: 'receives-signals' }]) {
    tell({ data, ports: [{ postMessage }] });
  }
  tell({ data: 'receives-signals', ports: [] });
  expect(postMessage).not.toHaveBeenCalled();
  tell({ data: 'receives-signals', ports: [{ postMessage }] });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(true);
  expect(showNotification).not.toHaveBeenCalled();
});

it('試しを頼まれたら、5 秒後に、本物と同じ見せ方で 1 つだけ出す。本物は置き換えない', async () => {
  vi.useFakeTimers();
  const { fire, showNotification } = worker([], () => ({ title: 'あ', body: '' }));
  const postMessage = vi.fn();
  const ask = () => fire('message', { data: 'try-notice', ports: [{ postMessage }] });
  const asked = [ask(), ask()];
  expect(postMessage.mock.calls).toEqual([[true], [true]]);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(showNotification).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all(asked);
  expect(showNotification).toHaveBeenCalledOnce();

  await fire('push');
  const [[title, trial] = [], [, real] = []] = showNotification.mock.calls;
  expect(title).toBe('お知らせの試しです');
  expect(trial).toEqual({
    ...real,
    ...{ tag: 'trial', body: '音が鳴って、この通知が見えれば大丈夫です。' },
  });

  // 出し終えたら、また試せる。出せなかった後も同じ
  showNotification.mockRejectedValueOnce(new TypeError('出せない'));
  const failing = expect(ask()).rejects.toThrow('出せない');
  await vi.advanceTimersByTimeAsync(5_000);
  await failing;
  const again = ask();
  await vi.advanceTimersByTimeAsync(5_000);
  await again;
  expect(showNotification).toHaveBeenCalledTimes(4);
});
