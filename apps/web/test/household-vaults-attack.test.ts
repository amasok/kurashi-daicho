// 複数の共有の保管庫を壊しにいく側のテスト: 1 つが壊れたとき、操作の途中、別のタブ。名前は架空のもの
import { describe, expect, it } from 'vitest';
import type { HouseholdApi, StoredHousehold } from '../src/contexts/household/application/ports.ts';
import type { Household } from '../src/contexts/household/index.ts';
import { FakeHouseholdServer } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];

/** 一覧の答えを、作った後で止められる。遅れて届く応答の代わり */
class SlowServer extends FakeHouseholdServer {
  #gate: { reached: () => void; released: Promise<undefined> } | null = null;

  holdList() {
    const reached = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    this.#gate = {
      reached: () => {
        reached.resolve(undefined);
      },
      released: released.promise,
    };
    return {
      reached: reached.promise,
      release: () => {
        released.resolve(undefined);
      },
    };
  }

  override api(accountOf: () => string): HouseholdApi {
    const api = super.api(accountOf);
    return {
      ...api,
      list: async () => {
        const answer = await api.list();
        const gate = this.#gate;
        this.#gate = null;
        gate?.reached();
        await gate?.released;
        return answer;
      },
    };
  }
}

/** あおいが 2 つ作り、そらが、どちらにも入ったところまで */
async function twoVaults(server = new FakeHouseholdServer(), remember = true) {
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  const sora = await Tab.signUp(server, 'sora@example.com', remember);
  for (const name of [HOME, CAMP]) {
    await aoi.change({ kind: 'create', name, memberName: 'あおい' });
  }
  for (const name of [HOME, CAMP]) {
    const secret = await aoi.invite('edit', aoi.named(name).id);
    aoi.households.dismiss();
    await sora.join(secret, 'そら');
    await aoi.refresh();
    await aoi.review(aoi.named(name));
    await aoi.households.approve();
    await aoi.idle();
    await sora.refresh();
  }
  return { server, aoi, sora };
}

const listOf = (tab: Tab): readonly Household[] => {
  const { list } = tab.households.state();
  return typeof list === 'object' ? list.households : expect.fail('聞けていない');
};

const junk = () => crypto.getRandomValues(new Uint8Array(61));

describe('1 つの保管庫の中身が壊れている', () => {
  const broken: [string, (home: StoredHousehold) => StoredHousehold, string][] = [
    [
      '自分の包み',
      (home) => ({ ...home, keyWrap: { kind: 'shared', wrap: junk() } }),
      'unverified',
    ],
    ['控え', (home) => ({ ...home, notes: { ...home.notes, content: junk() } }), 'unverified'],
    ['包みがない', (home) => ({ ...home, keyWrap: null }), 'key-missing'],
  ];

  it.each(broken)(
    '別の端末で開くとき、%s: その保管庫だけを開かず、ほかは開いて端末に置く',
    async (_name, breakIt, problem) => {
      const { server, sora } = await twoVaults();
      const [home, camp] = [sora.named(HOME).id, sora.named(CAMP).id];
      server.tamper = (found) => (found.id === home ? breakIt(found) : found);
      const second = await sora.another();
      await second.change({ kind: 'open' });
      expect(second.households.state().problem).toBe(problem);
      expect(second.keysOf(home)).toBeUndefined();
      expect(second.keysOf(camp)?.vault?.id).toBe(camp);
      expect(second.vaults.map(({ id }) => id).slice(1)).toEqual([camp]);
      expect(listOf(second).map(({ name }) => name)).toEqual([null, CAMP]);
    },
  );

  it('覚えた端末の 1 つに壊れた鍵が届き、開き直しても、前の鍵を失わない', async () => {
    const { server, sora } = await twoVaults();
    const before = sora.browser.store.current?.households;
    const home = sora.named(HOME).id;
    server.tamper = (found) =>
      found.id === home
        ? { ...found, keyVersion: 2, keyWrap: { kind: 'member', wrap: junk() } }
        : found;
    await sora.refresh();
    await sora.change({ kind: 'open' });
    expect(sora.households.state().problem).toBe('unverified');
    expect(sora.keysOf(home)?.vault).toEqual(before?.[0]?.vault);
    expect(sora.vaults).toHaveLength(3);
    expect(listOf(sora)[1]).toMatchObject({ name: CAMP, keys: 'open' });
  });

  it('名前と名札が開けない保管庫があっても、鍵と、ほかの保管庫の名前は使える', async () => {
    const { server, sora } = await twoVaults();
    const home = sora.named(HOME).id;
    server.tamper = (found) =>
      found.id === home
        ? {
            ...found,
            name: { ...found.name, content: junk() },
            members: found.members.map((member) => ({
              ...member,
              name: { ...member.name, content: junk() },
            })),
          }
        : found;
    await sora.refresh();
    expect(listOf(sora).map(({ name, keys }) => [name, keys])).toEqual([
      [null, 'open'],
      [CAMP, 'open'],
    ]);
    expect(listOf(sora)[0]?.members.map(({ name }) => name)).toEqual([null, null]);
  });
});

describe('応答を待つ間のログアウト', () => {
  it('聞いている間にログアウトしたら、鍵も一覧も戻さない', async () => {
    const server = new SlowServer();
    const { sora } = await twoVaults(server);
    const held = server.holdList();
    const asked = sora.households.refresh();
    await held.reached;
    const leaving = sora.identity.signOut();
    held.release();
    await Promise.all([asked, leaving]);
    await sora.idle();
    expect(sora.households.state().list).toBe('loading');
    expect(sora.households.state().notices).toBeNull();
    expect(sora.browser.store.current?.households).toBeUndefined();
    expect(sora.vaults).toEqual([]);
  });
});

describe('結果の分からない要求と、ほかの保管庫', () => {
  it('1 つの招待が分からない間は、別の保管庫の招待を作らない。送り直すと、前の保管庫の招待になる', async () => {
    const { server, aoi } = await twoVaults();
    const [home, camp] = [aoi.named(HOME).id, aoi.named(CAMP).id];
    server.lose('invite');
    await aoi.change({ kind: 'invite', household: home, role: 'view' });
    expect(aoi.households.state().sending).toMatchObject({ household: home, step: 'unknown' });
    const sent = server.sent('invite').length;
    await aoi.change({ kind: 'invite', household: camp, role: 'edit' });
    expect(server.sent('invite')).toHaveLength(sent);
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.households.state().invite?.household).toBe(home);
    expect(server.homes.map(({ invites }) => invites.length)).toEqual([1, 0]);
  });
});

describe('別のタブ', () => {
  it('2 つのタブで同時に別の保管庫を作っても、端末はどちらの鍵も失わない', async () => {
    const server = new FakeHouseholdServer();
    const first = await Tab.signUp(server, 'aoi@example.com');
    const second = new Tab(server, first.browser, first.email);
    await second.identity.start();
    second.recoveryKey = first.recoveryKey;
    await Promise.all([
      first.change({ kind: 'create', name: HOME, memberName: 'あおい' }),
      second.change({ kind: 'create', name: CAMP, memberName: 'あおい' }),
    ]);
    await first.refresh();
    await second.refresh();
    const ids = server.homes.map(({ id }) => id).sort();
    expect(ids).toHaveLength(2);
    expect(first.browser.store.current?.households?.map(({ id }) => id).sort()).toEqual(ids);
    for (const tab of [first, second]) {
      expect(listOf(tab).map(({ keys }) => keys)).toEqual(['open', 'open']);
    }
  });

  it('覚えない端末でも、2 つの保管庫の鍵を、開き直さずに両方持つ', async () => {
    const { sora } = await twoVaults(new FakeHouseholdServer(), false);
    expect(sora.browser.store.current).toBeNull();
    expect(sora.vaults).toHaveLength(3);
    expect(listOf(sora).map(({ keys }) => keys)).toEqual(['open', 'open']);
  });
});
