// 画面のロックを壊しにいくテスト (docs/stage-2.md の「画面のロック」)
import { describe, expect, it } from 'vitest';
import {
  type AppLock,
  type AppLockKeys,
  type AppLockStore,
  type LeftOpen,
  createAppLock,
  type LockDelay,
} from '../src/contexts/identity/application/app-lock.ts';
import { StorageError } from '../src/contexts/identity/application/ports.ts';
import { isAnswerTo } from '../src/contexts/identity/infrastructure/assertion.ts';
import { toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { CODE, FakeAuthenticator, FakeBrowser, FakeServer } from './support/fakes.ts';

const MINUTE = 60_000;

class MemoryLockStore implements AppLockStore {
  lock: AppLock | null = null;
  guarded = true;
  broken: StorageError | null = null;
  #gate: Promise<unknown> = Promise.resolve();

  /** 次の 1 回の読み書きを、返した関数を呼ぶまで待たせる */
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#gate = promise;
    return () => {
      resolve(undefined);
    };
  }
  load() {
    return this.#answer(() => (this.guarded ? this.lock : null));
  }
  save(lock: AppLock) {
    return this.#answer(() => {
      if (this.guarded) this.lock = lock;
      return this.guarded;
    });
  }
  update(accountId: string, change: (lock: AppLock) => AppLock | null) {
    return this.#answer(() => {
      if (this.lock?.accountId !== accountId) return null;
      this.lock = change(this.lock);
      return this.lock;
    });
  }
  async #answer<T>(work: () => T): Promise<T> {
    const gate = this.#gate;
    this.#gate = Promise.resolve();
    await gate;
    if (this.broken) throw this.broken;
    return work();
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setUp(email = 'hanako@example.com') {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(new FakeServer(), authenticator);
  const identity = await browser.open();
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  const recoveryKey = view.text;
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), true);
  await identity.createPasskey();
  const store = new MemoryLockStore();
  const clock = { now: 1_000_000_000, uptime: 0 };
  const pass = (ms: number) => {
    clock.now += ms;
    clock.uptime += ms;
  };
  const listeners = new Set<() => void>();
  /** サーバーの答えを差し替える */
  const server: { keys: () => Promise<AppLockKeys> } = { keys: () => identity.keys.wraps() };
  /** `note` は、タブを閉じるまで残る控え。渡し直すと、同じタブの読み直しになる */
  const tab = (note: { left: LeftOpen | null } = { left: null }) => {
    let own: (() => void) | undefined;
    const lock = createAppLock({
      store,
      authenticator,
      keys: () => server.keys(),
      tabs: {
        announce: () => {
          for (const listener of listeners) if (listener !== own) listener();
        },
        listen: (listener) => {
          own = listener;
          listeners.add(listener);
        },
      },
      leftOpen: {
        take: () => {
          const { left } = note;
          note.left = null;
          return left;
        },
        keep: (left) => {
          note.left = left;
        },
      },
      now: () => clock.now,
      uptime: () => clock.uptime,
    });
    lock.follow(identity.state());
    return lock;
  };
  const open = async (note?: { left: LeftOpen | null }) => {
    const lock = tab(note);
    await lock.start();
    await settle();
    return lock;
  };
  return { authenticator, identity, recoveryKey, store, clock, pass, tab, open, server };
}

async function setUpOn(delay: LockDelay = MINUTE) {
  const all = await setUp();
  const lock = await all.open();
  expect(await lock.enable()).toBe(true);
  if (delay === 0) expect(await lock.setDelay(0, null)).toBe(true);
  if (delay === 300_000) expect(await lock.setDelay(delay, 'passkey')).toBe(true);
  return { ...all, lock };
}

describe('時間の境目と、時計のずれ', () => {
  it.each([
    [0, false, 0],
    [MINUTE, false, MINUTE],
    [300_000, false, 300_000],
    [0, true, 300_000],
    [MINUTE, true, 300_000],
    [300_000, true, 300_000],
  ] as const)('長さ %i、用事 %s は、%i ミリ秒ちょうどで閉じる', async (delay, errand, limit) => {
    const { lock, pass } = await setUpOn(delay);
    const goAway = async (ms: number) => {
      if (errand) lock.expectAway();
      lock.left();
      pass(ms);
      lock.returned();
      const { phase } = lock.state();
      if (phase === 'locked') await lock.unlock('passkey');
      return phase;
    };
    if (limit > 0) expect(await goAway(limit - 1)).toBe('open');
    expect(await goAway(limit)).toBe('locked');
  });

  it('時計を進めると閉じる。大きく戻しても閉じる', async () => {
    const { lock, clock } = await setUpOn();
    for (const shift of [MINUTE, -365 * 24 * 60 * MINUTE]) {
      lock.left();
      clock.now += shift;
      lock.returned();
      expect(lock.state().phase).toBe('locked');
      await lock.unlock('passkey');
    }
  });

  it('5 分より前に始めた用事は、猶予にしない。終えた用事も、猶予にしない', async () => {
    const { lock, pass } = await setUpOn(0);
    lock.expectAway();
    pass(5 * MINUTE);
    lock.left();
    expect(lock.state().phase).toBe('locked');
    lock.returned();
    await lock.unlock('passkey');
    lock.expectAway()();
    lock.left();
    expect(lock.state().phase).toBe('locked');
  });

  it('離れたまま何度知らせが来ても、離れた時刻は進まない', async () => {
    const { lock, pass } = await setUpOn();
    lock.left();
    pass(MINUTE - 1);
    lock.left();
    pass(1);
    lock.left();
    lock.returned();
    expect(lock.state().phase).toBe('locked');
  });
});

describe('確かめずに開く道', () => {
  it('読み終わる前は、何を呼んでも開かない', async () => {
    const { store, tab, recoveryKey } = await setUpOn();
    const read = store.hold();
    const late = tab();
    const started = late.start();
    late.left();
    late.returned();
    late.touched();
    late.check();
    await late.unlock('passkey');
    await late.unlock({ recoveryKey });
    expect(await late.disable('passkey')).toBe(false);
    expect(late.state().phase).toBe('checking');
    read();
    await started;
    expect(late.state().phase).toBe('locked');
  });

  it('知らない版の行は、切にせず、開かない', async () => {
    const { store, open, recoveryKey } = await setUpOn();
    store.broken = new StorageError('outdated');
    const late = await open();
    await late.unlock({ recoveryKey });
    late.left();
    late.returned();
    await settle();
    expect(late.state()).toMatchObject({ phase: 'checking', unreadable: 'outdated' });
  });

  it('別のアカウントのパスキーと復旧キー、PRF のない答えでは開かない', async () => {
    const { authenticator, open, store } = await setUpOn();
    const other = await setUp('taro@example.com');
    const tab = await open();
    await tab.unlock({ recoveryKey: other.recoveryKey });
    expect(tab.state()).toMatchObject({ phase: 'locked', problem: 'recovery-key-wrong' });
    const own = [...authenticator.passkeys];
    for (const [id] of own) authenticator.passkeys.delete(id);
    for (const [id, passkey] of other.authenticator.passkeys)
      authenticator.passkeys.set(id, passkey);
    await tab.unlock('passkey');
    expect(tab.state().phase).toBe('locked');
    // 同じ ID を名乗るが、PRF の秘密が違う認証器と、PRF を返さない認証器
    authenticator.passkeys.clear();
    for (const secret of [crypto.getRandomValues(new Uint8Array(32)), null]) {
      for (const [id, passkey] of own) authenticator.passkeys.set(id, { ...passkey, secret });
      await tab.unlock('passkey');
      expect(tab.state()).toMatchObject({ phase: 'locked', problem: 'passkey-no-keys' });
    }
    expect(store.lock).not.toBeNull();
    expect(authenticator.outputs.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  });

  it('設定を変える確かめの途中で閉じたら、遅れた答えでは、切れず、延びない', async () => {
    for (const change of ['disable', 'setDelay'] as const) {
      const { lock, authenticator, pass, store } = await setUpOn();
      const answer = authenticator.hold();
      const pending =
        change === 'disable' ? lock.disable('passkey') : lock.setDelay(300_000, 'passkey');
      lock.left();
      // パスキーの画面なので 5 分は待つ
      pass(5 * MINUTE);
      lock.check();
      expect(lock.state().phase).toBe('locked');
      answer();
      expect(await pending).toBe(false);
      expect(store.lock?.delay).toBe(MINUTE);
      expect(lock.state()).toMatchObject({ phase: 'locked', busy: null });
    }
  });

  it('復旧キーの画面に移ってから届いた、パスキーの答えでは開かない', async () => {
    const { authenticator, open } = await setUpOn();
    const tab = await open();
    const answer = authenticator.hold();
    const pending = tab.unlock('passkey');
    tab.cancel();
    answer();
    await pending;
    expect(tab.state()).toMatchObject({ phase: 'locked', busy: null, problem: null });
  });

  it('古い設定を出しているタブは、確かめずに延ばせない', async () => {
    const { lock, open, store } = await setUpOn(300_000);
    const stale = await open();
    await stale.unlock('passkey');
    const held = store.lock;
    if (!held) throw new Error('入っていない');
    // ほかのタブが短くして、知らせがまだ届いていない
    store.lock = { ...held, delay: 0 };
    expect(lock.state().delay).toBe(5 * MINUTE);
    await stale.setDelay(MINUTE, null);
    expect(store.lock.delay).toBe(0);
    expect(stale.state().delay).toBe(0);
  });

  it('別の人の鍵に替わったら、閉じていたタブは、その人の画面を前の人のロックで止めない', async () => {
    const { open, store, identity } = await setUpOn();
    const tab = await open();
    const { view } = identity.state();
    if (view.screen !== 'open') throw new Error(view.screen);
    store.guarded = false;
    tab.follow({
      view: { ...view, account: { ...view.account, accountId: crypto.randomUUID() } },
      checks: 0,
    });
    await settle();
    expect(tab.state()).toMatchObject({ phase: 'open', delay: null });
  });
});

describe('締め出さない', () => {
  it('サーバーが別のアカウントの包みを返しても、置き換えない', async () => {
    const { open, store, server } = await setUpOn();
    const held = store.lock;
    if (!held) throw new Error('入っていない');
    server.keys = () => Promise.resolve({ ...held, accountId: crypto.randomUUID(), passkeys: [] });
    const tab = await open();
    await settle();
    expect(store.lock).toEqual(held);
    await tab.unlock('passkey');
    expect(tab.state().phase).toBe('open');
  });

  it('切る書き込みの途中で閉じても、1 度確かめれば開く', async () => {
    const { lock, authenticator, store } = await setUpOn(0);
    const answer = authenticator.hold();
    const disabling = lock.disable('passkey');
    await settle();
    const write = store.hold();
    answer();
    // 確かめが済み、書き込みを始めるまで待つ
    await expect.poll(() => authenticator.outputs.at(-1)?.every((byte) => byte === 0)).toBe(true);
    await settle();
    lock.left();
    write();
    await disabling;
    lock.returned();
    expect(lock.state()).toMatchObject({ phase: 'locked', canUsePasskey: true });
    await lock.unlock('passkey');
    expect(lock.state()).toMatchObject({ phase: 'open', delay: null });
    expect(store.lock).toBeNull();
  });
});

describe('悪意のあるパスキーの応答', () => {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const question = { challenge, rpId: 'app.example', ids: ['a'], origin: 'https://app.example' };
  const utf8 = (text: string) => new TextEncoder().encode(text);
  const answer = async (client: unknown, { flags = 0b101, length = 37 } = {}) => {
    const data = new Uint8Array(length);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8('app.example')));
    data.set(hash.subarray(0, Math.min(32, length)));
    if (length > 32) data[32] = flags;
    return {
      ...{ id: 'a', signature: '', userHandle: '' },
      clientDataJSON: toBase64Url(utf8(JSON.stringify(client))),
      authenticatorData: toBase64Url(data),
    };
  };
  const good = {
    type: 'webauthn.get',
    challenge: toBase64Url(challenge),
    origin: 'https://app.example',
  };

  it('似た origin、形の違う client data、短いデータを断る', async () => {
    expect(await isAnswerTo(question, await answer(good))).toBe(true);
    // 拡張の付いた長いデータは受け取る
    expect(await isAnswerTo(question, await answer(good, { flags: 0b11000101, length: 200 }))).toBe(
      true,
    );
    const clients = [
      { ...good, origin: 'http://app.example' },
      { ...good, origin: 'https://app.example:8443' },
      { ...good, origin: 'https://app.example.evil.test' },
      { ...good, origin: 'https://sub.app.example' },
      { ...good, origin: ['https://app.example'] },
      { ...good, challenge: `${good.challenge}=` },
      { ...good, challenge: undefined },
      [good],
      'webauthn.get',
      null,
    ];
    for (const client of clients) {
      expect(await isAnswerTo(question, await answer(client)), JSON.stringify(client)).toBe(false);
    }
    for (const length of [0, 32, 36]) {
      expect(await isAnswerTo(question, await answer(good, { length }))).toBe(false);
    }
    expect(await isAnswerTo(question, { ...(await answer(good)), clientDataJSON: '***' })).toBe(
      false,
    );
  });
});
