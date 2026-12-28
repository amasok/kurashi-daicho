// 本物の identity と library をつないで、鍵が消える・残る場面で控えを確かめる。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import { createLibrary, type Library } from '../src/contexts/library/index.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { noHouseholds } from './support/household.ts';
import { FakeAgentServer } from './support/agents.ts';
import {
  exportedBy,
  FakeLibraryServer,
  flush,
  input,
  MemoryLibraryStore,
  names,
  noPdf,
  noPhotos,
  noSignals,
} from './support/library.ts';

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
      ...new FakeLibraryServer().api,
      list: (vaultId, after) => this.server(vaultId).api.list(vaultId, after),
      put: (vaultId, write) => this.server(vaultId).api.put(vaultId, write),
      purge: (vaultId, product) => this.server(vaultId).api.purge(vaultId, product),
    };
  }

  readonly #listeners = new Set<() => void>();

  /** タブを開く。画面に出る製品が、開いている人のものだけかを、変わるたびに確かめる */
  async open() {
    const identity = this.browser.tab();
    let own: (() => void) | undefined;
    let sending: Promise<unknown> = Promise.resolve();
    const library = createLibrary({
      api: this.#api,
      store: this.store,
      withRemembered: identity.withRemembered,
      sendAlone: (work) => {
        const turn = sending.then(work);
        sending = turn.catch(() => undefined);
        return turn;
      },
      placeAlone: (work) => work(),
      manualAlone: (work) => work(),
      tabs: {
        announce: () => {
          for (const listener of this.#listeners) if (listener !== own) listener();
        },
        listen: (listener) => {
          own = listener;
          this.#listeners.add(listener);
        },
      },
      later: () => () => undefined,
      signals: noSignals,
      photos: noPhotos,
      pdf: noPdf,
      movedOutEvent: () => Promise.reject(new Error('使わない')),
      keepStorage: () => undefined,
      vaultsEnded: () => undefined,
      accessChanged: () => undefined,
      sessionLost: () => void identity.sessionLost(),
      now: () => this.browser.time,
    });
    followIdentity(identity, library, new FakeAgentServer().agents(identity), noHouseholds);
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
    await flush(library);
    this.browser.unsent = (await library.unsent()).map(({ accountId }) => accountId);
    await this.browser.idle();
  }

  own(name: string, accountId: string) {
    this.#owners.set(name, accountId);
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

/** 花子が、つながらない間に製品を直した */
async function withUnsent() {
  const home = await withHanako();
  const { tab } = home;
  home.home.offline = true;
  const [entry] = tab.library.state().entries;
  if (!entry) throw new Error('製品がない');
  home.home.own('花子の直した炊飯器', home.hanako);
  const saved = await tab.library.edit(entry.id).save(input({ name: '花子の直した炊飯器' }));
  expect(saved).toMatchObject({ status: 'saved' });
  await home.home.settle(tab);
  expect(tab.library.state().unsent).toBe(1);
  return home;
}

describe('まだ送っていない変更', () => {
  it('ログインが切れても残り、直すこともでき、ログインの後に送る', async () => {
    const { home, tab, hanako } = await withUnsent();
    home.browser.server.session = null;
    await tab.identity.wake();
    const [entry] = tab.library.state().entries;
    home.own('もう一度直した炊飯器', hanako);
    await tab.library.edit(entry?.id).save(input({ name: 'もう一度直した炊飯器' }));
    expect(tab.library.state().unsent).toBe(1);
    home.offline = false;
    tab.identity.signIn();
    await enter(tab.identity, HANAKO);
    await home.settle(tab);
    expect(names(tab.library)).toEqual(['もう一度直した炊飯器']);
    expect(tab.library.state().unsent).toBe(0);
    expect(tab.leaks).toEqual([]);
  });

  it('端末を外されたら、控えは消し、書き出すための鍵と送っていない分だけを残す', async () => {
    const { home, tab, hanako } = await withUnsent();
    home.browser.server.removeDevices();
    await tab.identity.wake();
    await home.browser.idle();
    viewOf(tab.identity, 'entry');
    expect(home.store.held()).toEqual([]);
    expect(home.browser.store).toMatchObject({ current: null, candidate: null });
    expect(await tab.identity.leftAccounts()).toEqual([hanako]);
    const keys = await tab.identity.keysOf(hanako);
    const file = await tab.library.exportLeft(hanako, keys?.vaults ?? []);
    const exported = await exportedBy(file);
    expect(exported).toMatchObject({ count: 1, missing: 0 });
    expect(exported.json).toContain('花子の直した炊飯器');

    await tab.identity.forgetLeft(hanako);
    const [group] = await tab.library.unsent();
    await tab.library.discardLeft(hanako, group?.revisions ?? []);
    expect(await tab.identity.keysOf(hanako)).toBeNull();
    expect(home.store.pending()).toEqual([]);
  });

  it('送っていない分がなければ、外された端末に鍵を残さない', async () => {
    const { home, tab, hanako } = await withHanako();
    home.browser.server.removeDevices();
    await tab.identity.wake();
    expect(await tab.identity.leftAccounts()).toEqual([]);
    expect(await tab.identity.keysOf(hanako)).toBeNull();
  });

  it('使わないときに鍵を閉じても、待たずに閉じて残し、同じ人が開くと続きから送る', async () => {
    const { home, tab, key, hanako } = await withUnsent();
    await tab.identity.setLocksWhenIdle(true);
    home.browser.time += 2 * DAY;
    await tab.identity.lockIfIdle();
    await home.browser.idle();
    expect(tab.library.state()).toMatchObject({ status: 'closed', entries: [], unsent: 0 });
    expect(await tab.identity.keysOf(hanako)).toBeNull();
    expect(await tab.library.unsent()).toMatchObject([{ accountId: hanako }]);
    expect(JSON.stringify(home.store.pending())).not.toContain('炊飯器');

    home.offline = false;
    await enter(tab.identity, HANAKO);
    await tab.identity.unlockWithRecoveryKey(key, true);
    await home.settle(tab);
    expect(names(tab.library)).toEqual(['花子の直した炊飯器']);
    expect(tab.library.state().unsent).toBe(0);
  });

  it.each([true, false])(
    '違うアカウントで入っても、黙って消さず、次の人の保管庫にも送らない (覚える: %s)',
    async (remember) => {
      const { home, tab, key, hanako } = await withUnsent();
      home.browser.server.session = null;
      await tab.identity.wake();
      tab.identity.signIn();
      home.offline = false;
      await signUp(tab.identity, TARO, remember);
      await home.settle(tab);
      expect(names(tab.library)).toEqual([]);
      expect(tab.library.state().unsent).toBe(0);
      expect(await tab.library.unsent()).toMatchObject([{ accountId: hanako }]);

      await tab.identity.signOut();
      await enter(tab.identity, HANAKO);
      await tab.identity.unlockWithRecoveryKey(key, true);
      await home.settle(tab);
      expect(names(tab.library)).toEqual(['花子の直した炊飯器']);
      expect(tab.library.state().unsent).toBe(0);
      expect(tab.leaks).toEqual([]);
    },
  );

  it('登録の途中でやめられる。前の人の鍵と変更は残る', async () => {
    const { home, tab, hanako } = await withUnsent();
    home.browser.server.session = null;
    await tab.identity.wake();
    tab.identity.signIn();
    await enter(tab.identity, TARO);
    viewOf(tab.identity, 'recovery-key');
    await tab.identity.leaveRegistration();
    expect(viewOf(tab.identity, 'entry').canReturn).toBe(true);
    expect(tab.identity.state().drafting).toBe(false);
    expect(await tab.identity.keysOf(hanako)).not.toBeNull();
    expect(home.store.pending()).toHaveLength(1);
  });

  it('ログアウトで捨てると決めた分は、鍵を消した後に消す', async () => {
    const { home, tab, hanako } = await withUnsent();
    const [group] = await tab.library.unsent();
    let keys: unknown = 'まだ呼ばれていない';
    await tab.identity.signOut(() => {
      keys = home.browser.store.current;
      void tab.library.discardLeft(hanako, group?.revisions ?? []);
    });
    await home.browser.idle();
    expect(keys).toBeNull();
    expect(home.store.pending()).toEqual([]);
  });
});

it('ログインは続いているのに一覧だけが 401 でも、受け取りを繰り返さない', async () => {
  const { home, tab } = await withHanako();
  const vault = viewOf(tab.identity, 'open').account.vaults[0]?.id ?? '';
  const server = home.server(vault);
  for (let count = 0; count < 20; count += 1) server.fail('list', 'unauthenticated');
  const before = server.lists.length;
  await tab.identity.wake();
  await home.settle(tab);
  await home.settle(tab);
  // 届いた (断られずに答えた) ものはない
  expect(server.lists.length).toBe(before);
  viewOf(tab.identity, 'open');
});
