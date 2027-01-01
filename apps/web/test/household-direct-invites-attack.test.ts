// 名前で招くのを、壊しにいく側のテスト (docs/stage-5.md の「名前で招く」「端末に置くもの」)。名前は架空のもの
import type { AuthKey } from '@torisetsu/crypto';
import type { MemberRole } from '@torisetsu/domain/household';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdApi } from '../src/contexts/household/application/ports.ts';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

/** 導いた証し。使い終わったら 0 になる */
const derived = vi.hoisted((): Uint8Array[] => []);
vi.mock('@torisetsu/crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('@torisetsu/crypto')>();
  return {
    ...original,
    deriveAuthKey: async (...args: Parameters<typeof original.deriveAuthKey>): Promise<AuthKey> => {
      const key = await original.deriveAuthKey(...args);
      derived.push(key);
      return key;
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  derived.length = 0;
});

const [HOME, CAMP] = ['みどり家', 'キャンプ'];
const DAY = 24 * 60 * 60_000;

/** 呼ばれた方法を、呼び出し側が放すまで待たせられるサーバー */
class GatedServer extends FakeHouseholdServer {
  readonly #gates = new Map<keyof HouseholdApi, { reached: () => void; open: Promise<void> }>();

  /** 次の 1 回を止める。`reached` は、呼ばれたら済む */
  hold(method: keyof HouseholdApi) {
    const arrived = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    this.#gates.set(method, {
      reached: () => {
        arrived.resolve(undefined);
      },
      open: released.promise,
    });
    return {
      reached: arrived.promise,
      release: () => {
        released.resolve(undefined);
      },
    };
  }

  override api(accountOf: () => string): HouseholdApi {
    const api = super.api(accountOf);
    return new Proxy(api, {
      get:
        (target, method: keyof HouseholdApi) =>
        async (...args: unknown[]) => {
          const gate = this.#gates.get(method);
          if (gate) {
            this.#gates.delete(method);
            gate.reached();
            await gate.open;
          }
          return (target[method] as (...rest: unknown[]) => Promise<unknown>)(...args);
        },
    });
  }
}

async function admit(owner: Tab, guest: Tab, memberName: string, household = owner.household) {
  const secret = await owner.invite('edit', household.id);
  owner.households.dismiss();
  await guest.join(secret, memberName);
  await owner.refresh();
  await owner.review(owner.named(household.name ?? ''));
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
  await guest.change({ kind: 'open' });
}

const homeOf = (server: FakeHouseholdServer, id: string): Home =>
  server.homes.find((home) => home.id === id) ?? expect.fail('ない');

async function confirmed() {
  const server = new GatedServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  await admit(aoi, sora, 'そら');
  await aoi.change({ kind: 'create', name: CAMP, memberName: 'あおい' });
  await aoi.refresh();
  const { id } = aoi.named(CAMP);
  return { server, aoi, sora, id, camp: homeOf(server, id) };
}

const inviteByName = (owner: Tab, guest: Tab, household: string, role: MemberRole = 'view') =>
  owner.change({ kind: 'invite-by-name', household, member: guest.accountId, role });

async function open(guest: Tab, household: string) {
  await guest.refresh();
  await guest.change({ kind: 'open-invite', household });
}

async function invited() {
  const made = await confirmed();
  await inviteByName(made.aoi, made.sora, made.id);
  return made;
}

async function accept(guest: Tab, name = 'そら') {
  await guest.households.accept(name);
  await guest.idle();
}

const doubted = (tab: Tab, name: string) =>
  tab.named(name).members.flatMap((member) => (member.confirmed === 'no' ? [member.name] : []));

const zeroed = () => derived.every((key) => key.every((byte) => byte === 0));

/** 次に作る保管庫の ID を、決めたものにする。悪意のあるオーナーの端末の代わり */
async function createWithId(owner: Tab, id: string, name: string) {
  const random = vi.spyOn(crypto, 'randomUUID');
  random.mockReturnValueOnce(id as ReturnType<typeof crypto.randomUUID>);
  await owner.change({ kind: 'create', name, memberName: 'あおい' });
  random.mockRestore();
  await owner.refresh();
}

describe('招く人が、相手の知っている保管庫の ID で招く', () => {
  it('相手の自分だけの保管庫と同じ ID の招待は、開かない', async () => {
    const { server, aoi, sora } = await confirmed();
    const personal = sora.vaults[0]?.id ?? expect.fail('ない');
    await createWithId(aoi, personal, 'にせもの');
    await inviteByName(aoi, sora, personal);
    expect(homeOf(server, personal).directInvites).toHaveLength(1);
    await open(sora, personal);
    expect(sora.households.state()).toMatchObject({ problem: 'unverified', received: null });
    await accept(sora);
    expect(server.sent('acceptInvite')).toEqual([]);
    expect(sora.keysOf(personal)).toBeUndefined();
  });

  it('いま入っている保管庫と同じ ID の招待は、開かず、鍵も替えない', async () => {
    const { server, aoi, sora } = await confirmed();
    await sora.change({ kind: 'create', name: 'つり', memberName: 'そら' });
    await sora.refresh();
    const mine = sora.named('つり').id;
    const before = sora.keysOf(mine)?.vault?.key;
    // サーバーの並びでは、後から作ったほうが後ろに来る
    await createWithId(aoi, mine, 'にせもの');
    await inviteByName(aoi, sora, mine);
    await open(sora, mine);
    expect(sora.households.state()).toMatchObject({
      problem: 'already-in-household',
      received: null,
    });
    expect(sora.keysOf(mine)?.vault?.key).toBe(before);
    expect(server.sent('acceptInvite')).toEqual([]);
  });

  it('端末にある鍵より古い版の招待を出し直されても、開かない', async () => {
    const { aoi, sora, id, camp } = await invited();
    const [first] = structuredClone(camp.directInvites);
    if (!first) return expect.fail('招待がない');
    await open(sora, id);
    await accept(sora);
    await aoi.refresh();
    camp.needsNewKey = true;
    await aoi.refresh();
    await aoi.change({ kind: 'rotate', household: id, keep: [sora.accountId], remove: [] });
    await sora.refresh();
    expect(sora.keysOf(id)?.vault?.keyVersion).toBe(2);
    // サーバーが、外れたとは言わずに一覧から隠し、前の招待と前の版を出し直す
    camp.members = camp.members.filter(({ accountId }) => accountId !== sora.accountId);
    camp.directInvites = [first];
    camp.keyVersion = 1;
    await open(sora, id);
    expect(sora.households.state()).toMatchObject({ problem: 'key-went-back', received: null });
    expect(sora.keysOf(id)?.vault?.keyVersion).toBe(2);
  });
});

describe('相手の控えと違う公開鍵', () => {
  it('同じ ID で違う公開鍵の申し込みは認められず、控えを上から書かない', async () => {
    const { server, aoi, sora, id, camp } = await confirmed();
    const before = structuredClone(server.contacts.get(aoi.accountId));
    const secret = await aoi.invite('edit', id);
    aoi.households.dismiss();
    // サーバーが鍵の組を忘れたことにして、同じアカウントに新しい組を作らせる
    server.keyPairs.delete(sora.accountId);
    await sora.join(secret, 'そら');
    await aoi.refresh();
    await aoi.review(aoi.named(CAMP));
    expect(aoi.households.state().review).toMatchObject({ name: null });
    await aoi.households.approve();
    await aoi.idle();
    expect(server.sent('approve')).toHaveLength(1);
    expect(camp.members).toHaveLength(1);
    expect(server.contacts.get(aoi.accountId)).toEqual(before);
    expect(zeroed()).toBe(true);
  });
});

describe('名簿のすり替え', () => {
  async function watched() {
    const made = await confirmed();
    const { server, aoi, sora, id } = made;
    const umi = await Tab.signUp(server, 'umi@example.com');
    await admit(aoi, umi, 'うみ', aoi.named(CAMP));
    await inviteByName(aoi, sora, id);
    await open(sora, id);
    await accept(sora);
    await umi.refresh();
    expect(doubted(umi, CAMP)).toEqual([]);
    return { ...made, umi };
  }

  type Roster = NonNullable<Home['roster']>;
  const flip = (bytes: Roster['content']) =>
    bytes.map((byte, index) => (index === 30 ? byte ^ 1 : byte));
  const swaps: [string, (roster: Roster, other: Roster) => Roster][] = [
    ['別の保管庫のもの', (_, other) => other],
    [
      '別の保管庫の中身に、この保管庫の印',
      (roster, other) => ({ ...roster, content: other.content }),
    ],
    ['中身を書き替えたもの', (roster) => ({ ...roster, content: flip(roster.content) })],
    ['版を進めて見せたもの', (roster) => ({ ...roster, version: roster.version + 5 })],
    ['前の代', (roster) => ({ ...roster, term: 0 })],
    ['次の代', (roster) => ({ ...roster, term: 2 })],
    ['鍵の版が違うもの', (roster) => ({ ...roster, keyVersion: 2 })],
    ['印がないもの', (roster) => ({ ...roster, seals: [] })],
    [
      'ほかの人の印',
      (roster) => {
        const [first, second] = roster.seals;
        if (!first || !second) return expect.fail('印が足りない');
        return {
          ...roster,
          seals: [
            { ...first, seal: second.seal },
            { ...second, seal: first.seal },
          ],
        };
      },
    ],
  ];

  it.each(swaps)('%sは使わず、オーナーのほかを確かめていないことにする', async (_, swap) => {
    const { server, aoi, umi, camp } = await watched();
    const other = homeOf(server, aoi.named(HOME).id).roster;
    if (!camp.roster || !other) return expect.fail('名簿がない');
    camp.roster = swap(camp.roster, other);
    await umi.refresh();
    expect(doubted(umi, CAMP)).toEqual(['そら']);
  });
});

describe('招待中の人の、控えと入れ替えの相手', () => {
  const rotate = async (owner: Tab, id: string, keep: string[] = []) => {
    homeOf(owner.server, id).needsNewKey = true;
    await owner.refresh();
    await owner.change({ kind: 'rotate', household: id, keep, remove: [] });
    expect(owner.households.state().problem).toBeNull();
  };

  it('受けた後は、控えの相手になり、入れ替えた鍵が渡る', async () => {
    const { aoi, sora, id, camp } = await invited();
    await open(sora, id);
    await accept(sora);
    await rotate(aoi, id, [sora.accountId]);
    expect(camp.roster?.seals.map(({ accountId }) => accountId)).toEqual([
      aoi.accountId,
      sora.accountId,
    ]);
    expect(aoi.keysOf(id)?.members).toEqual([sora.accountId]);
  });

  it.each(['断った', '切れた'])('%s後は、入れ替えの相手にも名簿にも入らない', async (end) => {
    const { server, aoi, sora, id, camp } = await invited();
    if (end === '断った') expect(await sora.households.decline(id)).toBeNull();
    else server.time += 8 * DAY;
    await rotate(aoi, id);
    expect(camp.keyVersion).toBe(2);
    expect(camp.roster?.seals).toMatchObject([{ accountId: aoi.accountId }]);
    expect(aoi.keysOf(id)?.members).toEqual([]);
  });

  it.each(['断った', '切れた'])(
    '%s後に別の人を招くと、前の相手は控えと名簿から消える',
    async (end) => {
      const { server, aoi, sora, id, camp } = await confirmed();
      const umi = await Tab.signUp(server, 'umi@example.com');
      await admit(aoi, umi, 'うみ', aoi.named(HOME));
      await inviteByName(aoi, sora, id);
      if (end === '断った') expect(await sora.households.decline(id)).toBeNull();
      else server.time += 8 * DAY;
      await aoi.refresh();
      await inviteByName(aoi, umi, id);
      expect(aoi.households.state().problem).toBeNull();
      expect(aoi.keysOf(id)?.members).toEqual([umi.accountId]);
      expect(camp.roster?.seals.map(({ accountId }) => accountId)).toEqual([
        aoi.accountId,
        umi.accountId,
      ]);
    },
  );

  it('切れた後は、招き直して受けられる', async () => {
    const { server, aoi, sora, id, camp } = await invited();
    server.time += 8 * DAY;
    camp.directInvites = [];
    await inviteByName(aoi, sora, id);
    expect(aoi.households.state().problem).toBeNull();
    await open(sora, id);
    await accept(sora);
    expect(sora.named(CAMP).keys).toBe('open');
  });

  it('外した人を名前で招き直すと、いまの版の鍵で入る', async () => {
    const { aoi, sora, id, camp } = await invited();
    await open(sora, id);
    await accept(sora);
    await aoi.refresh();
    await aoi.change({ kind: 'rotate', household: id, keep: [], remove: [sora.accountId] });
    await sora.refresh();
    expect(camp.members).toHaveLength(1);
    await inviteByName(aoi, sora, id);
    expect(aoi.households.state().problem).toBeNull();
    await open(sora, id);
    // 前の鍵がまだ端末にあるうちは、置き換えない
    expect(sora.households.state()).toMatchObject({ problem: 'unsettled', received: null });
    // 送っていない変更がないと分かると、前の鍵が消える
    await sora.identity.dropHouseholds(sora.accountId, [id]);
    await open(sora, id);
    expect(sora.households.state().problem).toBeNull();
    await accept(sora);
    expect(sora.named(CAMP).keys).toBe('open');
    expect(sora.keysOf(id)?.vault?.keyVersion).toBe(2);
  });
});

describe('途中でやめたとき', () => {
  async function opened() {
    const made = await invited();
    await open(made.sora, made.id);
    expect(made.sora.households.state().received).not.toBeNull();
    expect(zeroed()).toBe(false);
    return made;
  }

  const ends: [string, (tab: Tab) => void | Promise<void>][] = [
    [
      '画面を閉じる',
      (tab) => {
        tab.households.dismiss();
      },
    ],
    [
      '保管庫の画面を離れる',
      (tab) => {
        tab.households.leave();
      },
    ],
    ['ログアウトする', (tab) => tab.identity.signOut()],
    [
      '鍵が閉じる',
      (tab) => {
        tab.households.suspend(tab.accountId);
      },
    ],
  ];
  it.each(ends)('%sと、開いた招待と証しを捨て、送らない', async (_, end) => {
    const { server, sora } = await opened();
    await end(sora);
    expect(sora.households.state().received).toBeNull();
    expect(zeroed()).toBe(true);
    await sora.households.accept('そら');
    expect(server.sent('acceptInvite')).toEqual([]);
  });

  it('招待を開いている途中でアカウントが閉じたら、開いた招待も証しも残さない', async () => {
    const { server, sora, id } = await invited();
    await sora.refresh();
    const gate = server.hold('list');
    const opening = sora.change({ kind: 'open-invite', household: id });
    await gate.reached;
    // ほかのタブでログアウトしたときに、identity を通して呼ばれる
    sora.households.close();
    gate.release();
    await opening;
    await sora.idle();
    expect(sora.households.state()).toMatchObject({ received: null });
    expect(zeroed()).toBe(true);
    await sora.households.accept('そら');
    expect(server.sent('acceptInvite')).toEqual([]);
  });

  it('受けるのを 2 度続けて押しても、送るのは 1 回', async () => {
    const { server, sora, camp } = await opened();
    await Promise.all([sora.households.accept('そら'), sora.households.accept('そら')]);
    await sora.idle();
    expect(server.sent('acceptInvite')).toHaveLength(1);
    expect(camp.members).toHaveLength(2);
    expect(zeroed()).toBe(true);
  });
});

describe('失敗する応答', () => {
  it.each(['too-many-requests', 'daily-limit', 'household-full', 'not-allowed'] as const)(
    '招くのが %s で断られたら、何も残さない',
    async (code) => {
      const { server, aoi, sora, id, camp } = await confirmed();
      server.fail('inviteDirectly', code);
      await inviteByName(aoi, sora, id);
      expect(aoi.households.state()).toMatchObject({ problem: code, sending: null });
      expect(camp.directInvites).toEqual([]);
      expect(zeroed()).toBe(true);
    },
  );

  it.each(['daily-limit', 'household-full', 'vault-key-changed', 'not-found'] as const)(
    '受けるのが %s で断られたら、鍵を端末に置かない',
    async (code) => {
      const { server, sora, id } = await invited();
      await open(sora, id);
      server.fail('acceptInvite', code);
      await accept(sora);
      expect(sora.households.state()).toMatchObject({ problem: code, sending: null });
      expect(sora.keysOf(id)).toBeUndefined();
      expect(zeroed()).toBe(true);
    },
  );

  it('つながらないまま受けるのをやめたら、証しを捨て、鍵を端末に置かない', async () => {
    const { server, sora, id } = await invited();
    await open(sora, id);
    server.fail('acceptInvite');
    await accept(sora);
    expect(sora.households.state().sending).toMatchObject({ kind: 'accept', step: 'unknown' });
    sora.households.giveUp();
    await sora.idle();
    expect(sora.keysOf(id)).toBeUndefined();
    expect(zeroed()).toBe(true);
  });
});
