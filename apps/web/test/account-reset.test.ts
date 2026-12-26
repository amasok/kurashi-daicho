// 鍵をすべてなくしたときの作り直しと、切り離したアカウントの付け戻し
import { describe, expect, it } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser, FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const CONFIRMABLE = { phase: 'confirmable', expiresAt: 14 } as const;

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

/** 登録した端末と、鍵を持たない別の端末 */
async function setUp() {
  const server = new FakeServer();
  const old = new FakeBrowser(server);
  const owner = await old.open();
  await enter(owner);
  const { text: recoveryKey } = viewOf(owner, 'recovery-key');
  await owner.recoveryKeySaved();
  await owner.register(recoveryKey.slice(-4), true);
  const { accountId } = viewOf(owner, 'open').account;
  server.session = null;
  const browser = new FakeBrowser(server);
  const identity = await browser.open();
  await enter(identity);
  return { server, old, owner, recoveryKey, accountId, browser, identity };
}

/** 確定できるようになった申し込みから、復旧キーを控えるところまで進む */
async function begin({ server, identity }: { server: FakeServer; identity: Identity }) {
  server.reset = CONFIRMABLE;
  await identity.reset.show();
  await identity.reset.begin();
  const view = viewOf(identity, 'recovery-key');
  expect(view.purpose).toBe('reset');
  await identity.recoveryKeySaved();
  viewOf(identity, 'recovery-key-check');
  return view.text;
}

describe('作り直しを申し込む', () => {
  it('「鍵を開く」から進み、申し込んで、待つ日時を見せる', async () => {
    const { identity, accountId, server } = await setUp();
    expect(viewOf(identity, 'unlock')).toMatchObject({ canReset: true, others: [] });
    await identity.reset.show();
    expect(viewOf(identity, 'lost-key')).toMatchObject({
      accountId,
      reset: { phase: 'available' },
    });
    await identity.reset.begin();
    expect(identity.state().problem).toBe('reset-refused');
    await identity.reset.request();
    expect(viewOf(identity, 'lost-key').reset.phase).toBe('waiting');
    await identity.reset.leave();
    viewOf(identity, 'unlock');
    expect(server.resets).toEqual([]);
  });

  it('応答が届かなくても、申し込めていれば、その様子を見せる', async () => {
    const { identity, server } = await setUp();
    await identity.reset.show();
    server.lose('requestReset');
    await identity.reset.request();
    expect(viewOf(identity, 'lost-key').reset.phase).toBe('waiting');

    server.reset = { phase: 'available' };
    server.fail('requestReset');
    await identity.reset.request();
    expect(identity.state()).toMatchObject({
      problem: 'unreachable',
      view: { screen: 'lost-key' },
    });
  });

  it('画面に戻ってきたら、開いているアカウントの様子を聞き直す合図を出す', async () => {
    const { owner } = await setUp();
    const { checks } = owner.state();
    await owner.wake();
    expect(owner.state().checks).toBe(checks + 1);
  });

  it('もう開いているセッションの続きでは、作り直しに進めない', async () => {
    const { server, recoveryKey } = await setUp();
    const browser = new FakeBrowser(server);
    const identity = await browser.open();
    await identity.unlockWithRecoveryKey(recoveryKey, false);
    viewOf(identity, 'open');
    const reopened = await browser.open();
    expect(viewOf(reopened, 'unlock')).toMatchObject({ canReset: false, canRemember: false });
  });
});

describe('作り直す', () => {
  it('新しい鍵で始まり、控えた復旧キーで開ける。秘密は残さない', async () => {
    const context = await setUp();
    const { server, identity, accountId, browser } = context;
    const recoveryKey = await begin(context);
    await identity.register('ZZZZ', true);
    expect(identity.state().problem).toBe('ending-mismatch');
    await identity.register(recoveryKey.slice(-4), true);
    const { account } = viewOf(identity, 'open');
    expect(account.accountId).not.toBe(accountId);
    expect(browser.store.current?.accountId).toBe(account.accountId);
    expect(identity.state().drafting).toBe(false);
    expect([...server.detached.keys()]).toEqual([accountId]);
    expect(server.authKeys.at(-1)?.every((byte) => byte === 0)).toBe(true);

    server.session = null;
    const other = await new FakeBrowser(server).open();
    await enter(other);
    await other.unlockWithRecoveryKey(recoveryKey, false);
    expect(viewOf(other, 'open').account.accountId).toBe(account.accountId);
  });

  it('応答が届かなければ、同じ内容で送り直す。コードから入り直しても続けられる', async () => {
    for (const again of ['retry', 'code'] as const) {
      const context = await setUp();
      const { server, identity } = context;
      const recoveryKey = await begin(context);
      server.lose('confirmReset');
      await identity.register(recoveryKey.slice(-4), true);
      expect(identity.state()).toMatchObject({
        view: { screen: 'registration-unknown', purpose: 'reset' },
        problem: 'unreachable',
      });
      expect(identity.state().drafting).toBe(true);
      // セッションの Cookie も届かず、切れている
      await identity.retryRegistration();
      viewOf(identity, 'entry');
      if (again === 'code') await enter(identity);
      else {
        await identity.requestCode(HANAKO);
        await identity.verifyCode(CODE);
      }
      const { account } = viewOf(identity, 'open');
      expect(server.accounts.get(HANAKO)?.id).toBe(account.accountId);
      expect(server.detached.size).toBe(1);
    }
  });

  it('送る前にセッションが切れたら、入り直して、同じ復旧キーで続ける', async () => {
    const context = await setUp();
    const { server, identity } = context;
    const recoveryKey = await begin(context);
    server.session = null;
    await identity.register(recoveryKey.slice(-4), true);
    expect(viewOf(identity, 'entry').notice).toBe('session-expired');
    await enter(identity);
    expect(viewOf(identity, 'recovery-key').text).toBe(recoveryKey);
    await identity.recoveryKeySaved();
    await identity.register(recoveryKey.slice(-4), true);
    viewOf(identity, 'open');
  });

  it('取り消されていたら、控えた復旧キーが使えないことを必ず見せる', async () => {
    const context = await setUp();
    const { server, identity, browser, accountId } = context;
    const recoveryKey = await begin(context);
    server.reset = { phase: 'cancelled', cancelledAt: 0, blockedUntil: 30 };
    await identity.register(recoveryKey.slice(-4), true);
    expect(viewOf(identity, 'recovery-key-void').reason).toBe('reset-refused');
    expect(browser.store.candidate).toBeNull();
    expect(server.accounts.get(HANAKO)?.id).toBe(accountId);
    await identity.start();
    viewOf(identity, 'unlock');
  });

  it('ほかの端末が先に作り直していたら、そう伝える', async () => {
    const context = await setUp();
    const { server, identity } = context;
    const recoveryKey = await begin(context);
    const { session } = server;
    const other = await new FakeBrowser(server).open();
    const otherKey = await begin({ server, identity: other });
    await other.register(otherKey.slice(-4), false);
    server.session = session;
    await identity.register(recoveryKey.slice(-4), true);
    expect(viewOf(identity, 'recovery-key-void').reason).toBe('reset-elsewhere');
  });

  it('控える途中でやめても、前のアカウントは変わらない', async () => {
    const context = await setUp();
    const { server, identity, accountId } = context;
    await begin(context);
    await identity.reset.leave();
    viewOf(identity, 'unlock');
    expect(identity.state().notice).toBe('reset-abandoned');
    expect(identity.state().drafting).toBe(false);
    expect([server.resets, server.accounts.get(HANAKO)?.id]).toEqual([[], accountId]);
  });
});

describe('切り離したアカウント', () => {
  /** 別の端末で作り直した後 */
  async function remade() {
    const context = await setUp();
    const newKey = await begin(context);
    await context.identity.register(newKey.slice(-4), true);
    const newId = viewOf(context.identity, 'open').account.accountId;
    context.server.session = null;
    return { ...context, newKey, newId };
  }

  it('覚えた端末は、コードだけでそのアカウントを開き、復旧キーで付け戻せる', async () => {
    const { server, old, owner, accountId, newId, recoveryKey } = await remade();
    await owner.start();
    expect(viewOf(owner, 'open')).toMatchObject({
      connection: 'signed-out',
      standing: { detached: { reason: 'reset' } },
    });
    await enter(owner);
    const { account, connection } = viewOf(owner, 'open');
    expect([account.accountId, connection]).toEqual([accountId, 'online']);
    expect(old.store.current?.accountId).toBe(accountId);
    expect((await owner.keys.standing()).detached?.reason).toBe('reset');

    await owner.keys.start({ kind: 'restore-account' });
    server.lose('restoreAccount');
    const { session } = server;
    const opening = owner.keys.open({ recoveryKey });
    await opening;
    expect(session?.state).toBe('open');
    expect(owner.state().notice).toBe('account-restored');
    expect(server.accounts.get(HANAKO)?.id).toBe(accountId);
    expect(server.detached.get(newId)?.detached.reason).toBe('restore');
  });

  it('新しい端末では、作り直す前のアカウントを選んで開ける', async () => {
    const { server, accountId, newId, recoveryKey } = await remade();
    const identity = await new FakeBrowser(server).open();
    await enter(identity);
    expect(viewOf(identity, 'unlock')).toMatchObject({
      accountId: newId,
      detached: null,
      others: [{ accountId }],
    });
    await identity.unlockWithRecoveryKey(recoveryKey, true);
    expect(identity.state().problem).toBe('recovery-key-wrong');
    await identity.selectAccount(accountId);
    expect(viewOf(identity, 'unlock')).toMatchObject({
      accountId,
      canReset: false,
      detached: { reason: 'reset' },
      others: [{ accountId: newId }],
    });
    await identity.unlockWithRecoveryKey(recoveryKey, true);
    expect(viewOf(identity, 'open').account.accountId).toBe(accountId);
  });

  it('付け戻しで切り離されたほうは、覚えない端末として開く', async () => {
    const { server, owner, newId, newKey, recoveryKey } = await remade();
    await enter(owner);
    await owner.keys.start({ kind: 'restore-account' });
    await owner.keys.open({ recoveryKey });
    server.session = null;
    const identity = await new FakeBrowser(server).open();
    await enter(identity);
    await identity.selectAccount(newId);
    expect(viewOf(identity, 'unlock').canRemember).toBe(false);
    await identity.unlockWithRecoveryKey(newKey, true);
    expect(viewOf(identity, 'open').account).toMatchObject({ accountId: newId, deviceId: null });
  });

  it('外された端末の鍵は消し、いまのアカウントの「鍵を開く」に戻る', async () => {
    const { server, old, owner, accountId, newId } = await remade();
    for (const device of server.devices.values()) {
      if (device.accountId === accountId) device.removed = true;
    }
    await enter(owner);
    expect(viewOf(owner, 'unlock')).toMatchObject({ accountId: newId, deviceRemoved: true });
    expect(old.store.current).toBeNull();
    expect(server.session).toMatchObject({ accountId: newId });
  });
});

it('パスキーで入っていたら、付け戻す前に、メールのコードで入り直してもらう', async () => {
  const server = new FakeServer();
  const browser = new FakeBrowser(server, new FakeAuthenticator());
  const owner = await browser.open();
  await enter(owner);
  const { text: recoveryKey } = viewOf(owner, 'recovery-key');
  await owner.recoveryKeySaved();
  await owner.register(recoveryKey.slice(-4), true);
  await owner.createPasskey();
  const { accountId } = viewOf(owner, 'open').account;
  server.session = null;
  const other = await new FakeBrowser(server).open();
  await enter(other);
  await other.register((await begin({ server, identity: other })).slice(-4), true);
  viewOf(other, 'open');
  server.session = null;

  await owner.wake();
  owner.signIn();
  await owner.logInWithPasskey(true);
  expect(viewOf(owner, 'open').account.accountId).toBe(accountId);
  await owner.keys.start({ kind: 'restore-account' });
  viewOf(owner, 'restore-by-email');
  await owner.keys.leave();
  viewOf(owner, 'open');
  await owner.keys.start({ kind: 'restore-account' });
  owner.signIn();
  expect(viewOf(owner, 'entry').canReturn).toBe(true);

  // 覚えた端末の鍵は消えていないので、コードだけで同じアカウントに戻れる
  await enter(owner);
  expect(viewOf(owner, 'open').account.accountId).toBe(accountId);
  await owner.keys.start({ kind: 'restore-account' });
  viewOf(owner, 'key-unlock');
  await owner.keys.open('passkey');
  expect(owner.state().notice).toBe('account-restored');
  expect(server.accounts.get(HANAKO)?.id).toBe(accountId);
});

it('パスキーで入っていたら、コードで入り直してから申し込む', async () => {
  const authenticator = new FakeAuthenticator();
  // PRF が使えないので、入れても鍵は開けない
  authenticator.prf = 'none';
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  await enter(identity);
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), false);
  await identity.createPasskey();
  await identity.leavePasskeySetup();
  await identity.signOut();
  await identity.logInWithPasskey(false);
  viewOf(identity, 'unlock');
  await identity.reset.show();
  expect(viewOf(identity, 'lost-key').reset.phase).toBe('email-code-required');
  await identity.leaveUnlock();
  viewOf(identity, 'entry');
});

it('作り直される前からログインしていたら、付け戻す前に、メールのコードで入り直してもらう', async () => {
  const server = new FakeServer();
  const owner = await new FakeBrowser(server).open();
  await enter(owner);
  const { text: recoveryKey } = viewOf(owner, 'recovery-key');
  await owner.recoveryKeySaved();
  await owner.register(recoveryKey.slice(-4), true);
  const { accountId } = viewOf(owner, 'open').account;
  const before = { session: server.session, emailVerifiedAt: server.emailVerifiedAt };

  // ほかの端末で作り直された。こちらのログインは続いている
  server.session = null;
  const other = await new FakeBrowser(server).open();
  await enter(other);
  await other.register((await begin({ server, identity: other })).slice(-4), true);
  viewOf(other, 'open');
  Object.assign(server, before);

  await owner.wake();
  await owner.keys.start({ kind: 'restore-account' });
  viewOf(owner, 'restore-by-email');
  owner.signIn();
  await enter(owner);
  expect(viewOf(owner, 'open').account.accountId).toBe(accountId);
  await owner.keys.start({ kind: 'restore-account' });
  await owner.keys.open({ recoveryKey });
  expect(owner.state().notice).toBe('account-restored');
  expect(server.accounts.get(HANAKO)?.id).toBe(accountId);
});
