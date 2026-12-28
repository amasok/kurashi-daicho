import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepReconnecting } from '../src/app/reconnect.ts';
import type { View } from '../src/contexts/identity/index.ts';

type Connection = Extract<View, { screen: 'open' }>['connection'];

/** つながりだけを持つ、アカウントの代わり */
function fakeIdentity(first: Connection) {
  let connection = first;
  const listeners = new Set<() => void>();
  const wake = vi.fn(() => Promise.resolve());
  return {
    wake,
    state: () => ({ view: { screen: 'open', connection } as View }),
    subscribe: (listener: () => void) => listeners.add(listener),
    become(next: Connection) {
      connection = next;
      for (const listener of listeners) listener();
    },
  };
}

describe('つながらなかったとき', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('知らせがなくても、間をあけながら確かめ直す', async () => {
    const identity = fakeIdentity('offline');
    keepReconnecting(identity, () => true);
    const counts: number[] = [];
    for (const wait of [2_999, 1, 10_000, 30_000, 60_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(wait);
      counts.push(identity.wake.mock.calls.length);
    }
    expect(counts).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('つながったらやめ、また切れたら短い間からやり直す', async () => {
    const identity = fakeIdentity('online');
    keepReconnecting(identity, () => true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(identity.wake).not.toHaveBeenCalled();
    identity.become('trouble');
    await vi.advanceTimersByTimeAsync(13_000);
    expect(identity.wake).toHaveBeenCalledTimes(2);
    identity.become('online');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(identity.wake).toHaveBeenCalledTimes(2);
    identity.become('offline');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(identity.wake).toHaveBeenCalledTimes(3);
  });

  it('ログインが切れたときは、くり返さない', async () => {
    const identity = fakeIdentity('signed-out');
    keepReconnecting(identity, () => true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(identity.wake).not.toHaveBeenCalled();
  });

  it('見ていない間は聞かず、戻ってきたらすぐ確かめる', async () => {
    const identity = fakeIdentity('offline');
    let visible = false;
    const comeBack = keepReconnecting(identity, () => visible);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(identity.wake).not.toHaveBeenCalled();
    visible = true;
    expect(comeBack()).toBe(true);
    expect(identity.wake).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(identity.wake).toHaveBeenCalledTimes(2);
    identity.become('online');
    expect(comeBack()).toBe(false);
  });
});
