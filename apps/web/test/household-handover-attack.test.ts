// オーナーを譲る端末を壊しにいく。docs/stage-5.md の「オーナーを譲る」「D1 を前の時点に戻したとき」。名前は架空のもの
import type { MemberRole } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import type { StoredHousehold } from '../src/contexts/household/application/ports.ts';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const HOME = 'みどり家';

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

/** オーナーのあおいと、そら・うみ・かい */
async function four() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  const umi = await Tab.signUp(server, 'umi@example.com');
  const kai = await Tab.signUp(server, 'kai@example.com');
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  await admit(aoi, kai, 'かい');
  await aoi.refresh();
  const { id } = aoi.household;
  const home = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
  return { server, aoi, sora, umi, kai, id, home };
}

async function handOver(owner: Tab, heir: Tab) {
  await owner.refresh();
  const { id: household } = owner.household;
  expect(await owner.households.askHandover(household, heir.accountId)).toBeNull();
  await heir.refresh();
  const request = heir.household.handover?.id ?? expect.fail('頼みが届いていない');
  await heir.change({ kind: 'take-over', household, request });
  await owner.refresh();
  await owner.change({ kind: 'hand-over', household, member: heir.accountId, request });
  expect(owner.households.state()).toMatchObject({ problem: null, done: { kind: 'hand-over' } });
}

const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

/** 同じ端末の、もう 1 つのタブ */
async function secondTab(tab: Tab) {
  const other = new Tab(tab.server, tab.browser, tab.email);
  other.recoveryKey = tab.recoveryKey;
  await other.identity.start();
  await other.idle();
  return other;
}

type Message = StoredHousehold['handoverMessages'][number];
const messagesOf = (home: Home, to: Tab): Message[] =>
  home.handoverMessages
    .filter(({ accountId }) => accountId === to.accountId)
    .map(({ term, managerId, keyVersion, content, takeover }) => ({
      ...{ term, managerId, keyVersion, content, takeover },
    }));

/** 何も進んでいないことを見る。前のオーナーと版 1 の鍵のまま */
function expectUnmoved(tab: Tab, id: string, owner: Tab) {
  expect(tab.keysOf(id)).toMatchObject({
    manager: { account: owner.accountId, term: 1 },
    vault: { keyVersion: 1 },
  });
  expect(tab.keysOf(id)?.former).toBeUndefined();
}

describe('2 回の交代の、伝言をいじる', () => {
  /** かいが受け取らないうちに、あおい → そら → うみ と替わる */
  async function twice() {
    const found = await four();
    const { aoi, sora, umi, kai, home } = found;
    await handOver(aoi, sora);
    await handOver(sora, umi);
    const [first, second] = messagesOf(home, kai);
    if (!first || !second) throw new Error('伝言がない');
    return { ...found, first, second };
  }

  type Forge = (first: Message, second: Message) => readonly Message[];
  it.each<[string, Forge]>([
    ['1 つ目を隠す', (_, second) => [second]],
    ['2 つ目を隠す', (first) => [first]],
    [
      '代を入れ替える',
      (first, second) => [
        { ...first, term: second.term },
        { ...second, term: first.term },
      ],
    ],
    [
      '中身を入れ替える',
      (first, second) => [
        { ...first, content: second.content },
        { ...second, content: first.content },
      ],
    ],
    ['1 つ目を、2 つ目の代にも使う', (first) => [first, { ...first, term: 3 }]],
  ])('%sと、どのオーナーも覚えない', async (_, forge) => {
    const { server, aoi, kai, id, first, second } = await twice();
    server.tamper = (home) => ({ ...home, handoverMessages: forge(first, second) });
    await kai.refresh();
    expect(kai.household.keys).toBe('owner-changed');
    expectUnmoved(kai, id, aoi);
    // 鍵を開いても、控えから始めるので同じ
    await kai.change({ kind: 'open' });
    expectUnmoved(kai, id, aoi);
  });

  it('並びが逆でも、代の順にたどる', async () => {
    const { server, umi, kai, id, first, second } = await twice();
    server.tamper = (home) => ({ ...home, handoverMessages: [second, first] });
    await kai.refresh();
    expect(kai.household.keys).toBe('open');
    expect(kai.keysOf(id)?.manager).toMatchObject({ account: umi.accountId, term: 3 });
  });

  it('同じ人たちの、別の保管庫の伝言は使えない', async () => {
    const { server, aoi, sora, id } = await four();
    await aoi.change({ kind: 'create', name: 'しろ家', memberName: 'あおい' });
    const second = aoi.named('しろ家').id;
    const secret = await aoi.invite('edit', second);
    aoi.households.dismiss();
    await sora.join(secret, 'そら');
    await aoi.refresh();
    await aoi.review(aoi.named('しろ家'));
    await aoi.households.approve();
    await aoi.idle();
    await handOver(aoi, sora);
    const taken = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
    const messages = messagesOf(taken, sora);
    server.tamper = (home) =>
      home.id === second
        ? { ...home, managerId: sora.accountId, term: 2, handoverMessages: messages }
        : home;
    await sora.refresh();
    expect(sora.named('しろ家').keys).toBe('owner-changed');
    expect(sora.keysOf(second)?.manager).toMatchObject({ account: aoi.accountId, term: 1 });
    expect(sora.named(HOME).keys).toBe('open');
  });
});

describe('替わった後の出入り', () => {
  it('前のオーナーが抜けて、招き直されて戻っても、同じ端末で開ける', async () => {
    const { aoi, sora, umi, id } = await four();
    await handOver(aoi, sora);
    await aoi.refresh();
    expect(await aoi.households.quit(id)).toBeNull();
    await aoi.idle();
    // 送っていない変更はないので、製品のほうが、抜けた保管庫の鍵を消す
    await aoi.identity.dropHouseholds(aoi.accountId, [id]);
    await sora.refresh();
    await admit(sora, aoi, 'あおい');
    expect(aoi.household).toMatchObject({ keys: 'open', name: HOME, role: 'edit' });
    expect(aoi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    // 戻った後に、また譲り受けられる
    await handOver(sora, aoi);
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: aoi.accountId, term: 3 });
  });

  it('同じ端末の 2 つのタブは、どちらも新しいオーナーを覚え、前のオーナーに戻らない', async () => {
    const { server, aoi, sora, umi, id } = await four();
    const second = await secondTab(umi);
    await handOver(aoi, sora);
    await umi.refresh();
    await second.idle();
    expect(second.household.keys).toBe('open');
    await second.refresh();
    expect(second.household.keys).toBe('open');
    expect(second.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    server.tamper = (home) => ({ ...home, managerId: aoi.accountId, term: 1 });
    await second.refresh();
    expect(second.household.keys).toBe('went-back');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });
});

describe('下限だけを上げた嘘', () => {
  it('オーナーがそのままなら、何も聞かず、何も替わらない', async () => {
    const { server, aoi, sora, umi, id } = await four();
    await handOver(aoi, sora);
    await umi.refresh();
    server.tamper = (home) => ({ ...home, versionFloor: 9000 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', returned: null });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });

  it('前のオーナーだと言われても、押すまで受け取らない。押してしまっても、本物に戻れば追いつく', async () => {
    const { server, aoi, sora, umi, id } = await four();
    await handOver(aoi, sora);
    await umi.refresh();
    server.tamper = (home) => ({ ...home, managerId: aoi.accountId, term: 1, versionFloor: 9000 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'owner-returned', paused: true });
    await umi.change({ kind: 'open' });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await umi.idle();
    server.tamper = null;
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });

  it.each<[string, (umi: Tab, aoi: Tab) => Partial<StoredHousehold>, string]>([
    ['前のオーナーを、違う代で', (_, aoi) => ({ managerId: aoi.accountId, term: 0 }), 'went-back'],
    ['オーナーだったことのない人を', (umi) => ({ managerId: umi.accountId, term: 1 }), 'went-back'],
  ])('%s出されても、聞かずに止める', async (_, change, keys) => {
    const { server, aoi, sora, umi, id } = await four();
    await handOver(aoi, sora);
    await umi.refresh();
    server.tamper = (home) => ({ ...home, ...change(umi, aoi), versionFloor: 9000 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys, returned: null });
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBe('household-changed');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });
});

describe('譲る前の時点に戻した後の、端末ごと・タブごとの確かめ', () => {
  /** 譲って全員が受け取り、戻して、前のオーナーが確かめ直した */
  async function restored(prepare: (made: Awaited<ReturnType<typeof four>>) => Promise<void>) {
    const made = await four();
    const { server, aoi, sora, umi, kai, home } = made;
    await sora.change({ kind: 'open' });
    const before: Home = structuredClone(home);
    await handOver(aoi, sora);
    await sora.invite();
    for (const tab of [aoi, sora, umi, kai]) await tab.refresh();
    await prepare(made);
    server.restore(home, before, 2);
    return made;
  }
  const confirm = async ({ aoi, sora, umi, kai }: Awaited<ReturnType<typeof four>>) => {
    await aoi.refresh();
    await rotate(aoi, [sora, umi, kai]);
    expect(aoi.households.state().problem).toBeNull();
  };

  it('1 つの端末で押しても、同じ人のほかの端末は、また聞く', async () => {
    let second: Tab | undefined;
    const made = await restored(async ({ umi }) => {
      second = await umi.another();
    });
    const { aoi, umi, id } = made;
    if (!second) throw new Error('端末がない');
    await confirm(made);
    // 端末を足すと、前のログインは切れるので、使うたびに入り直す
    await second.refresh();
    expect(second.household.keys).toBe('owner-returned');
    expect(await second.households.trustReturned(id, aoi.accountId)).toBeNull();
    await second.idle();
    expect(second.household.keys).toBe('open');
    expect(umi.keysOf(id)?.manager.account).not.toBe(aoi.accountId);
  });

  it('同じ端末の 2 つのタブは、片方で押すと、もう片方も続ける。2 回押しても壊れない', async () => {
    let second: Tab | undefined;
    const made = await restored(async ({ umi }) => {
      second = await secondTab(umi);
    });
    const { aoi, umi, id } = made;
    if (!second) throw new Error('タブがない');
    await confirm(made);
    await umi.refresh();
    await second.refresh();
    expect(umi.household.keys).toBe('owner-returned');
    expect(second.household.keys).toBe('owner-returned');
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await umi.idle();
    await second.idle();
    expect(second.household).toMatchObject({ keys: 'open', returned: null, paused: false });
    await second.households.trustReturned(id, aoi.accountId);
    await second.idle();
    expect(second.household.keys).toBe('open');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 2001, previous: [{ keyVersion: 1 }] },
    });
  });

  it('戻して確かめ直したオーナーの、譲ったのを見たほかの端末は、1 度確かめると戻る', async () => {
    let second: Tab | undefined;
    let sessionOfSecond: Tab['browser']['server']['session'] = null;
    const made = await restored(async ({ aoi }) => {
      const { session } = aoi.browser.server;
      second = await aoi.another();
      sessionOfSecond = aoi.browser.server.session;
      // 端末を足すと、前のログインは切れるので、戻しておく
      aoi.browser.server.session = session;
      expect(second.keysOf(aoi.household.id)?.manager.account).not.toBe(aoi.accountId);
    });
    const { id } = made;
    const first = made.aoi;
    if (!second) throw new Error('端末がない');
    // 戻る前の版を見ている方の端末が、確かめ直す
    await confirm(made);
    first.browser.server.session = sessionOfSecond;
    await second.refresh();
    expect(second.household).toMatchObject({
      ...{ keys: 'owner-returned', returned: { accountId: first.accountId } },
    });
    expect(await second.households.trustReturned(id, first.accountId)).toBeNull();
    await second.change({ kind: 'open' });
    expect(second.household).toMatchObject({ keys: 'open', role: 'manager', returned: null });
    expect(second.keysOf(id)).toMatchObject({
      manager: { account: first.accountId, term: 1 },
      vault: { keyVersion: 2001, previous: [{ keyVersion: 1 }] },
    });
  });

  it('戻して確かめ、また譲った後に、もう一度戻しても、また聞く', async () => {
    const made = await restored(() => Promise.resolve());
    const { server, aoi, sora, umi, id, home } = made;
    await confirm(made);
    await umi.refresh();
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await umi.idle();
    await sora.refresh();
    expect(await sora.households.trustReturned(id, aoi.accountId)).toBeNull();
    await sora.idle();
    const before: Home = structuredClone(home);
    await handOver(aoi, sora);
    await umi.refresh();
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2001 });
    server.restore(home, before, 3);
    await umi.refresh();
    expect(umi.household.keys).toBe('checking');
    await aoi.refresh();
    await rotate(aoi, [sora, umi, made.kai]);
    expect(aoi.households.state().problem).toBeNull();
    await umi.refresh();
    expect(umi.household).toMatchObject({
      keys: 'owner-returned',
      returned: { accountId: aoi.accountId },
    });
    expect(umi.keysOf(id)?.vault?.keyVersion).toBe(2001);
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await umi.idle();
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 3001, previous: [{ keyVersion: 2001 }, { keyVersion: 1 }] },
    });
  });
});

describe('2 回譲って元に戻った後の、下限', () => {
  it('前にオーナーだったことのある人が、いまのオーナーとして譲ったのは、聞かずに追う', async () => {
    const { server, aoi, sora, umi, id } = await four();
    await handOver(aoi, sora);
    await handOver(sora, aoi);
    await umi.refresh();
    await handOver(aoi, sora);
    // オーナーの替わらない時点に戻したことがあると、下限が残る
    server.tamper = (home) => ({ ...home, versionFloor: 9000 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', returned: null });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 4 });
  });
});
