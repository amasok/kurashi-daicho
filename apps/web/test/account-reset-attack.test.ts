// 作り直しの画面を壊しにいくテスト。二度押し、ほかのタブ、途中の失敗
import { describe, expect, it } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeBrowser, FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view } = identity.state();
  expect(view.screen).toBe(screen);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity) {
  await identity.requestCode(HANAKO);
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

async function begin({ server, identity }: { server: FakeServer; identity: Identity }) {
  server.reset = { phase: 'confirmable', expiresAt: 14 };
  await identity.reset.show();
  await identity.reset.begin();
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  return text.slice(-4);
}

const times = (server: FakeServer, method: string) =>
  server.calls.filter((called) => called === method).length;

describe('二度押し', () => {
  it('申し込みは 1 回だけ送る', async () => {
    const { server, identity } = await setUp();
    await identity.reset.show();
    await Promise.all([identity.reset.request(), identity.reset.request()]);
    expect(times(server, 'requestReset')).toBe(1);
    expect(identity.state()).toMatchObject({ problem: null, busy: false });
  });

  it('確定は 1 回だけ送り、できるアカウントは 1 つ', async () => {
    const context = await setUp();
    const { server, identity } = context;
    const ending = await begin(context);
    await Promise.all([identity.register(ending, true), identity.register(ending, true)]);
    viewOf(identity, 'open');
    expect([times(server, 'confirmReset'), server.detached.size]).toEqual([1, 1]);
  });
});

describe('確定の途中の失敗', () => {
  it.each([true, false])(
    'Cookie が前のままなら、入り直さずに送り直して開ける (覚える: %s)',
    async (remember) => {
      const context = await setUp();
      const { server, identity, browser } = context;
      const ending = await begin(context);
      const { session } = server;
      server.lose('confirmReset');
      await identity.register(ending, remember);
      viewOf(identity, 'registration-unknown');
      server.session = session;
      await identity.retryRegistration();
      const { account } = viewOf(identity, 'open');
      expect(account.deviceId !== null).toBe(remember);
      expect(browser.store.current?.accountId ?? null).toBe(remember ? account.accountId : null);
      expect([server.detached.size, identity.state().drafting]).toEqual([1, false]);
    },
  );

  it.each(['trouble', 'unreachable'] as const)(
    '%s で届かなければ、復旧キーを捨てさせず、前のアカウントのまま送り直せる',
    async (code) => {
      const context = await setUp();
      const { server, identity, accountId } = context;
      const ending = await begin(context);
      server.fail('confirmReset', code);
      await identity.register(ending, true);
      expect(viewOf(identity, 'registration-unknown').purpose).toBe('reset');
      expect(server.accounts.get(HANAKO)?.id).toBe(accountId);
      await identity.retryRegistration();
      viewOf(identity, 'open');
    },
  );
});

describe('ほかのタブと、途中の失敗', () => {
  it('ほかのタブでログアウトしたら、「鍵をなくしたとき」から離れる', async () => {
    const { identity, browser } = await setUp();
    await identity.reset.show();
    const tab = await browser.open();
    await tab.signOut();
    await browser.idle();
    viewOf(identity, 'entry');
  });

  it('切り離したほうの端末の鍵を試す途中で切れても、そちらのアカウントでは開かない', async () => {
    const context = await setUp();
    const { server, identity, owner, old, accountId } = context;
    await identity.register(await begin(context), true);
    const newId = viewOf(identity, 'open').account.accountId;
    server.session = null;
    server.fail('unlockWithDevice');
    await enter(owner);
    // 端末の鍵は、前のアカウントのまま残る
    expect(old.store.current?.accountId).toBe(accountId);
    viewOf(owner, 'unreachable');
    expect(server.session).not.toMatchObject({ state: 'open', accountId: newId });
    await owner.start();
    expect(viewOf(owner, 'open')).toMatchObject({
      account: { accountId },
      connection: 'online',
    });
  });
});
