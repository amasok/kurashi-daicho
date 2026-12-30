import { describe, expect, it } from 'vitest';
import type { IdentityState, View } from '../src/contexts/identity/index.ts';
import {
  type AppLock,
  type AppLockStore,
  type LeftOpen,
  createAppLock,
} from '../src/contexts/identity/application/app-lock.ts';
import { StorageError } from '../src/contexts/identity/application/ports.ts';
import { isAnswerTo } from '../src/contexts/identity/infrastructure/assertion.ts';
import { toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { CODE, FakeAuthenticator, FakeBrowser, FakeServer } from './support/fakes.ts';

const EMAIL = 'hanako@example.com';
const MINUTE = 60_000;

class MemoryLockStore implements AppLockStore {
  lock: AppLock | null = null;
  /** 守る鍵が端末にある */
  guarded = true;
  broken = false;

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
    await Promise.resolve();
    if (this.broken) throw new StorageError('storage');
    return work();
  }
}

/** パスキーを作って登録した人の端末。`open` のたびに、新しいタブを開く */
async function setUp() {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(new FakeServer(), authenticator);
  const identity = await browser.open();
  await identity.requestCode(EMAIL);
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  const recoveryKey = view.text;
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), true);
  await identity.createPasskey();
  expect(identity.state().view.screen).toBe('open');
  const store = new MemoryLockStore();
  const clock = { now: 1_000_000_000, uptime: 0 };
  const pass = (ms: number) => {
    clock.now += ms;
    clock.uptime += ms;
  };
  const listeners = new Set<() => void>();
  /** `note` は、タブを閉じるまで残る控え。渡し直すと、同じタブの読み直しになる */
  const tab = (note: { left: LeftOpen | null } = { left: null }) => {
    let own: (() => void) | undefined;
    const lock = createAppLock({
      store,
      authenticator,
      keys: () => identity.keys.wraps(),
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
  return { authenticator, browser, identity, recoveryKey, store, clock, pass, tab, open };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 入れた後の端末 */
async function setUpLocked() {
  const all = await setUp();
  const lock = await all.open();
  expect(await lock.enable()).toBe(true);
  return { ...all, lock };
}

const entry: Pick<IdentityState, 'view' | 'checks'> = {
  view: { screen: 'entry', notice: null, canReturn: false } satisfies View,
  checks: 0,
};

describe('入れる・切る', () => {
  it('はじめは切で、分かるまでは中身を見せない', async () => {
    const { tab } = await setUp();
    const lock = tab();
    expect(lock.state()).toMatchObject({ phase: 'checking', delay: null });
    await lock.start();
    expect(lock.state()).toMatchObject({ phase: 'open', delay: null });
  });

  it('パスキーで 1 度確かめて、通ったら入る。やめたら入らない', async () => {
    const { authenticator, open, store } = await setUp();
    const lock = await open();
    authenticator.fail('get');
    expect(await lock.enable()).toBe(false);
    expect(lock.state()).toMatchObject({ delay: null, problem: 'passkey-cancelled', busy: null });
    expect(store.lock).toBeNull();
    expect(await lock.enable()).toBe(true);
    expect(lock.state()).toMatchObject({ phase: 'open', delay: MINUTE, canUsePasskey: true });
    expect(authenticator.outputs.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  });

  it('PRF が返らないと入らない。鍵が端末になければ入らない', async () => {
    const { authenticator, open, store } = await setUp();
    const lock = await open();
    for (const passkey of authenticator.passkeys.values()) passkey.secret = null;
    expect(await lock.enable()).toBe(false);
    expect(lock.state().problem).toBe('passkey-no-keys');
    const other = await setUp();
    other.store.guarded = false;
    const memory = await other.open();
    expect(await memory.enable()).toBe(false);
    expect(memory.state()).toMatchObject({ delay: null, problem: 'storage' });
    expect(store.lock).toBeNull();
  });

  it('切るときと長くするときは確かめを求め、短くするときは求めない', async () => {
    const { authenticator, lock, recoveryKey, store } = await setUpLocked();
    const asked = authenticator.asked.length;
    expect(await lock.setDelay((5 * MINUTE) as 300_000, null)).toBe(false);
    expect(lock.state().delay).toBe(MINUTE);
    expect(await lock.setDelay(0, null)).toBe(true);
    expect(authenticator.asked).toHaveLength(asked);
    authenticator.fail('get');
    expect(await lock.setDelay(300_000, 'passkey')).toBe(false);
    expect(store.lock?.delay).toBe(0);
    expect(await lock.setDelay(300_000, 'passkey')).toBe(true);
    expect(store.lock?.delay).toBe(300_000);
    expect(
      await lock.disable({
        recoveryKey: recoveryKey.replace(/^./, (one) => (one === 'A' ? 'B' : 'A')),
      }),
    ).toBe(false);
    expect(store.lock).not.toBeNull();
    expect(await lock.disable({ recoveryKey })).toBe(true);
    expect([store.lock, lock.state().delay]).toEqual([null, null]);
  });
});

describe('閉じる・開く', () => {
  it('新しく開いたタブは閉じていて、つながらなくても、パスキーか復旧キーで開く', async () => {
    const { authenticator, browser, open, recoveryKey } = await setUpLocked();
    browser.server.fail('passkeyKeyWraps');
    browser.server.fail('recoveryKeyWrap');
    const tab = await open();
    expect(tab.state().phase).toBe('locked');
    authenticator.fail('get');
    await tab.unlock('passkey');
    expect(tab.state()).toMatchObject({ phase: 'locked', problem: 'passkey-cancelled' });
    await tab.unlock('passkey');
    expect(tab.state()).toMatchObject({ phase: 'open', problem: null });

    const other = await open();
    await other.unlock({ recoveryKey: 'ちがう' });
    expect(other.state()).toMatchObject({ phase: 'locked', problem: 'recovery-key-typo' });
    await other.unlock({ recoveryKey });
    expect(other.state().phase).toBe('open');
  });

  it('設定を読めなければ、開かずに、もう一度試してもらう', async () => {
    const { store, open } = await setUpLocked();
    store.broken = true;
    const tab = await open();
    expect(tab.state()).toMatchObject({ phase: 'checking', unreadable: 'storage' });
    store.broken = false;
    await tab.start();
    expect(tab.state()).toMatchObject({ phase: 'locked', unreadable: null });
  });

  it('離れて 1 分で閉じる。裏にいる間は、いつも隠す', async () => {
    const { lock, pass } = await setUpLocked();
    lock.left();
    expect(lock.state()).toMatchObject({ phase: 'open', covered: true });
    pass(MINUTE - 1);
    lock.returned();
    expect(lock.state()).toMatchObject({ phase: 'open', covered: false });
    lock.left();
    pass(MINUTE);
    lock.returned();
    expect(lock.state()).toMatchObject({ phase: 'locked', covered: false });
  });

  it('時計を戻しても、開いたままにならない', async () => {
    const { clock, lock } = await setUpLocked();
    lock.left();
    clock.uptime += MINUTE;
    lock.returned();
    expect(lock.state().phase).toBe('locked');
    await lock.unlock('passkey');
    lock.left();
    clock.now -= 2 * MINUTE;
    lock.returned();
    expect(lock.state().phase).toBe('locked');
  });

  it('「すぐ」でも、写真を撮る間は閉じない。5 分たつか、画面に触った後なら閉じる', async () => {
    const { lock, pass } = await setUpLocked();
    await lock.setDelay(0, null);
    lock.expectAway();
    lock.left();
    pass(4 * MINUTE);
    lock.returned();
    expect(lock.state().phase).toBe('open');
    lock.expectAway();
    lock.touched();
    lock.left();
    expect(lock.state().phase).toBe('locked');
    lock.returned();
    await lock.unlock('passkey');
    lock.expectAway();
    lock.left();
    pass(5 * MINUTE);
    lock.check();
    expect(lock.state().phase).toBe('locked');
  });

  it('「すぐ」でも、パスキーの画面で離れて戻ったときに、また閉じない', async () => {
    const { authenticator, lock, pass } = await setUpLocked();
    await lock.setDelay(0, null);
    lock.left();
    lock.returned();
    const answer = authenticator.hold();
    const unlocking = lock.unlock('passkey');
    lock.left();
    pass(10_000);
    answer();
    await unlocking;
    expect(lock.state()).toMatchObject({ phase: 'open', covered: true });
    lock.returned();
    expect(lock.state()).toMatchObject({ phase: 'open', covered: false });
  });

  it('認証器が返らなくても、やり直すか復旧キーで開ける。前の確かめの答えは使わない', async () => {
    const { authenticator, open, recoveryKey } = await setUpLocked();
    const tab = await open();
    const answer = authenticator.hold();
    const first = tab.unlock('passkey');
    await tab.unlock({ recoveryKey: 'ちがう' });
    answer();
    await first;
    expect(tab.state()).toMatchObject({ phase: 'locked', problem: 'recovery-key-typo' });
    authenticator.hold();
    void tab.unlock('passkey');
    await tab.unlock({ recoveryKey });
    expect(tab.state().phase).toBe('open');
  });

  it('ほかのタブで開いても、このタブは開かない。ほかのタブで切っても、1 度は確かめる', async () => {
    const { lock, open } = await setUpLocked();
    const tab = await open();
    await lock.disable('passkey');
    await settle();
    expect(tab.state().phase).toBe('locked');
    await tab.unlock('passkey');
    await settle();
    tab.left();
    tab.returned();
    await settle();
    expect(tab.state().delay).toBeNull();
  });

  it('閉じている間に、ほかのタブで切ったり延ばしたりしたら、開いた後に合わせる', async () => {
    const { lock, open } = await setUpLocked();
    await lock.setDelay(0, null);
    const tab = await open();
    await lock.setDelay(300_000, 'passkey');
    await tab.unlock('passkey');
    expect(tab.state()).toMatchObject({ phase: 'open', delay: 300_000 });
    await lock.setDelay(0, null);
    await settle();
    tab.left();
    expect(tab.state().phase).toBe('locked');
    await lock.disable('passkey');
    await tab.unlock('passkey');
    tab.left();
    tab.returned();
    expect(tab.state()).toMatchObject({ phase: 'open', delay: null });
  });

  it('切るのを書いている間に閉じても、パスキーで開ける', async () => {
    const { lock, store } = await setUpLocked();
    await lock.setDelay(0, null);
    const write = store.update.bind(store);
    store.update = (accountId, change) => {
      lock.left();
      return write(accountId, change);
    };
    await lock.disable('passkey');
    lock.returned();
    expect(store.lock).toBeNull();
    expect(lock.state()).toMatchObject({ phase: 'locked', canUsePasskey: true });
    await lock.unlock('passkey');
    expect(lock.state()).toMatchObject({ phase: 'open', delay: null });
  });

  it('ほかのタブで入れたら、開いているタブにも効く', async () => {
    const { open, pass } = await setUp();
    const [one, other] = [await open(), await open()];
    await one.enable();
    await settle();
    other.left();
    pass(MINUTE);
    other.returned();
    expect(other.state().phase).toBe('locked');
  });
});

describe('アカウントの変化', () => {
  it('ほかの端末で足したパスキーと、作り直した復旧キーに、閉じている間も合わせる', async () => {
    const { authenticator, identity, open, store } = await setUpLocked();
    const old = store.lock;
    if (!old) throw new Error('入っていない');
    store.lock = { ...old, passkeys: [], recovery: { ...old.recovery, version: 9 } };
    const tab = await open();
    await expect.poll(() => tab.state().canUsePasskey).toBe(true);
    expect(tab.state().phase).toBe('locked');
    expect(store.lock).toEqual(old);
    await tab.unlock('passkey');
    expect(tab.state().phase).toBe('open');
    expect([identity.state().view.screen, authenticator.passkeys.size]).toEqual(['open', 1]);
  });

  it('最後のパスキーを消したら切る。閉じている間は、復旧キーで開いてから切る', async () => {
    const { browser, open, recoveryKey, store } = await setUpLocked();
    browser.server.passkeys.clear();
    const tab = await open();
    await expect.poll(() => tab.state().canUsePasskey).toBe(false);
    expect(tab.state()).toMatchObject({ phase: 'locked', turnedOff: false });
    await tab.unlock({ recoveryKey });
    expect(tab.state()).toMatchObject({ phase: 'open', delay: null, turnedOff: true });
    expect(store.lock).toBeNull();
  });

  it('鍵が端末から消えて、中身の画面も閉じたら、確かめずに入口を出す', async () => {
    const { identity, open, store } = await setUpLocked();
    const tab = await open();
    tab.follow(entry);
    await settle();
    expect(tab.state().phase).toBe('locked');
    store.guarded = false;
    // 鍵が消えていても、中身がまだ画面にある
    tab.follow(identity.state());
    await settle();
    expect(tab.state().phase).toBe('locked');
    tab.follow(entry);
    await settle();
    expect(tab.state().phase).toBe('open');
  });
});

describe('ログアウト', () => {
  it('した後は、離れて戻っても閉じない', async () => {
    const { lock, pass, store } = await setUpLocked();
    store.guarded = false;
    lock.follow(entry);
    await settle();
    expect(lock.state().delay).toBeNull();
    lock.left();
    pass(MINUTE);
    lock.returned();
    expect(lock.state().phase).toBe('open');
  });
});

describe('パスキーの応答', () => {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const question = { challenge, rpId: 'app.example', ids: ['a'], origin: 'https://app.example' };
  const client = {
    type: 'webauthn.get',
    challenge: toBase64Url(challenge),
    origin: question.origin,
    crossOrigin: false,
  };
  const answer = async ({ id = 'a', rpId = 'app.example', flags = 0b101, ...rest } = {}) => {
    const utf8 = (text: string) => new TextEncoder().encode(text);
    const data = new Uint8Array(37);
    data.set(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(rpId))));
    data[32] = flags;
    return {
      ...{ id, signature: '', userHandle: '' },
      clientDataJSON: toBase64Url(utf8(JSON.stringify({ ...client, ...rest }))),
      authenticatorData: toBase64Url(data),
    };
  };

  it('いまの問いへの、本人確認を済ませた応答だけを受け取る', async () => {
    expect(await isAnswerTo(question, await answer())).toBe(true);
    expect(await isAnswerTo({ ...question, ids: [] }, await answer({ id: 'b' }))).toBe(true);
    const wrong = [
      { id: 'b' },
      { rpId: 'other.example' },
      // 本人がいただけ、本人確認だけ
      { flags: 0b001 },
      { flags: 0b100 },
      { type: 'webauthn.create' },
      { challenge: toBase64Url(new Uint8Array(32)) },
      { origin: 'https://other.example' },
      { crossOrigin: true },
    ];
    for (const change of wrong) {
      expect(await isAnswerTo(question, await answer(change)), JSON.stringify(change)).toBe(false);
    }
    for (const broken of [{ authenticatorData: 'AAAA' }, { clientDataJSON: 'bnVsbA' }]) {
      expect(await isAnswerTo(question, { ...(await answer()), ...broken })).toBe(false);
    }
  });
});

describe('読み直し', () => {
  /** 開いたタブで、離れて (読み直しでは、画面が消える直前に離れる)、同じ控えで開き直す */
  async function setUpReload(delay: 0 | 60_000 | 300_000) {
    const all = await setUp();
    const note: { left: LeftOpen | null } = { left: null };
    const lock = await all.open(note);
    expect(await lock.enable()).toBe(true);
    expect(await lock.setDelay(delay, 'passkey')).toBe(true);
    return { ...all, lock, note, reload: () => all.open(note) };
  }

  it('選んだ長さの間は求めず、過ぎたら求める', async () => {
    const { lock, pass, reload } = await setUpReload(300_000);
    lock.left();
    const second = await reload();
    expect(second.state()).toMatchObject({ phase: 'open', delay: 300_000, covered: false });
    second.left();
    pass(300_000 - 1);
    const third = await reload();
    expect(third.state().phase).toBe('open');
    third.left();
    pass(300_000);
    expect((await reload()).state().phase).toBe('locked');
  });

  it('設定を読み終える前に、画面が見えたと伝わっても、求めない', async () => {
    const { lock, note, tab } = await setUpReload(300_000);
    lock.left();
    const second = tab(note);
    const started = second.start();
    second.returned();
    await started;
    expect(second.state().phase).toBe('open');
  });

  it('「すぐ」なら、いつも求める', async () => {
    const { lock, reload } = await setUpReload(0);
    lock.left();
    expect((await reload()).state().phase).toBe('locked');
  });

  it('閉じた画面は、読み直しても抜けられない', async () => {
    const { lock, note, pass, reload } = await setUpReload(300_000);
    lock.left();
    pass(300_000);
    lock.returned();
    expect(lock.state().phase).toBe('locked');
    lock.left();
    expect(note.left).toBeNull();
    const second = await reload();
    expect(second.state().phase).toBe('locked');
    second.left();
    expect((await reload()).state().phase).toBe('locked');
  });

  it('離れた印は 1 度だけ使い、戻ったら消す。印がなければ求める', async () => {
    const { lock, note, reload } = await setUpReload(300_000);
    lock.left();
    lock.returned();
    expect(note.left).toBeNull();
    // 離れたことが伝わらないまま、落ちた
    expect((await reload()).state().phase).toBe('locked');
  });

  it('時計を戻したとき、別の人の控え、見えない間の起動では求める', async () => {
    const { lock, note, clock, pass, tab, reload } = await setUpReload(300_000);
    lock.left();
    const left = note.left;
    expect(left).not.toBeNull();
    clock.now -= 1;
    expect((await reload()).state().phase).toBe('locked');
    pass(1);
    note.left = left && { ...left, accountId: 'dare-ka' };
    expect((await reload()).state().phase).toBe('locked');
    note.left = left;
    const hidden = tab(note);
    hidden.left();
    await hidden.start();
    expect(hidden.state().phase).toBe('locked');
  });
});
