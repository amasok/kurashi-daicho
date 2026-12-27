// パスキーの画面の流れを壊しにいく側のテスト: ほかのタブ、二度押し、途中の失敗、鍵の消し忘れ
import { describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser, type FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const TARO = 'taro@example.com';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

async function signUp(
  authenticator = new FakeAuthenticator(),
  { server, email = HANAKO }: { server?: FakeServer; email?: string } = {},
) {
  const browser = new FakeBrowser(server, authenticator);
  const identity = await browser.open();
  await enter(identity, email);
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), true);
  viewOf(identity, 'passkey-setup');
  return { browser, server: browser.server, authenticator, identity, recoveryKey: text };
}

/** パスキーのある人が、鍵のない端末を開いたところ */
async function newDevice() {
  const made = await signUp();
  await made.identity.createPasskey();
  made.server.session = null;
  const browser = new FakeBrowser(made.server, made.authenticator);
  return { ...made, browser, identity: await browser.open() };
}

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));
const secrets = (server: FakeServer, authenticator: FakeAuthenticator) => [
  ...server.authKeys,
  ...authenticator.outputs,
];
const calls = (server: FakeServer, name: string) =>
  server.calls.filter((call) => call === name).length;

async function asked(authenticator: FakeAuthenticator, count: number) {
  await vi.waitFor(() => {
    expect(authenticator.asked).toHaveLength(count);
  });
}

describe('二度押し', () => {
  it('パスキーで入る・鍵を開く・作るは、続けて押しても認証器を 1 回だけ呼ぶ', async () => {
    const { identity, authenticator, server } = await newDevice();
    await Promise.all([identity.logInWithPasskey(true), identity.logInWithPasskey(true)]);
    viewOf(identity, 'open');
    expect([authenticator.asked, calls(server, 'logInWithPasskey')]).toEqual([
      ['create', 'get'],
      1,
    ]);

    await identity.keys.start({ kind: 'add-passkey' });
    await Promise.all([identity.keys.open('passkey'), identity.keys.open('passkey')]);
    viewOf(identity, 'passkey-setup');
    expect(authenticator.asked).toHaveLength(3);
  });

  it('作るを続けて押しても、足すのは 1 回', async () => {
    const { identity, authenticator, server } = await signUp();
    await Promise.all([identity.createPasskey(), identity.createPasskey()]);
    viewOf(identity, 'open');
    expect([authenticator.asked, calls(server, 'addPasskey')]).toEqual([['create'], 1]);
  });
});

describe('操作を待つ間の、ほかのタブ', () => {
  it('「パスキーで開く」の間にログアウトしたら、開かず、PRF の出力を消す', async () => {
    const { identity, authenticator, server, browser } = await newDevice();
    const other = await browser.open();
    await enter(identity);
    viewOf(identity, 'unlock');
    const release = authenticator.hold();
    const opening = identity.unlockWithPasskey(true);
    await asked(authenticator, 2);
    await other.signOut();
    release();
    await opening;
    await browser.idle();
    expect(identity.state().view.screen).toBe('entry');
    expect([browser.store.current, browser.store.candidate]).toEqual([null, null]);
    expect(calls(server, 'unlockWithAuthKey')).toBe(0);
    expect(allZero(secrets(server, authenticator))).toBe(true);
  });

  it('設定で鍵を開く間にログアウトしたら、作る画面に進まない', async () => {
    const { identity, authenticator, server, browser } = await signUp();
    await identity.createPasskey();
    await identity.keys.start({ kind: 'add-passkey' });
    const other = await browser.open();
    const release = authenticator.hold();
    const opening = identity.keys.open('passkey');
    await asked(authenticator, 2);
    await other.signOut();
    release();
    await opening;
    await browser.idle();
    expect(identity.state().view.screen).toBe('entry');
    await identity.createPasskey();
    expect(calls(server, 'addPasskey')).toBe(1);
    expect(allZero(secrets(server, authenticator))).toBe(true);
  });

  it('作る前に別のアカウントに入っていたら、そのアカウントに足さない', async () => {
    const taro = await signUp(new FakeAuthenticator(), { email: TARO });
    const { server } = taro;
    const theirs = server.session;
    const hanako = await signUp(new FakeAuthenticator(), { server });
    server.session = theirs;
    await hanako.identity.createPasskey();
    expect(hanako.identity.state()).toMatchObject({
      view: { screen: 'passkey-setup' },
      problem: 'unauthenticated',
    });
    expect(server.passkeys.size).toBe(0);
  });

  it('認証器の操作の間に別のアカウントに入っていたら、足さない', async () => {
    const taro = await signUp(new FakeAuthenticator(), { email: TARO });
    const { server } = taro;
    const theirs = server.session;
    const { identity, authenticator } = await signUp(new FakeAuthenticator(), { server });
    const release = authenticator.hold();
    const creating = identity.createPasskey();
    await asked(authenticator, 1);
    server.session = theirs;
    release();
    await creating;
    expect(identity.state().problem).toBe('unauthenticated');
    expect([server.passkeys.size, calls(server, 'addPasskey')]).toEqual([0, 0]);
    expect(allZero(authenticator.outputs)).toBe(true);
  });
});

describe('別のアカウントのパスキー', () => {
  it('覚えた鍵がある端末では、消すことを伝えるまで、置き換えない', async () => {
    const shared = new FakeAuthenticator();
    const taro = await signUp(shared, { email: TARO });
    await taro.identity.createPasskey();
    const { server } = taro;
    server.session = null;
    const hanako = await signUp(new FakeAuthenticator(), { server });
    await hanako.identity.leavePasskeySetup();
    const kept = hanako.browser.store.current?.accountId;
    server.session = null;

    const browser = new FakeBrowser(server, shared);
    browser.store.current = hanako.browser.store.current;
    const identity = await browser.open();
    identity.signIn();
    await identity.logInWithPasskey(true);
    expect(viewOf(identity, 'unlock').replacesOther).toBe(true);
    expect(browser.store.current?.accountId).toBe(kept);
    expect(calls(server, 'unlockWithAuthKey')).toBe(0);
    expect(allZero(shared.outputs)).toBe(true);
  });
});

describe('途中の失敗でも、AK と PRF の出力を消す', () => {
  it.each(['session', 'passkeyKeyWraps', 'vaultKeyWraps', 'unlockWithAuthKey'] as const)(
    'パスキーで入った後に %s が失敗する',
    async (method) => {
      const { identity, server, authenticator } = await newDevice();
      server.fail(method);
      await identity.logInWithPasskey(true);
      expect(identity.state().busy).toBe(false);
      expect(allZero(secrets(server, authenticator))).toBe(true);
    },
  );

  it.each(['logInWithPasskey', 'unlockWithAuthKey'] as const)(
    '%s の応答だけが届かなくても、もう一度押せば開ける',
    async (method) => {
      const { identity, server, authenticator } = await newDevice();
      server.lose(method);
      await identity.logInWithPasskey(true);
      expect(identity.state().problem).toBe('unreachable');
      expect(allZero(secrets(server, authenticator))).toBe(true);
      await identity.logInWithPasskey(true);
      // 「鍵を開く」に残ったときは、そこから開く
      if (identity.state().view.screen === 'unlock') await identity.unlockWithPasskey(true);
      viewOf(identity, 'open');
    },
  );

  it('オフラインでは入口に残り、認証器を呼ばない', async () => {
    const { identity, server, authenticator } = await newDevice();
    server.offline = true;
    await identity.logInWithPasskey(true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'entry' },
      problem: 'unreachable',
      busy: false,
    });
    expect(authenticator.asked).toEqual(['create']);
  });

  it('作った後の確かめの間にログアウトしたら、足さず、出力を消して、端末にも残さない', async () => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = 'on-get';
    const { identity, server, browser } = await signUp(authenticator);
    const other = await browser.open();
    authenticator.fail('get');
    await identity.createPasskey();
    const release = authenticator.hold();
    const checking = identity.createPasskey();
    await asked(authenticator, 3);
    await other.signOut();
    release();
    await checking;
    await browser.idle();
    expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('前の人のまだ送っていない変更が残っていたら、鍵がなくても、確かめてもらうまで開かない', async () => {
    const shared = new FakeAuthenticator();
    const { identity: first, server } = await signUp(shared, { email: TARO });
    await first.createPasskey();
    for (const [unsent, screen] of [
      [['hanako'], 'unlock'],
      [[], 'open'],
    ] as const) {
      server.session = null;
      const browser = new FakeBrowser(server, shared);
      browser.unsent = [...unsent];
      const identity = await browser.open();
      await identity.logInWithPasskey(true);
      viewOf(identity, screen);
      expect(browser.store.current === null).toBe(screen === 'unlock');
    }
  });
});
