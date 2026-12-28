// 通知が続けて届いたときの、Service Worker (public/push.js)
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../apps/web/public/push.js', import.meta.url), 'utf8');

afterEach(() => {
  vi.useRealTimers();
});

it('前の通知の文が返らなくても、後の通知はすぐに出て、合わせて 1 つずつになる', async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: object) => void>();
  const showNotification = vi.fn<(title: string, options: object) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const composeNotice = vi
    .fn<() => Promise<object>>()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue({ title: '植木に水をやる', body: '' });
  runInNewContext(source, {
    ...{ setTimeout, clearTimeout },
    self: {
      composeNotice,
      addEventListener: (type: string, listener: (event: object) => void) =>
        listeners.set(type, listener),
      registration: { showNotification },
    },
  });
  const waits: Promise<unknown>[] = [];
  const push = () =>
    listeners.get('push')?.({ waitUntil: (work: Promise<unknown>) => waits.push(work) });
  const titles = () => showNotification.mock.calls.map(([title]) => title);
  push();
  push();
  await vi.advanceTimersByTimeAsync(0);
  expect(titles()).toEqual(['植木に水をやる']);
  await vi.advanceTimersByTimeAsync(4_500);
  expect(titles()).toEqual(['植木に水をやる', 'お知らせがあります']);
  await Promise.all(waits);
  expect(waits).toHaveLength(2);
});
