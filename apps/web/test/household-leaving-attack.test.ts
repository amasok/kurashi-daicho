// 外れる・戻す・嘘をつくサーバーを、壊しにいく。名前は架空のもの
import { describe, expect, it } from 'vitest';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const HOME = 'みどり家';

const homeOf = (server: FakeHouseholdServer, id: string): Home =>
  server.homes.find((home) => home.id === id) ?? expect.fail('保管庫がない');
const versionsOf = (tab: Tab, id: string) => {
  const vault = tab.keysOf(id)?.vault;
  return vault && [vault, ...(vault.previous ?? [])].map(({ keyVersion }) => keyVersion);
};

async function admit(owner: Tab, guest: Tab, memberName: string) {
  await owner.refresh();
  const secret = await owner.invite('edit');
  owner.households.dismiss();
  await guest.join(secret, memberName);
  await owner.refresh();
  await owner.review();
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
}

async function two() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  await admit(aoi, sora, 'そら');
  await aoi.refresh();
  const { id } = aoi.household;
  return { server, aoi, sora, id, home: homeOf(server, id) };
}

const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

describe('嘘をつくサーバー', () => {
  it('外れたと偽っても、本当は入っていると分かれば、前の鍵も新しい鍵も使える', async () => {
    const { server, aoi, sora, id, home } = await two();
    server.homes.splice(0);
    server.ended.push({
      ...{ id, accountId: sora.accountId, endedAt: server.time, reason: 'removed' },
    });
    await sora.refresh();
    expect(sora.ended.map((vault) => vault.id)).toEqual([id]);
    server.homes.push(home);
    await sora.refresh();
    expect(sora.household).toMatchObject({ keys: 'open', name: HOME });
    expect(sora.keysOf(id)?.ended).toBeUndefined();
    expect(sora.vaults.map((vault) => vault.id)).toContain(id);
    expect(sora.ended).toEqual([]);
    await aoi.refresh();
  });

  it('版の下限だけを偽っても、前の鍵の版には戻らない', async () => {
    const { server, aoi, sora, id, home } = await two();
    const umi = await Tab.signUp(server, 'umi@example.com');
    await admit(aoi, umi, 'うみ');
    const before = structuredClone(home);
    await aoi.refresh();
    await rotate(aoi, [umi], [sora]);
    await umi.refresh();
    Object.assign(home, structuredClone(before), { versionFloor: 9000, needsCheck: false });
    for (const tab of [aoi, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'went-back', paused: true });
      await tab.change({ kind: 'open' });
      expect(versionsOf(tab, id)).toEqual([2, 1]);
    }
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().problem).toBe('key-went-back');
    expect(server.sent('remove')).toHaveLength(1);
  });

  it('確かめ直しの印だけを偽っても、鍵は変わらず、取り下げれば元に戻る', async () => {
    const { aoi, sora, id, home } = await two();
    home.needsCheck = true;
    await sora.refresh();
    await aoi.refresh();
    expect(sora.household).toMatchObject({ keys: 'checking', paused: true });
    expect(aoi.household).toMatchObject({ keys: 'went-back', paused: true });
    expect([versionsOf(aoi, id), versionsOf(sora, id)]).toEqual([[1], [1]]);
    home.needsCheck = false;
    await sora.refresh();
    await aoi.refresh();
    expect([sora.household.keys, aoi.household.keys]).toEqual(['open', 'open']);
  });

  it('前の鍵の並びが、自分や先の版を指していても、止まらず、いまの鍵は使う', async () => {
    const { server, aoi, sora, id } = await two();
    await rotate(aoi, [], [sora]);
    server.tamper = (home) => ({
      ...home,
      previousKeys: home.previousKeys.flatMap((link) => [
        { ...link, previousVersion: link.keyVersion },
        { ...link, previousVersion: link.keyVersion + 1 },
      ]),
    });
    const second = await aoi.another();
    expect(second.household.keys).toBe('open');
    expect(versionsOf(second, id)).toEqual([2]);
  });

  it('前の鍵が一度だけ壊れて届いても、次に聞いたときに受け取り直す', async () => {
    const { server, aoi, sora, id } = await two();
    await rotate(aoi, [], [sora]);
    server.tamper = (home) => ({
      ...home,
      previousKeys: home.previousKeys.map((held) => ({ ...held, key: held.key.map(() => 1) })),
    });
    const second = await aoi.another();
    expect(versionsOf(second, id)).toEqual([2]);
    server.tamper = null;
    await second.refresh();
    expect(versionsOf(second, id)).toEqual([2, 1]);
  });
});

describe('戻した時点より後に参加した人', () => {
  it('鍵が残る端末でも招き直せ、前の鍵を失わずに、新しい鍵を受け取る', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
    const { id } = aoi.household;
    const home = homeOf(server, id);
    const before = structuredClone(home);
    const sora = await Tab.signUp(server, 'sora@example.com');
    await admit(aoi, sora, 'そら');
    server.restore(home, before, 2);
    await aoi.refresh();
    await rotate(aoi, []);
    expect(aoi.households.state().problem).toBeNull();
    await sora.refresh();
    expect(versionsOf(sora, id)).toEqual([1]);

    await aoi.refresh();
    const secret = await aoi.invite('edit');
    aoi.households.dismiss();
    await sora.join(secret, 'そら');
    expect(sora.households.state()).toMatchObject({ problem: null, list: { waiting: 1 } });
    expect(versionsOf(sora, id)).toEqual([1]);
    await aoi.refresh();
    await aoi.review();
    await aoi.households.approve();
    await aoi.idle();
    await sora.refresh();
    expect(sora.household).toMatchObject({ keys: 'open', name: HOME });
    expect(versionsOf(sora, id)).toEqual([2001, 1]);
    const second = await sora.another();
    expect(second.household.keys).toBe('open');
    await sora.refresh();
    expect(sora.household.keys).toBe('open');
  });
});
