// 設定からの、メールアドレスの変更と退会
import { describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const NEW = 'hanako-new@example.com';
const RESEND = 60_000;

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

async function signUp({ remember = true } = {}) {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  await enter(identity);
  const { text: recoveryKey } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), remember);
  await identity.createPasskey();
  viewOf(identity, 'open');
  return { browser, server: browser.server, authenticator, identity, recoveryKey };
}

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

/** 新しいアドレスのコードを確かめ、鍵を開く手前まで進む */
async function confirmNew(identity: Identity, email = NEW) {
  await identity.emailChange.start();
  expect(viewOf(identity, 'new-email').from).toBe(HANAKO);
  await identity.emailChange.requestCode(email);
  viewOf(identity, 'new-email-code');
  await identity.emailChange.verifyCode(CODE);
}

describe('メールアドレスを変える', () => {
  it('コードを確かめ、鍵を開くと変わり、設定に戻る。使った鍵は残さない', async () => {
    const { identity, server, authenticator } = await signUp();
    await confirmNew(identity);
    expect(viewOf(identity, 'key-unlock').change).toMatchObject({
      kind: 'change-email',
      email: NEW,
    });
    expect([...server.accounts.keys()]).toEqual([HANAKO]);
    await identity.keys.open('passkey');
    expect(viewOf(identity, 'open').connection).toBe('online');
    expect(identity.state().notice).toBe('email-changed');
    expect([...server.accounts.keys()]).toEqual([NEW]);
    expect(authenticator.renamed).toEqual([NEW]);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
  });

  it('応答が届かなくても、変わっていれば済んだと分かる。届いていなければ、もう一度試せる', async () => {
    const { identity, server, recoveryKey } = await signUp();
    await confirmNew(identity);
    server.fail('changeEmail');
    await identity.keys.open({ recoveryKey });
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'unreachable',
    });
    server.lose('changeEmail');
    await identity.keys.open({ recoveryKey });
    expect(identity.state().notice).toBe('email-changed');
  });

  it('形の違うアドレスと、いまと同じアドレスは、送らずに断る', async () => {
    const { identity, server } = await signUp();
    await identity.emailChange.start();
    await identity.emailChange.requestCode('hanako');
    expect(identity.state().problem).toBe('invalid-email');
    await identity.emailChange.requestCode(` ${HANAKO.toUpperCase()} `);
    expect(identity.state().problem).toBe('same-email');
    expect(server.calls).not.toContain('requestEmailChangeCode');
  });

  it('もう使われているアドレスは、コードを入れた後に伝え、変えない', async () => {
    const { identity, server } = await signUp();
    const mine = server.accounts.get(HANAKO);
    if (!mine) throw new Error('unexpected');
    server.accounts.set(NEW, { ...mine, id: 'other' });
    await confirmNew(identity);
    expect(identity.state()).toMatchObject({
      view: { screen: 'new-email-code' },
      problem: 'already-registered',
    });
    await identity.emailChange.leaveCode();
    viewOf(identity, 'new-email');
  });

  it('鍵を開く間にコードが使えなくなったら、アドレスの入力からやり直す', async () => {
    const { identity, server, recoveryKey } = await signUp();
    await confirmNew(identity);
    server.emailChanges.clear();
    await identity.keys.open({ recoveryKey });
    expect(identity.state()).toMatchObject({
      view: { screen: 'new-email', from: HANAKO },
      problem: 'code-rejected',
    });
  });

  it('送り直しは 1 分待ち、戻ってすぐ同じアドレスを入れたら前のコードを使う', async () => {
    const { identity, server, browser } = await signUp();
    const sent = () => server.calls.filter((name) => name === 'requestEmailChangeCode').length;
    await identity.emailChange.start();
    await identity.emailChange.requestCode(NEW);
    await identity.emailChange.resendCode();
    await identity.emailChange.leaveCode();
    await identity.emailChange.requestCode(NEW);
    expect(sent()).toBe(1);
    browser.time += RESEND;
    await identity.emailChange.resendCode();
    expect(sent()).toBe(2);
    expect(viewOf(identity, 'new-email-code').resent).toBe(1);
  });

  it('途中でログインが切れたら、コードを送らず、中身の画面に戻る', async () => {
    const { identity, server } = await signUp();
    await identity.emailChange.start();
    server.session = null;
    await identity.emailChange.requestCode(NEW);
    expect(viewOf(identity, 'open').connection).toBe('signed-out');
    expect(server.calls).not.toContain('requestEmailChangeCode');
  });

  it('途中でほかのタブがログアウトしたら、画面を閉じる', async () => {
    const { identity, browser } = await signUp();
    const other = await browser.open();
    await identity.emailChange.start();
    await identity.emailChange.requestCode(NEW);
    await other.signOut();
    await browser.idle();
    expect(identity.state().view.screen).toBe('entry');
  });
});

describe('退会する', () => {
  const start = (identity: Identity, unsent: string[] = []) =>
    identity.keys.start({ kind: 'withdraw', unsent });

  it('鍵を開くと、端末の鍵と、決めてもらった変更だけを消し、ほかのタブも閉じる', async () => {
    const { identity, browser, server } = await signUp();
    const { accountId } = viewOf(identity, 'open').account;
    const other = await browser.open();
    await start(identity, ['r1']);
    expect(server.accounts.size).toBe(1);
    await identity.keys.open('passkey');
    expect(viewOf(identity, 'entry')).toEqual({
      screen: 'entry',
      notice: 'withdrawn',
      canReturn: false,
    });
    expect([browser.store.current, browser.store.candidate]).toEqual([null, null]);
    expect(browser.discarded).toEqual([[accountId, ['r1']]]);
    expect(allZero(server.authKeys)).toBe(true);
    await browser.idle();
    expect(other.state().view.screen).toBe('entry');
  });

  it('応答が届かなければ、済んだとは言わず、鍵は消す', async () => {
    const { identity, browser, server } = await signUp();
    await start(identity);
    server.lose('withdraw');
    await identity.keys.open('passkey');
    expect(viewOf(identity, 'entry').notice).toBe('withdrawal-uncertain');
    expect(browser.store.current).toBeNull();
  });

  it('送る直前にログインが切れて断られたら、鍵も変更も消さない', async () => {
    const { identity, browser, server } = await signUp();
    await start(identity, ['r1']);
    const release = server.hold('withdraw');
    const opening = identity.keys.open('passkey');
    await vi.waitFor(() => {
      expect(server.calls).toContain('withdraw');
    });
    server.session = null;
    release();
    await opening;
    expect(viewOf(identity, 'open').connection).toBe('signed-out');
    expect(browser.store.current).not.toBeNull();
    expect(browser.discarded).toEqual([]);
  });

  it('届かなかったときは、何も消さず、もう一度試せる', async () => {
    const { identity, browser, server, recoveryKey } = await signUp();
    await start(identity, ['r1']);
    server.fail('withdraw');
    await identity.keys.open({ recoveryKey });
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'unreachable',
    });
    expect(browser.store.current).not.toBeNull();
    expect(browser.discarded).toEqual([]);
  });

  it('違う復旧キーでは、退会しない', async () => {
    const { identity, server } = await signUp();
    const { recoveryKey } = await signUp();
    await start(identity);
    await identity.keys.open({ recoveryKey });
    expect(identity.state().problem).toBe('recovery-key-wrong');
    expect(server.calls).not.toContain('withdraw');
  });

  it('端末の鍵を消せなくても、次に開いたときに消える', async () => {
    const { identity, browser } = await signUp();
    await start(identity);
    browser.store.broken = true;
    await identity.keys.open('passkey');
    expect(identity.state()).toMatchObject({
      view: { screen: 'entry', notice: 'withdrawn' },
      problem: 'keys-not-erased',
    });
    browser.store.broken = false;
    const next = await browser.open();
    expect(viewOf(next, 'entry').notice).toBe('device-removed');
    expect(browser.store.current).toBeNull();
  });

  it('コードで入ると退会したアカウントだと伝え、鍵を開くと取り消す', async () => {
    const { identity, server, recoveryKey } = await signUp();
    await start(identity);
    await identity.keys.open('passkey');
    for (const method of ['recovery-key', 'passkey'] as const) {
      await enter(identity);
      const view = viewOf(identity, 'unlock');
      expect([view.detached?.reason, view.canReset, view.canRemember]).toEqual([
        'withdrawal',
        false,
        true,
      ]);
      if (method === 'passkey') await identity.unlockWithPasskey(true);
      else await identity.unlockWithRecoveryKey(recoveryKey, true);
      expect(viewOf(identity, 'open').connection).toBe('online');
      expect(identity.state().notice).toBe('withdrawal-cancelled');
      expect(server.accounts.size).toBe(1);
      await start(identity);
      await identity.keys.open({ recoveryKey });
    }
  });

  it('ふつうに開くときは、取り消しの印を付けない', async () => {
    const { server, recoveryKey } = await signUp();
    server.session = null;
    const identity = await new FakeBrowser(server).open();
    await enter(identity);
    await identity.unlockWithRecoveryKey(recoveryKey, false);
    viewOf(identity, 'open');
    expect(identity.state().notice).toBeNull();
  });
});
