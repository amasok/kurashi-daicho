// 2 人が、2 つの共有の保管庫を使うとき (docs/stage-5.md)。名前は架空のもの
import {
  deriveInviteLookup,
  inviteKeyFromSecret,
  type InviteSecret,
  openInvite,
  parseInviteSecret,
  sealInvite,
} from '@torisetsu/crypto';
import type { MemberRole } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import type { Household } from '../src/contexts/household/index.ts';
import { vaultText } from '../src/contexts/household/ui/messages.ts';
import { type Home, FakeHouseholdServer } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];

/** あおいが 2 つ作り、そらが、どちらにも入ったところまで */
async function twoVaults() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  const sora = await Tab.signUp(server, 'sora@example.com');
  for (const name of [HOME, CAMP]) {
    await aoi.change({ kind: 'create', name, memberName: 'あおい' });
  }
  await admit(aoi, sora, HOME, 'edit');
  await admit(aoi, sora, CAMP, 'view');
  return { server, aoi, sora };
}

async function admit(owner: Tab, guest: Tab, name: string, role: MemberRole) {
  const secret = await owner.invite(role, owner.named(name).id);
  owner.households.dismiss();
  await guest.join(secret, 'そら');
  await owner.refresh();
  await owner.review(owner.named(name));
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
}

const listOf = (tab: Tab): readonly Household[] => {
  const { list } = tab.households.state();
  return typeof list === 'object' ? list.households : expect.fail('聞けていない');
};
const homeOf = (server: FakeHouseholdServer, { id }: Household): Home =>
  server.homes.find((home) => home.id === id) ?? expect.fail('保管庫がない');

describe('2 つの保管庫に入る', () => {
  it('できることと人を、保管庫ごとに出す。鍵も保管庫ごとに端末に置き、製品のほうで開く', async () => {
    const { aoi, sora } = await twoVaults();
    expect(listOf(aoi).map(({ name, role }) => [name, role])).toEqual([
      [HOME, 'manager'],
      [CAMP, 'manager'],
    ]);
    expect(listOf(sora).map(({ name, role, keys }) => [name, role, keys])).toEqual([
      [HOME, 'edit', 'open'],
      [CAMP, 'view', 'open'],
    ]);
    const [home, camp] = [sora.named(HOME), sora.named(CAMP)];
    expect(sora.keysOf(home.id)?.vault?.id).toBe(home.id);
    expect(sora.keysOf(camp.id)?.vault?.id).toBe(camp.id);
    const personal = sora.browser.store.current?.vaults[0]?.id;
    expect(sora.vaults.map(({ id }) => id)).toEqual([personal, home.id, camp.id]);
    // エージェントには、どちらも渡さない
    expect(sora.agentVaults.map(({ id }) => id)).toEqual([personal]);
  });

  it('入ったまま、自分でも作れる。ほかの保管庫の鍵は変えない', async () => {
    const { sora } = await twoVaults();
    const before = [HOME, CAMP].map((name) => sora.keysOf(sora.named(name).id)?.vault);
    await sora.change({ kind: 'create', name: '実家', memberName: 'そら' });
    expect(sora.named('実家')).toMatchObject({ role: 'manager', keys: 'open' });
    expect([HOME, CAMP].map((name) => sora.keysOf(sora.named(name).id)?.vault)).toEqual(before);
    expect(sora.vaults).toHaveLength(4);
  });

  it('別の端末では、1 度の操作で両方を開き、それぞれ包み直して控えの版を進める', async () => {
    const { server, sora } = await twoVaults();
    const second = await sora.another();
    expect(listOf(second).map(({ name, keys }) => [name, keys])).toEqual([
      [HOME, 'open'],
      [CAMP, 'open'],
    ]);
    for (const home of server.homes) {
      expect(home.members[1]).toMatchObject({ keyWrap: { kind: 'shared' }, notes: { version: 2 } });
    }
    // 包み直した後も開ける。もう包み直さない
    const third = await sora.another();
    expect(listOf(third).map(({ keys }) => keys)).toEqual(['open', 'open']);
    expect(server.sent('rewrap')).toHaveLength(2);
  });

  it('知らせは、画面で見ている保管庫の分だけを聞く。見た印も、その保管庫だけに付く', async () => {
    const { server, aoi } = await twoVaults();
    await aoi.refresh();
    expect(server.sent('events')).toEqual([]);
    const { id } = aoi.named(CAMP);
    aoi.households.watch(id);
    await aoi.idle();
    expect(aoi.households.state().notices).toMatchObject({
      household: id,
      found: [{ name: 'そら', isNew: true }],
    });
    await aoi.households.markSeen();
    expect(server.sent('events')).toMatchObject([{ vaultId: id, since: 0 }]);
    expect(aoi.keysOf(id)?.seenAt).toBe(server.time);
    expect(aoi.keysOf(aoi.named(HOME).id)?.seenAt).toBeUndefined();
    aoi.households.watch(null);
    expect(aoi.households.state().notices).toBeNull();
  });

  it('申し込みが届いた保管庫は、設定の一覧で分かる', async () => {
    const { aoi, server } = await twoVaults();
    const umi = await Tab.signUp(server, 'umi@example.com');
    await umi.join(await aoi.invite('view', aoi.named(CAMP).id), 'うみ');
    await aoi.refresh();
    expect(vaultText(aoi.named(HOME))).toBe('オーナー：あなた・ほか 1 人');
    expect(vaultText(aoi.named(CAMP))).toBe('参加の申し込みがあります');
  });

  it('待っている数を数える。期限を過ぎたものと、入れたものは数えない', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    const sora = await Tab.signUp(server, 'sora@example.com');
    for (const name of [HOME, CAMP]) {
      await aoi.change({ kind: 'create', name, memberName: 'あおい' });
      await sora.join(await aoi.invite('view', aoi.named(name).id), 'そら');
    }
    expect(sora.households.state().list).toMatchObject({ waiting: 2, households: [] });
    await aoi.refresh();
    await aoi.review(aoi.named(CAMP));
    await aoi.households.approve();
    await sora.refresh();
    expect(sora.households.state().list).toMatchObject({ waiting: 1 });
    server.time += 8 * 24 * 60 * 60_000;
    await sora.refresh();
    expect(sora.households.state().list).toMatchObject({ waiting: 0 });
  });
});

describe('1 つの保管庫だけがおかしいとき', () => {
  const tamper = (server: FakeHouseholdServer, { id }: Household, part: object) => {
    server.tamper = (home) => (home.id === id ? { ...home, ...part } : home);
  };

  it.each([
    ['オーナーが違う', { managerId: crypto.randomUUID() }, 'owner-changed'],
    ['オーナーの代が違う', { term: 2 }, 'owner-changed'],
    ['新しい版の包みがない', { keyVersion: 2, keyWrap: null }, 'missing'],
    ['古い版に戻った', { keyVersion: 0 }, 'went-back'],
  ])('%s: 新しい鍵は使わず、前の鍵とほかの保管庫を使い続ける', async (_name, part, keys) => {
    const { server, sora } = await twoVaults();
    const home = sora.named(HOME);
    const before = sora.browser.store.current?.households;
    tamper(server, home, part);
    await sora.refresh();
    expect(listOf(sora)).toMatchObject([
      { id: home.id, keys, name: HOME },
      { name: CAMP, keys: 'open' },
    ]);
    expect(sora.browser.store.current?.households).toEqual(before);
    expect(sora.vaults).toHaveLength(3);
  });

  it('オーナーのアカウントが消えただけなら、そのまま使える', async () => {
    const { server, sora } = await twoVaults();
    tamper(server, sora.named(HOME), { managerId: null });
    await sora.refresh();
    expect(sora.named(HOME).keys).toBe('open');
  });

  it('別の端末で開くとき、1 つを開けなくても、もう 1 つは開く', async () => {
    const { server, sora } = await twoVaults();
    const home = sora.named(HOME);
    tamper(server, home, { managerId: crypto.randomUUID() });
    const second = await sora.another();
    expect(listOf(second)).toMatchObject([
      { id: home.id, keys: 'locked', name: null },
      { name: CAMP, keys: 'open' },
    ]);
    await second.change({ kind: 'open' });
    expect(second.households.state().problem).toBe('owner-changed');
    expect(second.keysOf(home.id)).toBeUndefined();
  });

  it('前に見たものより古い控えと名前を出し直されても、使わない', async () => {
    const { server, aoi, sora } = await twoVaults();
    const home = homeOf(server, sora.named(HOME));
    const old = home.members[1]?.notes;
    // 包み直すと、控えの版が進む
    await sora.change({ kind: 'open' });
    expect(sora.keysOf(home.id)?.seen).toMatchObject({ notes: 2, name: 1 });
    server.tamper = (found) => (found.id === home.id && old ? { ...found, notes: old } : found);
    await sora.change({ kind: 'open' });
    expect(sora.households.state().problem).toBe('key-went-back');

    server.tamper = (found) => ({ ...found, name: { ...found.name, version: 0 } });
    await aoi.refresh();
    expect(listOf(aoi).map(({ name }) => name)).toEqual([null, null]);
  });
});

describe('招待の中身と、サーバーの言うことを比べる', () => {
  async function invited() {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
    const secret = await aoi.invite('view');
    const umi = await Tab.signUp(server, 'umi@example.com');
    const open = async () => {
      umi.households.receive(secret);
      await umi.households.openLink();
      return umi.households.state().joining;
    };
    return { server, aoi, umi, secret, open };
  }

  it('見えるのは、招いた人が選んだ権限', async () => {
    const { open } = await invited();
    expect(await open()).toMatchObject({ step: 'opened', role: 'view', household: HOME });
  });

  it.each([
    ['権限', { role: 'edit' }],
    ['オーナー', { managerId: crypto.randomUUID() }],
    ['保管庫', { householdId: crypto.randomUUID() }],
  ] as const)('%sが違えば、使わない', async (_name, part) => {
    const { server, open } = await invited();
    server.tamperInvite = (invite) => ({ ...invite, ...part });
    expect(await open()).toEqual({ step: 'failed', problem: 'unverified' });
  });

  /** 招く人が細工した中身。サーバーとも口裏を合わせている */
  async function forge(at: Awaited<ReturnType<typeof invited>>, vault: string, account?: string) {
    const secret = parseInviteSecret(at.secret) as InviteSecret;
    const key = await inviteKeyFromSecret(secret);
    const invite = at.server.homes[0]?.invites[0]?.request ?? expect.fail('招待がない');
    expect(invite.lookup).toEqual(await deriveInviteLookup(secret));
    const context = { vault: at.aoi.household.id, keyVersion: 1, invite: invite.id };
    const contents = await openInvite(key, context, invite.content);
    const manager = { ...contents.manager, ...(account && { account }) };
    const content = await sealInvite(
      key,
      { ...context, vault },
      { ...contents, role: 'view', manager },
    );
    at.server.tamperInvite = (found) => ({
      ...{ ...found, content, householdId: vault },
      managerId: manager.account,
    });
  }

  it('自分だけの保管庫と同じ ID の招待は、開かない', async () => {
    const at = await invited();
    await forge(at, at.umi.vaults[0]?.id ?? '');
    expect(await at.open()).toEqual({ step: 'failed', problem: 'unverified' });
  });

  it('オーナーを自分だと言う招待は、開かない', async () => {
    const at = await invited();
    await forge(at, crypto.randomUUID(), at.umi.accountId);
    expect(await at.open()).toEqual({ step: 'failed', problem: 'unverified' });
  });

  it('もう入っている保管庫の招待は、開かない', async () => {
    const { server, aoi, sora } = await twoVaults();
    sora.households.receive(await aoi.invite('edit', aoi.named(HOME).id));
    await sora.households.openLink();
    expect(sora.households.state().joining).toEqual({
      ...{ step: 'failed', problem: 'already-in-household' },
    });
    expect(server.sent('request')).toHaveLength(2);
  });
});
