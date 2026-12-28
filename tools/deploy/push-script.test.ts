// Service Worker の中の、通知を出すところ (public/push.js)
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../apps/web/public/push.js', import.meta.url), 'utf8');

interface Page {
  readonly focused: boolean;
  readonly focus: () => Promise<Page>;
  readonly postMessage: (message: unknown) => void;
}

function worker(pages: Page[] = []) {
  const listeners = new Map<string, (event: object) => void>();
  const showNotification = vi.fn(() => Promise.resolve());
  const openWindow = vi.fn(() => Promise.resolve());
  runInNewContext(source, {
    self: {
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
