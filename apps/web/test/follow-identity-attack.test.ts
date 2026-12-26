// 本物の identity と library をつないで、鍵が消える・残る場面で控えを確かめる。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import { createLibrary, type Library } from '../src/contexts/library/index.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { FakeLibraryServer, input, MemoryLibraryStore, names } from './support/library.ts';

const HANAKO = 'hanako@example.com';
const TARO = 'taro@example.com';
const DAY = 24 * 60 * 60_000;

/** 1 つのブラウザ。製品のサーバーは、保管庫ごとに分ける */
class Home {
  readonly browser = new FakeBrowser();
  readonly store = new MemoryLibraryStore();
  readonly #servers = new Map<string, FakeLibraryServer>();
  offline = false;
  /** 控えを消したときに、端末に残っていた鍵の持ち主 */
  readonly keysAtRemoval: (string | undefined)[] = [];
  readonly #owners = new Map<string, string>();

  constructor() {
    const retain = this.store.retain.bind(this.store);
    this.store.retain = async (accountIds) => {
      const before = this.store.accounts();
      await retain(accountIds);
      const after = this.store.accounts();
      for (const removed of before.filter((id) => !after.includes(id))) {
        const { current, candidate } = this.browser.store;
        this.keysAtRemoval.push(
          [current, candidate].find((device) => device?.accountId === removed)?.accountId,
        );
      }
    };
  }

  server(vaultId: string): FakeLibraryServer {
    let found = this.#servers.get(vaultId);
    if (!found) this.#servers.set(vaultId, (found = new FakeLibraryServer()));
    found.offline = this.offline;
    return found;
  }

  get #api(): LibraryApi {
    return {
      list: (vaultId, after) => this.server(vaultId).api.list(vaultId, after),
      put: (vaultId, write) => this.server(vaultId).api.put(vaultId, write),
      purge: (vaultId, product) => this.server(vaultId).api.purge(vaultId, product),
    };
  }

  /** タブを開く。画面に出る製品が、開いている人のものだけかを、変わるたびに確かめる */
  async open() {
    const identity = this.browser.tab();
    const library = createLibrary({
      api: this.#api,
      store: this.store,
      withRemembered: identity.withRemembered,
      sessionLost: () => void identity.wake(),
      now: () => this.browser.time,
    });
    followIdentity(identity, library);
    const leaks: string[] = [];
    const check = () => {
      const { view } = identity.state();
      const account = view.screen === 'open' ? view.account.accountId : null;
      for (const name of names(library)) {
        if (account === null || this.#owners.get(name) !== account) leaks.push(name);
      }
    };
    identity.subscribe(check);
    library.subscribe(check);
    await identity.start();
    const tab = { identity, library, leaks };
    await this.settle(tab);
    return tab;
  }

  async settle({ library }: { library: Library }) {
    await this.browser.idle();
    await library.sync();
    await this.browser.idle();
  }

  async add(tab: { identity: Identity; library: Library }, name: string) {
    const { accountId } = viewOf(tab.identity, 'open').account;
    this.#owners.set(name, accountId);
    expect(await tab.library.edit().save(input({ name }))).toMatchObject({ status: 'saved' });
    await this.settle(tab);
  }

  accountId(email: string): string {
    const found = this.browser.server.accounts.get(email)?.id;
    if (!found) throw new Error('アカウントがない');
    return found;
  }
}

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity, email: string) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

async function signUp(identity: Identity, email = HANAKO, remember = true): Promise<string> {
  await enter(identity, email);
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), remember);
  viewOf(identity, 'open');
  return text;
}

async function withHanako() {
  const home = new Home();
  const tab = await home.open();
  const key = await signUp(tab.identity);
  await home.settle(tab);
  await home.add(tab, '花子の炊飯器');
  expect(home.store.held()).toHaveLength(1);
  return { home, tab, key, hanako: home.accountId(HANAKO) };
}

describe('identity とつないだ控え', () => {
  it.each([
    ['つながっているとき', false],
    ['オフラインのとき', true],
  ])('ログアウトすると、鍵の後で控えが消える: %s', async (_name, offline) => {
    const { home, tab } = await withHanako();
    home.browser.server.offline = home.offline = offline;
    await tab.identity.signOut();
    await home.browser.idle();
    expect(tab.library.state()).toMatchObject({ status: 'closed', entries: [] });
    expect(home.store.vaults.size).toBe(0);
    expect(home.keysAtRemoval).toEqual([undefined]);
    expect(tab.leaks).toEqual([]);
  });

  it('端末を外されたら、控えを消す', async () => {
    const { home, tab } = await withHanako();
    home.browser.server.removeDevices();
    await tab.identity.wake();
    await home.browser.idle();
    viewOf(tab.identity, 'entry');
    expect(home.store.vaults.size).toBe(0);
    expect(home.keysAtRemoval).toEqual([undefined]);
    expect(tab.leaks).toEqual([]);
  });

  it('使わないときに鍵を閉じても控えは残り、読み直しても残り、同じ人が開くと読める', async () => {
    const { home, tab, key } = await withHanako();
    await tab.identity.setLocksWhenIdle(true);
    home.browser.time += 2 * DAY;
    await tab.identity.lockIfIdle();
    await home.browser.idle();
    expect(tab.library.state()).toMatchObject({ status: 'closed', entries: [] });
    expect(home.store.held()).toHaveLength(1);

    const again = await home.open();
    viewOf(again.identity, 'entry');
    expect(home.store.held()).toHaveLength(1);
    await enter(again.identity, HANAKO);
    viewOf(again.identity, 'unlock');
    await home.browser.idle();
    expect(home.store.held()).toHaveLength(1);

    home.offline = true;
    await again.identity.unlockWithRecoveryKey(key, true);
    await home.browser.idle();
    await again.library.sync();
    expect(names(again.library)).toEqual(['花子の炊飯器']);
    expect([...tab.leaks, ...again.leaks]).toEqual([]);
  });

  it.each([true, false])(
    '鍵を閉じた後に別の人が登録すると (覚える: %s)、前の人の控えは消える',
    async (remember) => {
      const { home, tab, hanako } = await withHanako();
      await tab.identity.setLocksWhenIdle(true);
      home.browser.time += 2 * DAY;
      await tab.identity.lockIfIdle();
      await home.browser.idle();
      expect(home.store.accounts()).toEqual([hanako]);

      await signUp(tab.identity, TARO, remember);
      await home.settle(tab);
      expect(home.store.accounts()).toEqual(remember ? [home.accountId(TARO)] : []);
      expect(names(tab.library)).toEqual([]);
      expect(tab.leaks).toEqual([]);
    },
  );

  it.each([true, false])(
    'ログインが切れた後に違うアカウントで入ると (覚える: %s)、前の人の控えは消える',
    async (remember) => {
      const { home, tab, hanako } = await withHanako();
      home.browser.server.session = null;
      await tab.identity.wake();
      await home.browser.idle();
      expect(names(tab.library)).toEqual(['花子の炊飯器']);

      tab.identity.signIn();
      await enter(tab.identity, TARO);
      // まだ、やめられる
      await home.browser.idle();
      expect(home.store.accounts()).toEqual([hanako]);
      const { text } = viewOf(tab.identity, 'recovery-key');
      await tab.identity.recoveryKeySaved();
      await tab.identity.register(text.slice(-4), remember);
      await home.settle(tab);
      expect(home.store.accounts()).toEqual(remember ? [home.accountId(TARO)] : []);
      expect(names(tab.library)).toEqual([]);
      expect(tab.leaks).toEqual([]);
    },
  );

  it('ほかのタブがログアウトしたら、このタブの中身も閉じ、控えは戻らない', async () => {
    const { home, tab } = await withHanako();
    const other = await home.open();
    expect(names(other.library)).toEqual(['花子の炊飯器']);
    const syncing = other.library.sync({ fresh: true });
    await tab.identity.signOut();
    await syncing;
    await home.settle(other);
    expect(other.library.state()).toMatchObject({ status: 'closed', entries: [] });
    expect(home.store.vaults.size).toBe(0);
    expect([...tab.leaks, ...other.leaks]).toEqual([]);
  });
});
