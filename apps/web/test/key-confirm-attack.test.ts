// 書き出しの前の確かめ (confirm) を壊しにいく。二度押し、ログアウト、別のアカウント、断られる応答
import { describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

async function register(identity: Identity, email: string) {
  await enter(identity, email);
  const { text: recoveryKey } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), true);
  await identity.createPasskey();
  viewOf(identity, 'open');
  return recoveryKey;
}

async function signUp() {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  const recoveryKey = await register(identity, HANAKO);
  return { browser, server: browser.server, authenticator, identity, recoveryKey };
}

const gets = ({ asked }: FakeAuthenticator) => asked.filter((method) => method === 'get').length;
const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

/** パスキーの操作の途中で止める */
async function confirming(identity: Identity, authenticator: FakeAuthenticator) {
  const release = authenticator.hold();
  const before = gets(authenticator);
  const confirmed = identity.keys.confirm('passkey');
  await vi.waitFor(() => {
    expect(gets(authenticator)).toBe(before + 1);
  });
  return { confirmed, release };
}

describe('書き出しの前の確かめ', () => {
  it('二度押しの 2 つ目は false で、パスキーを 1 回だけ聞く', async () => {
    const { identity, authenticator, recoveryKey } = await signUp();
    const before = gets(authenticator);
    const { confirmed, release } = await confirming(identity, authenticator);
    expect(await identity.keys.confirm('passkey')).toBe(false);
    expect(await identity.keys.confirm({ recoveryKey })).toBe(false);
    release();
    expect(await confirmed).toBe(true);
    expect(gets(authenticator)).toBe(before + 1);
    expect(identity.state().busy).toBe(false);
  });

  it('途中で、ほかのタブがログアウトしたら true にしない', async () => {
    const { browser, identity, authenticator } = await signUp();
    const other = await browser.open();
    const { confirmed, release } = await confirming(identity, authenticator);
    await other.signOut();
    release();
    expect(await confirmed).toBe(false);
    await browser.idle();
    expect(identity.state().view.screen).toBe('entry');
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('途中で、このブラウザが別のアカウントに替わったら true にしない', async () => {
    const { browser, server, identity, authenticator } = await signUp();
    const other = await browser.open();
    const { confirmed, release } = await confirming(identity, authenticator);
    await other.signOut();
    server.session = null;
    await enter(other, 'taro@example.com');
    release();
    expect(await confirmed).toBe(false);
  });

  it('中身の画面でなければ、パスキーを聞かずに false', async () => {
    const { identity, authenticator, recoveryKey } = await signUp();
    const before = gets(authenticator);
    await identity.signOut();
    expect(await identity.keys.confirm('passkey')).toBe(false);
    expect(await identity.keys.confirm({ recoveryKey })).toBe(false);
    expect(gets(authenticator)).toBe(before);
  });

  it('鍵の変更の途中の画面からは、確かめを始めない', async () => {
    const { identity, authenticator } = await signUp();
    await identity.keys.start({ kind: 'add-passkey' });
    viewOf(identity, 'key-unlock');
    const before = gets(authenticator);
    expect(await identity.keys.confirm('passkey')).toBe(false);
    expect(gets(authenticator)).toBe(before);
    viewOf(identity, 'key-unlock');
  });

  it.each([
    ['recoveryKeyWrap', 'too-many-requests'],
    ['recoveryKeyWrap', 'trouble'],
    ['recoveryKeyWrap', 'unauthenticated'],
  ] as const)('%s が %s なら false', async (method, code) => {
    const { identity, server, recoveryKey } = await signUp();
    server.fail(method, code);
    expect(await identity.keys.confirm({ recoveryKey })).toBe(false);
    expect(identity.state().busy).toBe(false);
    // 次は、確かめ直せる
    expect(await identity.keys.confirm({ recoveryKey })).toBe(true);
  });

  it('鍵は開けても、その後につながらなくなったら true にしない', async () => {
    const { identity, server, authenticator } = await signUp();
    server.fail('session');
    expect(await identity.keys.confirm('passkey')).toBe(false);
    expect(allZero(authenticator.outputs)).toBe(true);
  });
});
