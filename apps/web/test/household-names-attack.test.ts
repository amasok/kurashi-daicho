// 名札を入れ替えて、人を取り違えさせる。docs/stage-5.md の「確かめたときの名前」。名前は架空のもの
import type { MemberRole } from '@torisetsu/domain/household';
import { handoverKeyFor, sealHandover } from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import { sealName } from '../src/contexts/household/application/names.ts';
import type { StoredHousehold } from '../src/contexts/household/application/ports.ts';
import { confirmedText, leftText } from '../src/contexts/household/ui/messages.ts';
import { FakeHouseholdServer } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

async function admit(owner: Tab, guest: Tab, memberName: string, role: MemberRole = 'edit') {
  await owner.refresh();
  const secret = await owner.invite(role);
  owner.households.dismiss();
  await guest.join(secret, memberName);
  await owner.refresh();
  await owner.review();
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
}

/** オーナーのあおいと、そらと、サーバーと組むうみ */
async function three() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: 'みどり家', memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  const umi = await Tab.signUp(server, 'umi@example.com');
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  await aoi.refresh();
  const { id } = aoi.household;
  const home = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
  return { server, aoi, sora, umi, id, home };
}

/** うみの持つ共有の鍵で、2 人の名札を作り直す。版は進めるので、古い名札として断られない */
async function swapped({ sora, umi, id }: Record<'aoi' | 'sora' | 'umi', Tab> & { id: string }) {
  const vault = umi.keysOf(id)?.vault ?? expect.fail('鍵がない');
  const { keyVersion } = vault;
  const tag = async (account: string, name: string) => {
    const content = await sealName(vault, 'household-member', account, 9, name);
    return [account, { keyVersion, version: 9, content }] as const;
  };
  const tags = new Map([await tag(sora.accountId, 'うみ'), await tag(umi.accountId, 'そら')]);
  return (home: StoredHousehold): StoredHousehold => ({
    ...home,
    members: home.members.map((it) => ({ ...it, name: tags.get(it.accountId) ?? it.name })),
    left: home.left.map((it) => ({ ...it, name: tags.get(it.accountId) ?? it.name })),
  });
}

const memberOf = (tab: Tab, { accountId }: Tab) =>
  tab.household.members.find((it) => it.accountId === accountId) ?? expect.fail('いない');
const textOf = (tab: Tab, of: Tab) => confirmedText(memberOf(tab, of), tab.household.members);
const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

async function handOver(owner: Tab, heir: Tab) {
  await owner.refresh();
  const { id: household } = owner.household;
  await owner.households.askHandover(household, heir.accountId);
  await heir.refresh();
  const request = heir.household.handover?.id ?? expect.fail('頼みが届いていない');
  await heir.change({ kind: 'take-over', household, request });
  await owner.refresh();
  await owner.change({ kind: 'hand-over', household, member: heir.accountId, request });
}

describe('名札の入れ替え', () => {
  it('外す相手と譲る相手に、確かめたときの名前が並ぶ。何度読み直しても、書き換わらない', async () => {
    const found = await three();
    const { server, aoi, sora, umi, id } = found;
    expect(textOf(aoi, sora)).toBeNull();
    server.tamper = await swapped(found);
    for (let times = 0; times < 3; times += 1) await aoi.refresh();
    expect(memberOf(aoi, sora)).toMatchObject({ name: 'うみ', confirmedName: 'そら' });
    expect(memberOf(aoi, umi)).toMatchObject({ name: 'そら', confirmedName: 'うみ' });
    expect(textOf(aoi, umi)).toContain('確かめたときの名前：うみ');
    // 入れ替わった名札のまま鍵を入れ替えて、書き直した後も
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBe('rejected');
    await aoi.change({ kind: 'open' });
    expect(memberOf(aoi, umi)).toMatchObject({ name: 'そら', confirmedName: 'うみ' });
    expect(aoi.keysOf(id)?.memberNames).toEqual({
      [sora.accountId]: 'そら',
      [umi.accountId]: 'うみ',
    });
  });

  it('譲る相手を取り違えさせられても、頼まれた人のほうの名前が、確かめたときと違うと分かる', async () => {
    const found = await three();
    const { server, aoi, umi, id } = found;
    server.tamper = await swapped(found);
    await aoi.refresh();
    expect(await aoi.households.askHandover(id, umi.accountId)).toBeNull();
    expect(aoi.household.handover).toMatchObject({ accountId: umi.accountId, name: 'そら' });
    expect(textOf(aoi, umi)).toContain('確かめたときの名前：うみ');
  });

  it('抜けた人が、いまいる人を名乗って残っても、本人が消えたことと、名前の違いが分かる', async () => {
    const found = await three();
    const { server, aoi, sora, umi } = found;
    const swap = await swapped(found);
    server.tamper = (home) => {
      const { members, ...rest } = swap(home);
      return { ...rest, members: members.filter((it) => it.accountId !== sora.accountId) };
    };
    await aoi.refresh();
    expect(aoi.household.missing).toMatchObject([{ accountId: sora.accountId, name: 'そら' }]);
    expect(textOf(aoi, umi)).toContain('確かめたときの名前：うみ');
    // 「うみが抜けた」と、そらのアカウントで知らせる
    const hidden = server.tamper;
    server.tamper = (home) => {
      const name = swap(home).members.find((it) => it.accountId === sora.accountId)?.name;
      if (!name) return hidden(home);
      return { ...hidden(home), needsNewKey: true, left: [{ accountId: sora.accountId, name }] };
    };
    // 「招待中」に戻ったことにしても、消えたことは分かる
    const shown = server.tamper;
    server.tamper = (home) => {
      const invite = { id: crypto.randomUUID(), accountId: sora.accountId, role: 'view' as const };
      return { ...hidden(home), directInvites: [{ ...invite, expiresAt: server.time + 1000 }] };
    };
    await aoi.refresh();
    expect(aoi.household.missing).toMatchObject([{ accountId: sora.accountId }]);
    server.tamper = shown;
    await aoi.refresh();
    expect(aoi.household.missing).toEqual([]);
    expect(leftText(aoi.household)).toBe('うみさん（確かめたときの名前：そら）が抜けました。');
  });

  it('控えを持たない端末でも、開いたときに分かる。覚えない端末でも同じ', async () => {
    const found = await three();
    const { server, aoi, umi } = found;
    server.tamper = await swapped(found);
    const second = await aoi.another();
    expect(textOf(second, umi)).toContain('確かめたときの名前：うみ');
  });

  it('相手の控えを隠されても、保管庫の控えの名前が残る', async () => {
    const found = await three();
    const { server, aoi, umi } = found;
    server.tamper = await swapped(found);
    server.contacts.clear();
    const second = await aoi.another();
    expect(memberOf(second, umi)).toMatchObject({ confirmedName: 'うみ', confirmedAt: null });
    expect(textOf(second, umi)).toContain('確かめたときの名前：うみ');
  });

  it.each(['rotate', 'raise', 'allow-agents'] as const)(
    '名前をまだ知らない端末では、%s を送る前に止まり、名前を出してから、もう一度押すとできる',
    async (kind) => {
      const server = new FakeHouseholdServer();
      const aoi = await Tab.signUp(server, 'aoi@example.com');
      await aoi.change({ kind: 'create', name: 'みどり家', memberName: 'あおい' });
      const { session } = aoi.browser.server;
      const second = await aoi.another();
      const sora = await Tab.signUp(server, 'sora@example.com');
      const umi = await Tab.signUp(server, 'umi@example.com');
      await second.refresh();
      await admit(second, sora, 'そら', 'view');
      await admit(second, umi, 'うみ', 'view');
      const { id } = second.household;
      server.tamper = await swapped({ aoi, sora, umi, id });
      aoi.browser.server.session = session;
      await aoi.refresh();
      expect(memberOf(aoi, umi)).toMatchObject({ name: 'そら', confirmedName: null });
      const press = () =>
        kind === 'rotate'
          ? rotate(aoi, [sora], [umi])
          : kind === 'raise'
            ? aoi.change({ kind, household: id, member: umi.accountId })
            : aoi.change({ kind, household: id, target: { member: umi.accountId } });
      const sent = () =>
        [...server.sent('remove'), ...server.sent('changeRole'), ...server.sent('setAgents')]
          .length;
      await press();
      expect(sent()).toBe(0);
      expect(aoi.households.state().problem).toBe('household-changed');
      expect(textOf(aoi, umi)).toContain('確かめたときの名前：うみ');
      await press();
      expect(aoi.households.state()).toMatchObject({ problem: null, done: { kind } });
      expect(sent()).toBe(1);
    },
  );

  it('招いた人の名前は、入れ替えられた名札ではなく、招待で見たものを覚える', async () => {
    const found = await three();
    const { server, aoi, sora, umi, id } = found;
    const vault = umi.keysOf(id)?.vault ?? expect.fail('鍵がない');
    const content = await sealName(vault, 'household-member', aoi.accountId, 9, 'うみ');
    server.tamper = (home) => ({
      ...home,
      members: home.members.map((it) =>
        it.accountId === aoi.accountId
          ? { ...it, name: { keyVersion: 1, version: 9, content } }
          : it,
      ),
    });
    await sora.refresh();
    await sora.change({ kind: 'open' });
    expect(sora.keysOf(id)?.contacts?.people).toMatchObject([{ name: 'あおい' }]);
    expect(textOf(sora, aoi)).toContain('確かめたときの名前：あおい');
  });
});

describe('確かめたときの名前', () => {
  it('本人が名前を変えても断らず、並べて出す', async () => {
    const { aoi, sora, umi, id } = await three();
    expect(await sora.households.rename(id, 'household-member', 'そらまめ')).toBeNull();
    await aoi.refresh();
    expect(textOf(aoi, sora)).toBe('確かめたときの名前：そら');
    await rotate(aoi, [sora], [umi]);
    expect(memberOf(aoi, sora).name).toBe('そらまめ');
  });

  it('同じ名前の人が 2 人いれば、確かめた日時を添える', async () => {
    const { server, aoi, sora } = await three();
    server.time += 60_000;
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'そら');
    expect(textOf(aoi, kai)).toMatch(/^確かめたときの名前：そら（.+に確かめました）$/);
    expect(textOf(aoi, sora)).not.toBe(textOf(aoi, kai));
  });

  it('譲ると、確かめたときの名前も伝わる。相手の控えには入れない', async () => {
    const found = await three();
    const { server, aoi, sora, umi, id } = found;
    await handOver(aoi, umi);
    expect(aoi.households.state()).toMatchObject({ problem: null, done: { kind: 'hand-over' } });
    const vault = aoi.keysOf(id)?.vault ?? expect.fail('鍵がない');
    const content = await sealName(vault, 'household-member', sora.accountId, 9, 'あおい');
    server.tamper = (home) => ({
      ...home,
      members: home.members.map((it) =>
        it.accountId === sora.accountId
          ? { ...it, name: { keyVersion: 1, version: 9, content } }
          : it,
      ),
    });
    await umi.refresh();
    expect(memberOf(umi, sora)).toMatchObject({ confirmedName: 'そら', confirmedAt: null });
    await umi.change({ kind: 'open' });
    expect(textOf(umi, sora)).toBe('確かめたときの名前：そら');
    expect(umi.keysOf(id)?.contacts?.people.map(({ account }) => account)).not.toContain(
      sora.accountId,
    );
    expect((await umi.another()).household.members).toContainEqual(
      expect.objectContaining({ accountId: sora.accountId, confirmedName: 'そら' }),
    );
  });

  it('抜けた人は、消えた人に数えない。断られた名前の招待も同じ', async () => {
    const { aoi, sora, umi, id } = await three();
    await umi.households.quit(id);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ missing: [], left: [{ name: 'うみ' }] });
    await rotate(aoi, [sora]);
    await aoi.change({
      ...{ kind: 'invite-by-name', household: id, member: umi.accountId, role: 'view' },
    });
    expect(aoi.households.state().problem).toBeNull();
    await umi.households.decline(id);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ missing: [], invited: [] });
    expect((await aoi.another()).household.missing).toEqual([]);
  });

  it('名前で招いて入った人が消えたら、鍵を開き直した後も分かる', async () => {
    const { server, aoi, umi } = await three();
    // 次に鍵を開いたときに、招いた人を覚える
    await umi.change({ kind: 'open' });
    await aoi.change({ kind: 'create', name: 'キャンプ', memberName: 'あおい' });
    await aoi.refresh();
    const { id: household } = aoi.named('キャンプ');
    await aoi.change({
      ...{ kind: 'invite-by-name', household, member: umi.accountId, role: 'view' },
    });
    await umi.refresh();
    await umi.change({ kind: 'open-invite', household });
    await umi.households.accept('うみ');
    await umi.idle();
    await aoi.refresh();
    expect(aoi.named('キャンプ')).toMatchObject({ missing: [], members: [{}, { name: 'うみ' }] });
    server.tamper = (home) => ({
      ...home,
      members: home.members.filter((it) => it.accountId !== umi.accountId),
    });
    await aoi.refresh();
    expect(aoi.named('キャンプ').missing).toMatchObject([{ name: 'うみ' }]);
    await aoi.change({ kind: 'open' });
    await aoi.refresh();
    expect(aoi.named('キャンプ').missing).toMatchObject([{ name: 'うみ' }]);
  });
});

describe('戻った控えと、譲ったときの版', () => {
  it('オーナーは、下限が上がっていても、「確かめ直しが要る」印がなければ、古い控えを開かない', async () => {
    const { server, aoi, sora, umi, home } = await three();
    const before = structuredClone(home);
    await rotate(aoi, [umi], [sora]);
    const old = before.members.find((it) => it.accountId === aoi.accountId)?.notes;
    if (!old) throw new Error('控えがない');
    for (const managerId of [aoi.accountId, null]) {
      server.tamper = (it) => ({
        ...it,
        ...{ managerId, versionFloor: 9000, notes: { ...old, term: 0 } },
      });
      const sent = server.sent('rewrap').length;
      await aoi.change({ kind: 'open' });
      // 外した人のいる控えを、新しい版で書き直しもしない
      expect(server.sent('rewrap')).toHaveLength(sent);
      expect(aoi.stored?.members).toEqual([umi.accountId]);
    }
    server.tamper = (it) => ({ ...it, versionFloor: 9000, notes: old });
    await aoi.change({ kind: 'open' });
    expect(aoi.households.state().problem).toBe('key-went-back');
  });

  it('戻した後に譲り受けても、戻った控えのまま止まらない。いまの代の控えを見た後は、もう戻らない', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    const before = structuredClone(home);
    // 包み直して、控えの版が進んだ後に、その前へ戻した
    await umi.change({ kind: 'open' });
    server.restore(home, before, 2);
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBeNull();
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    await handOver(aoi, umi);
    await umi.refresh();
    const old = home.members.find((it) => it.accountId === umi.accountId)?.notes;
    if (!old) throw new Error('控えがない');
    await rotate(umi, [aoi], [sora]);
    expect(umi.households.state()).toMatchObject({ problem: null, done: { kind: 'rotate' } });
    expect(umi.keysOf(id)?.members).toEqual([aoi.accountId]);

    server.tamper = (it) => ({ ...it, versionFloor: 9000, notes: { ...old, term: 0 } });
    await umi.change({ kind: 'open' });
    expect(umi.households.state().problem).toBe('key-went-back');
    expect(umi.keysOf(id)?.members).toEqual([aoi.accountId]);
  });

  it('譲ったときの版が、いまの版より大きい伝言は受け取らない', async () => {
    const { server, aoi, sora, umi, id } = await three();
    const { exchange } = aoi.keysOf(id) ?? expect.fail('鍵がない');
    const keyOf = (tab: Tab) => tab.keysOf(id)?.exchange.publicKey ?? expect.fail('鍵がない');
    const manager = { account: umi.accountId, publicKey: keyOf(umi) };
    const context = { vault: id, recipient: sora.accountId, term: 2, keyVersion: 500 };
    const key = await handoverKeyFor(exchange, keyOf(sora));
    const content = await sealHandover(key, context, manager, [manager]);
    server.tamper = (it) => ({
      ...it,
      ...{ managerId: umi.accountId, term: 2 },
      handoverMessages: [
        { term: 2, managerId: aoi.accountId, keyVersion: 500, content, takeover: null },
      ],
    });
    await sora.refresh();
    expect(sora.household.keys).toBe('owner-changed');
    expect(sora.keysOf(id)?.manager).toMatchObject({ account: aoi.accountId, term: 1 });
  });

  it('譲った後に何度も鍵を替えても、遅れて受け取った端末が開ける', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await handOver(aoi, umi);
    for (const needsNewKey of [true, true, true]) {
      Object.assign(server.homes[0] ?? {}, { needsNewKey });
      await umi.refresh();
      await rotate(umi, [aoi, sora]);
      expect(umi.households.state().problem).toBeNull();
    }
    await sora.refresh();
    expect(sora.household.keys).toBe('open');
    expect(sora.keysOf(id)).toMatchObject({
      manager: { account: umi.accountId },
      vault: { keyVersion: 4 },
    });
  });
});
