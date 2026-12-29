import { describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const TARO = 'taro@example.com';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  viewOf(identity, 'code');
  await identity.verifyCode(CODE);
}

/** 控えの確かめまで進み、控えた復旧キーを返す */
async function note(identity: Identity): Promise<string> {
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  viewOf(identity, 'recovery-key-check');
  return text;
}

async function signUp(
  identity: Identity,
  { email = HANAKO, remember = true } = {},
): Promise<string> {
  await enter(identity, email);
  const text = await note(identity);
  await identity.register(text.slice(-4), remember);
  expect(viewOf(identity, 'open').connection).toBe('online');
  return text;
}

describe('登録', () => {
  it('応答が届かなければ、同じ内容で送り直し、アカウントを 1 つだけ作る', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    server.lose('register');
    server.lose('register');

    await identity.register(text.slice(-4), true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'registration-unknown' },
      problem: 'unreachable',
    });
    expect([store.current, store.candidate?.accountId]).toEqual([
      null,
      server.registrations[0]?.accountId,
    ]);
    await identity.retryRegistration();
    await identity.retryRegistration();

    viewOf(identity, 'open');
    expect(server.registrations).toHaveLength(3);
    expect(server.registrations[1]).toEqual(server.registrations[0]);
    expect(server.registrations[2]).toEqual(server.registrations[0]);
    expect(server.accounts.size).toBe(1);
    expect(store.current?.accountId).toBe(server.registrations[0]?.accountId);
    expect(store.candidate).toBeNull();
    // 使い終わった証しは、メモリからも消す
    expect(server.authKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it('結果が分からないまま時間が切れ、登録できていなかったら、同じ鍵で続ける', async () => {
    const browser = new FakeBrowser();
    const { server } = browser;
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    server.fail('register');
    await identity.register(text.slice(-4), true);
    server.session = null;
    await identity.retryRegistration();
    expect(viewOf(identity, 'entry').notice).toBe('unfinished');

    await enter(identity);

    viewOf(identity, 'open');
    expect(server.accounts.size).toBe(1);
    // 控えた復旧キーで開ける
    await identity.signOut();
    await enter(identity);
    await identity.unlockWithRecoveryKey(text, true);
    viewOf(identity, 'open');
  });

  it('送る前に時間が切れたら、同じアドレスには同じ復旧キーを、違うアドレスには新しいものを見せる', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    browser.server.session = null;
    await identity.register(text.slice(-4), true);
    expect(viewOf(identity, 'entry').notice).toBe('session-expired');

    await enter(identity);
    expect(viewOf(identity, 'recovery-key').text).toBe(text);

    browser.server.session = null;
    const again = await note(identity);
    await identity.register(again.slice(-4), true);
    await enter(identity, TARO);
    expect(viewOf(identity, 'recovery-key').text).not.toBe(text);
  });

  it('届く前に失敗しただけなら、復旧キーをもう一度見られる', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    browser.server.fail('session');
    await identity.register(text.slice(-4), true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'recovery-key-check' },
      problem: 'unreachable',
    });
    await identity.showRecoveryKey();
    expect(viewOf(identity, 'recovery-key').text).toBe(text);
  });

  it('最後の 4 文字が違えば、送らない', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    await identity.register(text.slice(0, 4) === text.slice(-4) ? '0000' : text.slice(0, 4), true);
    expect(identity.state().problem).toBe('ending-mismatch');
    expect(browser.server.registrations).toEqual([]);
    expect(browser.store.candidate).toBeNull();
  });

  it('端末に置けなければ送らず、覚えないことを選べば進める', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    browser.store.broken = true;
    await identity.register(text.slice(-4), true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'recovery-key-check' },
      problem: 'storage',
    });
    expect(browser.server.registrations).toEqual([]);
    browser.store.broken = false;
    await identity.register(text.slice(-4), false);
    expect(viewOf(identity, 'open').account.deviceId).toBeNull();
    expect(browser.store).toMatchObject({ current: null, candidate: null });
  });

  it('ほかの端末で登録が済んでいたら、作りかけの鍵を捨てる', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    const other = new FakeBrowser(browser.server);
    await signUp(await other.open());
    browser.server.session = { state: 'registration' };

    await identity.register(text.slice(-4), true);

    viewOf(identity, 'recovery-key-void');
    expect(identity.state().drafting).toBe(false);
    expect(browser.store.candidate).toBeNull();
    await identity.start();
    viewOf(identity, 'entry');
  });

  it('ほかのタブで登録が済んでいたら、開く前に、控えた復旧キーが使えないことを伝える', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    expect(identity.state().drafting).toBe(true);
    await signUp(await browser.open());

    await identity.register(text.slice(-4), true);
    expect(viewOf(identity, 'entry').notice).toBe('session-expired');
    await enter(identity);

    viewOf(identity, 'recovery-key-void');
    await identity.start();
    viewOf(identity, 'open');
  });
});

describe('覚えた端末', () => {
  it('セッションが切れても鍵を残して見せ、コードだけで戻れる', async () => {
    const browser = new FakeBrowser();
    await signUp(await browser.open());
    const device = browser.store.current;
    browser.server.session = null;

    const identity = await browser.open();
    expect(viewOf(identity, 'open').connection).toBe('signed-out');
    expect(browser.store.current).toBe(device);
    identity.signIn();
    expect(viewOf(identity, 'entry').canReturn).toBe(true);
    await enter(identity);

    expect(viewOf(identity, 'open').connection).toBe('online');
    expect(browser.store.current).toBe(device);
  });

  it('「外された」と返ったときだけ、鍵を消す', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    await signUp(await browser.open());
    const device = store.current;
    server.session = null;
    for (const method of ['deviceStatusChallenge', 'deviceStatus'] as const) {
      for (const code of ['unreachable', 'trouble', 'proof-rejected', 'unauthenticated'] as const) {
        server.fail(method, code);
        expect(viewOf(await browser.open(), 'open').connection).toBe('signed-out');
        expect(store.current).toBe(device);
      }
    }
    server.removeDevices();

    expect(viewOf(await browser.open(), 'entry').notice).toBe('device-removed');
    expect(store.current).toBeNull();
  });

  it('外された端末でコードを入れても、鍵を消してから復旧キーを求める', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const text = await signUp(await browser.open());
    const identity = await browser.open();
    server.session = null;
    await identity.wake();
    identity.signIn();
    server.removeDevices();
    await enter(identity);
    expect(viewOf(identity, 'unlock')).toMatchObject({ deviceRemoved: true, canRemember: true });
    expect(store.current).toBeNull();
    await identity.unlockWithRecoveryKey(text, true);
    viewOf(identity, 'open');
  });

  it('つながらなければ、鍵を使って見せる。機能が切なら見せない', async () => {
    const browser = new FakeBrowser();
    await signUp(await browser.open());
    browser.server.offline = true;
    const identity = await browser.open();
    expect(viewOf(identity, 'open').connection).toBe('offline');
    browser.server.offline = false;
    await identity.wake();
    expect(viewOf(identity, 'open').connection).toBe('online');
    browser.server.fail('session', 'trouble');
    expect(viewOf(await browser.open(), 'open').connection).toBe('trouble');
    browser.server.fail('session', 'closed');
    viewOf(await browser.open(), 'closed');
    expect(browser.store.current).not.toBeNull();
  });

  it('起動の確かめの間に電波が切れても、終わってから確かめ直す', async () => {
    const browser = new FakeBrowser();
    const { server } = browser;
    await signUp(await browser.open());
    const identity = browser.tab();
    const release = server.hold('session');
    const starting = identity.start();
    await vi.waitFor(() => {
      expect(viewOf(identity, 'open').connection).toBe('checking');
    });
    // つながるという答えが届く前に、切れた
    void identity.wake();
    release();
    await starting;
    server.offline = true;
    await vi.waitFor(() => {
      expect(viewOf(identity, 'open').connection).toBe('offline');
    });
  });

  it('応答が遅くても、待たせずに見せる', async () => {
    const browser = new FakeBrowser();
    await signUp(await browser.open());
    const release = browser.server.hold('session');
    const identity = browser.tab();
    const starting = identity.start();
    await vi.waitFor(() => {
      expect(viewOf(identity, 'open').connection).toBe('checking');
    });
    release();
    await starting;
    expect(viewOf(identity, 'open').connection).toBe('online');
  });

  it('登録できたか分からない鍵では、オフラインの中身を見せない', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    browser.server.fail('register');
    await identity.register(text.slice(-4), true);
    browser.server.offline = true;
    expect(viewOf(await browser.open(), 'unreachable').reason).toBe('offline');
  });

  it('新しい版のデータがあれば、消さずに止まる', async () => {
    const browser = new FakeBrowser();
    await signUp(await browser.open());
    browser.store.unreadable = 'outdated';
    browser.server.calls.length = 0;
    expect(viewOf(await browser.open(), 'unreachable').reason).toBe('outdated');
    expect(browser.server.calls).toEqual([]);
    expect(browser.store.current).not.toBeNull();
  });

  it('端末の鍵だけがブラウザに消されていたら、ログインからやり直す', async () => {
    const browser = new FakeBrowser();
    const text = await signUp(await browser.open());
    await browser.store.clear();
    const identity = await browser.open();
    expect(viewOf(identity, 'entry').notice).toBe('keys-lost');
    expect(browser.server.session).toBeNull();
    await enter(identity);
    await identity.unlockWithRecoveryKey(text, true);
    viewOf(identity, 'open');
  });
});

describe('復旧キーで開く', () => {
  async function newDevice(remember = true) {
    const first = new FakeBrowser();
    const text = await signUp(await first.open());
    first.server.session = null;
    const browser = new FakeBrowser(first.server);
    const identity = await browser.open();
    await enter(identity);
    viewOf(identity, 'unlock');
    browser.server.calls.length = 0;
    browser.server.authKeys.length = 0;
    return { browser, identity, text, remember };
  }

  it('打ち間違いは、送らずに断る。別のキーでは開けず、何も残さない', async () => {
    const { browser, identity, text } = await newDevice();
    await identity.unlockWithRecoveryKey(text.slice(0, -1), true);
    expect(identity.state().problem).toBe('recovery-key-typo');
    expect(browser.server.calls).toEqual([]);

    const other = new FakeBrowser();
    await identity.unlockWithRecoveryKey(await signUp(await other.open()), true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'unlock' },
      problem: 'recovery-key-wrong',
    });
    expect(browser.server.authKeys).toEqual([]);
    expect(browser.store.candidate).toBeNull();
  });

  it('「開く」を送る前に端末の鍵を置き、応答が届かなくても、次はコードだけで開く', async () => {
    const { browser, identity, text } = await newDevice();
    browser.server.lose('unlockWithAuthKey');
    await identity.unlockWithRecoveryKey(text, true);
    expect(identity.state().problem).toBe('unreachable');
    expect(browser.store.candidate).not.toBeNull();
    await identity.unlockWithRecoveryKey(text, true);
    expect(viewOf(identity, 'entry').notice).toBe('unfinished');

    await enter(identity);

    viewOf(identity, 'open');
    expect(browser.store.current).not.toBeNull();
    expect(browser.server.authKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it('覚えない端末では鍵を置かず、開き直すと、端末の登録なしで開く', async () => {
    const { browser, identity, text } = await newDevice();
    await identity.unlockWithRecoveryKey(text, false);
    viewOf(identity, 'open');
    expect(browser.store).toMatchObject({ current: null, candidate: null });
    const devices = browser.server.devices.size;

    const reopened = await browser.open();
    expect(viewOf(reopened, 'unlock').canRemember).toBe(false);
    await reopened.unlockWithRecoveryKey(text, true);
    expect(viewOf(reopened, 'open').account.deviceId).toBeNull();
    expect(browser.store).toMatchObject({ current: null, candidate: null });
    expect(browser.server.devices.size).toBe(devices);
  });
});

describe('サーバーの答えだけでは、覚えた端末の鍵を失わない', () => {
  /** 覚えた端末に、サーバーが「開いた・端末なし」と答える */
  async function claimedOpen() {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const text = await signUp(await browser.open());
    const device = store.current;
    const accountId = device?.accountId ?? '';
    server.session = { state: 'open', sessionId: crypto.randomUUID(), accountId, deviceId: null };
    return { browser, server, store, text, device };
  }

  it('「開いた・端末なし」と答えても残し、鍵を開き直しても消さない', async () => {
    const { browser, server, store, text, device } = await claimedOpen();
    const identity = await browser.open();
    expect(viewOf(identity, 'unlock').canRemember).toBe(false);
    expect(store.current).toBe(device);
    await identity.unlockWithRecoveryKey(text, true);
    viewOf(identity, 'open');
    await identity.wake();
    expect(store.current).toBe(device);

    server.offline = true;
    expect(viewOf(await browser.open(), 'open')).toMatchObject({
      connection: 'offline',
      account: { deviceId: device?.deviceId },
    });
  });

  it.each([
    ['覚えた端末で開き直した後でも', true],
    ['まだ確かめ直していなくても', false],
  ])('前に「覚えない」を選んだ画面は、その後に覚えた鍵を消さない: %s', async (_name, reopened) => {
    const { browser, server, store, text } = await claimedOpen();
    await store.clear();
    server.session = null;
    const first = await browser.open();
    await enter(first);
    server.lose('unlockWithAuthKey', 'trouble');
    await first.unlockWithRecoveryKey(text, false);
    expect(first.state().problem).toBe('trouble');

    const second = await browser.open();
    await enter(second);
    await second.unlockWithRecoveryKey(text, true);
    const { accountId } = viewOf(second, 'open').account;
    const device = store.current;
    expect(device).not.toBeNull();
    const deceive = () => {
      server.session = { state: 'open', sessionId: crypto.randomUUID(), accountId, deviceId: null };
    };
    // ほかのタブの知らせで確かめ直すより先に、おかしな答えに替える
    if (!reopened) deceive();
    await browser.idle();
    if (reopened) {
      await first.start();
      viewOf(first, 'open');
      deceive();
    }
    await first.start();
    expect(store.current).toBe(device);
  });

  it('前に「覚えない」を選んだ画面は、その後に覚えた別のアカウントの鍵も消さない', async () => {
    const { browser, server, store, text } = await claimedOpen();
    const { accountId } = store.current ?? expect.fail();
    await store.clear();
    server.session = null;
    const first = await browser.open();
    await enter(first);
    server.lose('unlockWithAuthKey', 'trouble');
    await first.unlockWithRecoveryKey(text, false);
    expect(first.state().problem).toBe('trouble');

    server.session = null;
    await signUp(await browser.open(), { email: TARO });
    const other = store.current;
    expect(other?.accountId).not.toBe(accountId);
    expect(other).not.toBeNull();

    server.session = { state: 'open', sessionId: crypto.randomUUID(), accountId, deviceId: null };
    await browser.idle();
    await first.start();
    expect(store.current).toBe(other);
  });

  it('外されたと返れば消す', async () => {
    const { browser, server, store } = await claimedOpen();
    server.removeDevices();
    expect(viewOf(await browser.open(), 'entry').notice).toBe('device-removed');
    expect(store.current).toBeNull();
  });

  it('保管庫の鍵の包みが 1 つもなければ開かず、端末の保存を変えない', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const identity = await browser.open();
    const text = await signUp(identity);
    const device = store.current;
    // 端末の署名を受け付けず、鍵を開き直させる
    for (const known of server.devices.values()) known.accountId = 'other';
    server.session = null;
    server.withoutVaults = true;
    const again = await browser.open();
    again.signIn();
    await enter(again);
    viewOf(again, 'unlock');
    for (const remember of [true, false]) {
      await again.unlockWithRecoveryKey(text, remember);
      expect(again.state()).toMatchObject({ view: { screen: 'unlock' }, problem: 'trouble' });
    }
    expect([store.current, store.candidate]).toEqual([device, null]);
    expect(server.calls).not.toContain('unlockWithAuthKey');
  });
});

describe('違うアカウント', () => {
  async function shared() {
    const browser = new FakeBrowser();
    const first = await browser.open();
    const taro = await signUp(first, { email: TARO });
    await first.signOut();
    await signUp(first);
    browser.server.session = null;
    const identity = await browser.open();
    identity.signIn();
    return { browser, identity, taro, hanako: browser.store.current };
  }

  it('開くまでは前の人の鍵を残し、開いたら入れ替える', async () => {
    const { browser, identity, taro, hanako } = await shared();
    await enter(identity, TARO);
    expect(viewOf(identity, 'unlock').replacesOther).toBe(true);
    await identity.unlockWithRecoveryKey(taro.slice(0, 8), true);
    expect(browser.store.current).toBe(hanako);
    await identity.leaveUnlock();
    expect(browser.store.current).toBe(hanako);

    await enter(identity, TARO);
    await identity.unlockWithRecoveryKey(taro, true);

    const { account } = viewOf(identity, 'open');
    expect(account.accountId).not.toBe(hanako?.accountId);
    expect(browser.store.current?.accountId).toBe(account.accountId);
  });

  it('覚えずに開いたら、前の人の鍵を消す。消せなければ、同じ画面で確かめ直したときに消す', async () => {
    const { browser, identity, taro, hanako } = await shared();
    await enter(identity, TARO);
    browser.store.broken = true;
    await identity.unlockWithRecoveryKey(taro, false);
    expect(viewOf(identity, 'unreachable').reason).toBe('storage');
    expect(browser.store.current).toBe(hanako);
    browser.store.broken = false;

    // ほかの画面は、本人が選んだことを知らない。消すことを伝え、鍵を開いてから消す
    const other = await browser.open();
    expect(viewOf(other, 'unlock').replacesOther).toBe(true);
    expect(browser.store.current).toBe(hanako);

    await identity.start();
    viewOf(identity, 'unlock');
    expect(browser.store.current).toBeNull();
  });

  it('覚えられない画面で開いても、前の人の鍵を消す', async () => {
    const { browser, identity, taro, hanako } = await shared();
    await enter(identity, TARO);
    browser.store.broken = true;
    await identity.unlockWithRecoveryKey(taro, false);
    browser.store.broken = false;
    const other = await browser.open();
    expect(browser.store.current).toBe(hanako);
    await other.unlockWithRecoveryKey(taro, true);
    viewOf(other, 'open');
    expect(browser.store.current).toBeNull();
  });

  it('前の人の中身を見ていたタブで別のアカウントに入ると、確かめ直しに失敗しても戻らない', async () => {
    const browser = new FakeBrowser();
    const { server } = browser;
    const first = await browser.open();
    const taro = await signUp(first, { email: TARO });
    await first.signOut();
    await signUp(first);
    server.session = null;
    await first.wake();
    first.signIn();
    // 太郎の「開く」が、端末の鍵を置いた後で途切れた
    await enter(first, TARO);
    server.lose('unlockWithAuthKey');
    await first.unlockWithRecoveryKey(taro, true);
    await first.unlockWithRecoveryKey(taro, true);
    expect(viewOf(first, 'entry').notice).toBe('unfinished');
    await first.requestCode(TARO);
    server.fail('unlockChallenge');
    await first.verifyCode(CODE);
    expect(viewOf(first, 'unreachable').reason).toBe('offline');
    await first.start();
    viewOf(first, 'open');
    expect(browser.store.current?.accountId).toBe(server.accounts.get(TARO)?.id);
  });

  it('署名で開ける 1 日の数に達していたら、端末の鍵を残したまま、復旧キーで開ける', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    const recoveryKey = await signUp(identity);
    browser.server.session = null;
    await identity.wake();
    identity.signIn();
    browser.server.fail('unlockChallenge', 'daily-limit');
    await enter(identity);
    viewOf(identity, 'unlock');
    expect(browser.store.current).not.toBeNull();
    await identity.unlockWithRecoveryKey(recoveryKey, true);
    viewOf(identity, 'open');
  });

  it('やめたときは、途中まで置いた鍵だけを消し、前の人の中身には戻れる', async () => {
    const { browser, identity, taro, hanako } = await shared();
    await enter(identity, TARO);
    browser.server.fail('unlockWithAuthKey', 'too-many-requests');
    await identity.unlockWithRecoveryKey(taro, true);
    expect(browser.store.candidate).not.toBeNull();
    await identity.leaveUnlock();
    expect(viewOf(identity, 'entry').canReturn).toBe(true);
    expect(browser.store).toMatchObject({ current: hanako, candidate: null });
  });
});

describe('ログアウト', () => {
  it.each(['signOut', 'signIn'] as const)('起動の確かめを待たずに %s できる', async (action) => {
    const browser = new FakeBrowser();
    await signUp(await browser.open());
    const release = browser.server.hold('session');
    const identity = browser.tab();
    const starting = identity.start();
    await vi.waitFor(() => {
      expect(viewOf(identity, 'open').connection).toBe('checking');
    });
    const done = identity[action]();
    await vi.waitFor(() => {
      viewOf(identity, 'entry');
    });
    if (action === 'signOut') expect(browser.store.current).toBeNull();
    release();
    await Promise.all([starting, done]);
    expect(identity.state()).toMatchObject({ view: { screen: 'entry' }, busy: false });
  });

  it('コードを確かめる前にも、伝えていないログアウトを送る', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await identity.requestCode(HANAKO);
    browser.store.logoutPending = true;
    browser.server.calls.length = 0;
    await identity.verifyCode(CODE);
    expect(browser.server.calls).toEqual(['logOut', 'verifyEmailCode']);
  });

  it.each([true, false])(
    '登録の途中でほかのタブがログアウトしたら、開かない (覚える: %s)',
    async (remember) => {
      const browser = new FakeBrowser();
      const { server, store } = browser;
      await signUp(await browser.open());
      server.session = null;
      const other = await browser.open();
      const identity = await browser.open();
      identity.signIn();
      await enter(identity, TARO);
      const text = await note(identity);
      const release = server.hold('register');
      const registering = identity.register(text.slice(-4), remember);
      await vi.waitFor(() => {
        expect(server.calls.at(-1)).toBe('register');
      });
      const leaving = other.signOut();
      await vi.waitFor(() => {
        viewOf(other, 'entry');
      });
      release();
      await Promise.all([registering, leaving]);
      await browser.idle();
      viewOf(identity, 'entry');
      await identity.start();
      viewOf(identity, 'entry');
      expect(server.session).toBeNull();
      expect(store).toMatchObject({ current: null, candidate: null, logoutPending: false });
    },
  );

  it('つながらなくても鍵をすぐに消し、次のログインより前にサーバーに伝える', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const identity = await browser.open();
    await signUp(identity);
    server.offline = true;
    await identity.signOut();
    expect(viewOf(identity, 'entry').notice).toBe('signed-out-here');
    expect(store).toMatchObject({ current: null, candidate: null, logoutPending: true });
    await identity.requestCode(HANAKO);
    expect(identity.state().problem).toBe('unreachable');

    server.offline = false;
    server.calls.length = 0;
    await identity.requestCode(HANAKO);
    expect(server.calls).toEqual(['logOut', 'requestEmailCode']);
    expect(store.logoutPending).toBe(false);
  });

  it('電波が戻ったら、入口にいる間に伝える', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await signUp(identity);
    browser.server.offline = true;
    await identity.signOut();
    browser.server.offline = false;
    await identity.wake();
    expect(viewOf(identity, 'entry').notice).toBe('signed-out');
    expect(browser.server.session).toBeNull();
  });

  it('確かめ直しの途中でログアウトしても、中身の画面には戻らない', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await signUp(identity);
    browser.server.calls.length = 0;
    const release = browser.server.hold('session');
    const waking = identity.wake();
    await vi.waitFor(() => {
      expect(browser.server.calls.at(-1)).toBe('session');
    });
    const leaving = identity.signOut();
    release();
    await Promise.all([waking, leaving]);
    expect(viewOf(identity, 'entry').notice).toBe('signed-out');
    expect(browser.store.current).toBeNull();
    expect(browser.server.session).toBeNull();
  });

  it('確かめ直しが重なっている間に電波が切れてログアウトしても、入口のまま、後で送ると伝える', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await signUp(identity);
    browser.server.calls.length = 0;
    const release = browser.server.hold('session');
    const waking = identity.wake();
    await vi.waitFor(() => {
      expect(browser.server.calls.at(-1)).toBe('session');
    });
    // 電波が切れた知らせ。前の確かめが終わってから、もう一度確かめる
    browser.server.offline = true;
    const again = identity.wake();
    const leaving = identity.signOut();
    release();
    await Promise.all([waking, again, leaving]);
    await browser.idle();
    expect(viewOf(identity, 'entry').notice).toBe('signed-out-here');
    expect(browser.store).toMatchObject({ current: null, logoutPending: true });
  });

  it('鍵を消せなければ、ログアウトしたと言わない', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await signUp(identity);
    browser.store.broken = true;
    await identity.signOut();
    expect(identity.state()).toMatchObject({ view: { screen: 'open' }, problem: 'cannot-erase' });
  });

  it('ほかのタブも、覚えない端末のメモリの鍵も閉じる', async () => {
    const browser = new FakeBrowser();
    const first = await browser.open();
    await signUp(first, { remember: false });
    const second = await browser.open();
    viewOf(second, 'unlock');
    await second.signOut();
    await browser.idle();
    viewOf(first, 'entry');
    // メモリにも残っていない
    await first.wake();
    await first.start();
    viewOf(first, 'entry');
  });
});

describe('コード', () => {
  it('続けて申し込んでも、1 分に 1 通だけにする', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await identity.requestCode(HANAKO);
    const requests = () =>
      browser.server.calls.filter((name) => name === 'requestEmailCode').length;
    await identity.resendCode();
    identity.leaveCode();
    await identity.requestCode(` ${HANAKO.toUpperCase()} `);
    viewOf(identity, 'code');
    expect(requests()).toBe(1);
    browser.time += 60_000;
    await Promise.all([identity.resendCode(), identity.resendCode()]);
    expect(requests()).toBe(2);
    expect(viewOf(identity, 'code').resent).toBe(1);
  });

  it('形のおかしいアドレスとコードは送らない', async () => {
    const browser = new FakeBrowser();
    const identity = await browser.open();
    await identity.requestCode('hanako');
    expect(identity.state().problem).toBe('invalid-email');
    await identity.requestCode(HANAKO);
    await identity.verifyCode('12345');
    expect(identity.state().problem).toBe('invalid-code');
    expect(browser.server.calls).toEqual(['session', 'requestEmailCode']);
    await identity.verifyCode('000000');
    expect(identity.state().problem).toBe('code-rejected');
  });
});
