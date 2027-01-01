// オーナーを譲る (docs/stage-5.md の「オーナーを譲る」「D1 を前の時点に戻したとき」)。名前は架空のもの
import {
  generateVaultKey,
  handoverKeyFor,
  memberKeyFor,
  sealHandover,
  wrapSecret,
} from '@torisetsu/crypto';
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

/** オーナーのあおいと、そらとうみの 3 人 */
async function three() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  const umi = await Tab.signUp(server, 'umi@example.com');
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  await aoi.refresh();
  const { id } = aoi.household;
  const home = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
  return { server, aoi, sora, umi, id, home };
}

const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

/** 頼んで、引き受けてもらうまで */
async function agree(owner: Tab, heir: Tab): Promise<string> {
  await owner.refresh();
  expect(await owner.households.askHandover(owner.household.id, heir.accountId)).toBeNull();
  await heir.refresh();
  const request = heir.household.handover?.id ?? expect.fail('頼みが届いていない');
  await heir.change({ kind: 'take-over', household: heir.household.id, request });
  expect(heir.households.state()).toMatchObject({ problem: null, done: { kind: 'take-over' } });
  await owner.refresh();
  return request;
}

async function handOver(owner: Tab, heir: Tab) {
  const request = await agree(owner, heir);
  const { id: household } = owner.household;
  await owner.change({ kind: 'hand-over', household, member: heir.accountId, request });
  expect(owner.households.state()).toMatchObject({ problem: null, done: { kind: 'hand-over' } });
}

const rolesOf = (tab: Tab) => tab.household.members.map(({ name, role }) => [name, role]);
const flip = (bytes: Uint8Array<ArrayBuffer>, at = 30) =>
  bytes.map((byte, index) => (index === at ? byte ^ 1 : byte));

describe('譲る', () => {
  it('頼む・引き受ける・替えるの 3 つで替わり、ほかの人は聞かれずに受け取る', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    const request = await agree(aoi, sora);
    // 引き受けただけでは、伝言は 1 つもない
    expect(home).toMatchObject({ managerId: aoi.accountId, handoverMessages: [] });
    expect(aoi.household.handover).toMatchObject({ name: 'そら', isAccepted: true });
    await umi.refresh();
    expect(umi.household.handover).toBeNull();
    server.time += 1;
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state()).toMatchObject({
      problem: null,
      done: { kind: 'hand-over', people: ['そら'] },
    });
    for (const tab of [aoi, sora, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'open', name: HOME, handover: null });
      expect(rolesOf(tab)).toEqual([
        ['あおい', 'edit'],
        ['そら', 'manager'],
        ['うみ', 'edit'],
      ]);
      expect(tab.household.members.every(({ confirmed }) => confirmed === 'yes')).toBe(true);
      expect(tab.keysOf(id)).toMatchObject({
        manager: { account: sora.accountId, term: 2 },
        former: [{ account: aoi.accountId, term: 1, lastKeyVersion: 1 }],
      });
    }
    expect(await umi.notices()).toMatchObject([
      { kind: 'handed-over', name: 'そら', isSelf: false },
      {},
      {},
    ]);
    expect(JSON.stringify(server.sent('completeHandover'))).not.toContain('そら');
  });

  it('新しいオーナーは、招いて認め、外せる。前のオーナーは、どちらもできない', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    await handOver(aoi, sora);
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(sora, kai, 'かい');
    expect(kai.household).toMatchObject({ keys: 'open', name: HOME });
    // はじめて鍵を開いたときに、自分の控えと名簿にする
    expect(home.roster).toMatchObject({ term: 2 });
    expect(home.members[1]).toMatchObject({ keyWrap: { kind: 'shared' }, notes: { term: 2 } });
    await umi.refresh();
    expect(umi.household.members.every(({ confirmed }) => confirmed === 'yes')).toBe(true);

    await sora.refresh();
    await rotate(sora, [umi, kai], [aoi]);
    expect(sora.households.state().problem).toBeNull();
    for (const tab of [umi, kai]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'open' });
      expect(tab.keysOf(id)?.vault?.keyVersion).toBe(2);
    }
    await aoi.refresh();
    expect(aoi.households.state().departed).toMatchObject([{ id, reason: 'removed' }]);
  });

  it('替わった後、前のオーナーの画面からの操作は断られる', async () => {
    const { aoi, sora, umi, id } = await three();
    await handOver(aoi, sora);
    await aoi.change({ kind: 'invite', household: id, role: 'edit' });
    expect(aoi.households.state().problem).toBe('not-allowed');
    await rotate(aoi, [sora], [umi]);
    expect(aoi.households.state().problem).toBe('not-allowed');
    expect(await aoi.households.askHandover(id, umi.accountId)).toBe('not-allowed');
  });

  it('断ると、頼みは消え、伝言は 1 つもできていない', async () => {
    const { server, aoi, sora, id, home } = await three();
    const request = await agree(aoi, sora);
    expect(await sora.households.cancelHandover(id, request)).toBeNull();
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().problem).toBe('not-found');
    expect(server.sent('completeHandover')).toEqual([]);
    expect(home).toMatchObject({ managerId: aoi.accountId, handoverMessages: [] });
  });

  it('断る前に替わっていたら、断れたように見せない', async () => {
    const { aoi, sora, id } = await three();
    const request = await agree(aoi, sora);
    await sora.refresh();
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(await sora.households.cancelHandover(id, request)).toBe('handed-over');
    expect(sora.households.state().problem).toBe('handed-over');
    expect(sora.household.role).toBe('manager');
  });

  it('画面で見せた人や頼みと違えば、替えない', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    const request = await agree(aoi, sora);
    // サーバーが、引き受けた人をすり替える
    server.tamper = (it) => ({
      ...it,
      handover: it.handover && { ...it.handover, accountId: umi.accountId },
    });
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().problem).toBe('not-found');
    server.tamper = null;
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request: 'x' });
    expect(aoi.households.state().problem).toBe('not-found');
    expect(home.handoverMessages).toEqual([]);
  });

  it('引き受けていない人には、替えられない', async () => {
    const { server, aoi, sora, id } = await three();
    await aoi.households.askHandover(id, sora.accountId);
    const request = aoi.household.handover?.id ?? '';
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().problem).toBe('not-found');
    expect(server.sent('completeHandover')).toEqual([]);
  });

  it('替える途中で、相手が抜けるか外れたら、だれにも替わらない', async () => {
    const { aoi, sora, umi, id, home } = await three();
    const request = await agree(aoi, sora);
    await sora.households.quit(id);
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().problem).toBe('not-found');
    expect(home).toMatchObject({ managerId: aoi.accountId, handover: null, handoverMessages: [] });
    const second = await agree(aoi, umi);
    await rotate(aoi, [], [umi]);
    await aoi.change({ kind: 'hand-over', household: id, member: umi.accountId, request: second });
    expect(aoi.households.state().problem).toBe('not-found');
    expect(home).toMatchObject({ managerId: aoi.accountId, handoverMessages: [] });
  });

  it('サーバーが知らない人を混ぜたら、伝言を作らない', async () => {
    const { server, aoi, sora, id } = await three();
    const request = await agree(aoi, sora);
    server.tamper = (it) => {
      const [first] = it.members;
      if (!first) return it;
      return { ...it, members: [...it.members, { ...first, accountId: crypto.randomUUID() }] };
    };
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().problem).toBe('member-unverified');
    expect(server.sent('completeHandover')).toEqual([]);
  });

  it('応答だけが届かなければ、同じ内容を送り直して確かめる', async () => {
    const { server, aoi, sora, id, home } = await three();
    const request = await agree(aoi, sora);
    server.lose('completeHandover');
    await aoi.change({ kind: 'hand-over', household: id, member: sora.accountId, request });
    expect(aoi.households.state().sending).toMatchObject({ kind: 'hand-over', step: 'unknown' });
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.households.state()).toMatchObject({ sending: null, done: { kind: 'hand-over' } });
    const [first, again] = server.sent('completeHandover');
    expect(again).toEqual(first);
    expect(home.handoverMessages).toHaveLength(3);
    expect(aoi.household).toMatchObject({ keys: 'open', role: 'edit' });
  });

  it('頼んだ応答だけが届かなくても、頼めていれば失敗に見せない', async () => {
    const { server, aoi, sora, id } = await three();
    server.lose('askHandover');
    expect(await aoi.households.askHandover(id, sora.accountId)).toBeNull();
    expect(aoi.household.handover).toMatchObject({ name: 'そら', isAccepted: false });
  });

  it('つながらない間に 2 回替わり、鍵も入れ替わっても、順にたどって受け取る', async () => {
    const { aoi, sora, umi, id } = await three();
    await handOver(aoi, sora);
    await rotate(sora, [aoi, umi]);
    // 印がなければ入れ替えられないので、版は変わらない
    const kai = await Tab.signUp(aoi.server, 'kai@example.com');
    await admit(sora, kai, 'かい');
    await rotate(sora, [aoi, umi], [kai]);
    await handOver(sora, aoi);
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', name: HOME });
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 3 },
      former: [
        { account: aoi.accountId, term: 1, lastKeyVersion: 1 },
        { account: sora.accountId, term: 2, lastKeyVersion: 2 },
      ],
      vault: { keyVersion: 2, previous: [{ keyVersion: 1 }] },
    });
    // 何も覚えていない端末も、控えからたどる
    const second = await umi.another();
    expect(second.household.keys).toBe('open');
    expect(second.keysOf(id)?.manager).toMatchObject({ account: aoi.accountId, term: 3 });
  });

  it('譲り受けてすぐ、控えを作る前でも、別の人に譲れる', async () => {
    const { aoi, sora, umi, id, home } = await three();
    await handOver(aoi, sora);
    await handOver(sora, umi);
    expect(home).toMatchObject({ managerId: umi.accountId, term: 3 });
    for (const tab of [aoi, sora, umi]) {
      await tab.refresh();
      expect(tab.household.keys).toBe('open');
      expect(tab.keysOf(id)?.manager).toMatchObject({ account: umi.accountId, term: 3 });
    }
  });

  it('譲る伝言で知った人を、相手の控えに入れない', async () => {
    const { aoi, sora, umi } = await three();
    // リンクで確かめた人は、鍵を開いたときに入る
    await sora.change({ kind: 'open' });
    await handOver(aoi, sora);
    await sora.invite();
    await umi.refresh();
    await umi.change({ kind: 'open' });
    const knownBy = (tab: Tab) => {
      const { list } = tab.households.state();
      return typeof list === 'object' ? list.people.map(({ name }) => name) : null;
    };
    expect(knownBy(sora)).toEqual(['あおい']);
    expect(knownBy(umi)).toEqual([]);
  });
});

describe('サーバーが、嘘の交代を伝える', () => {
  type Tamper = (home: StoredHousehold, umi: Tab, aoi: Tab) => StoredHousehold;
  const withMessage = (
    home: StoredHousehold,
    change: (message: StoredHousehold['handoverMessages'][number]) => object,
  ) => ({
    ...home,
    handoverMessages: home.handoverMessages.map((it) => ({ ...it, ...change(it) })),
  });
  it.each<[string, Tamper]>([
    ['伝言の中身', (home) => withMessage(home, ({ content }) => ({ content: flip(content) }))],
    ['伝言の代', (home) => ({ ...withMessage(home, () => ({ term: 3 })), term: 3 })],
    ['伝言の鍵の版', (home) => withMessage(home, () => ({ keyVersion: 2 }))],
    ['オーナー', (home, umi) => ({ ...home, managerId: umi.accountId })],
    ['オーナーの代', (home) => ({ ...home, term: 3 })],
    ['伝言を隠す', (home) => ({ ...home, handoverMessages: [] })],
  ])('%sを替えると、新しいオーナーを覚えず、新しい鍵を受け取らない', async (_, tamper) => {
    const { server, aoi, sora, umi, id } = await three();
    await handOver(aoi, sora);
    server.tamper = (home) => tamper(home, umi, aoi);
    await umi.refresh();
    expect(umi.household.keys).toBe('owner-changed');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: aoi.accountId, term: 1 });
    expect(umi.keysOf(id)?.former).toBeUndefined();
    // 本物に戻れば、続けられる
    server.tamper = null;
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });

  it('ほかの人あての伝言は使えない', async () => {
    const { server, aoi, sora, umi, home } = await three();
    await handOver(aoi, sora);
    const others = home.handoverMessages.find(({ accountId }) => accountId === aoi.accountId);
    server.tamper = (it) => ({ ...it, handoverMessages: others ? [others] : [] });
    await umi.refresh();
    expect(umi.household.keys).toBe('owner-changed');
  });

  it('替わった後に、前のオーナーのままだと言われても、戻らない', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await handOver(aoi, sora);
    await umi.refresh();
    server.tamper = (home) => ({ ...home, managerId: aoi.accountId, term: 1 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'went-back', returned: null });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });

  it('同じ代の、別の人には替えない', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await handOver(aoi, sora);
    await umi.refresh();
    server.tamper = (home) => ({ ...home, managerId: aoi.accountId });
    await umi.refresh();
    expect(umi.household.keys).toBe('owner-changed');
    await umi.change({ kind: 'open' });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
  });
});

describe('前のオーナーが、サーバーと組む', () => {
  /** 受け取った交代を隠し、前のオーナーの作った、代 3 の伝言と版 2 の鍵を見せる */
  async function forged(found: Awaited<ReturnType<typeof three>>) {
    const { server, aoi, umi, id, home } = found;
    const { exchange } = aoi.keysOf(id) ?? expect.fail('鍵がない');
    const to = umi.keysOf(id)?.exchange.publicKey ?? expect.fail('鍵がない');
    const me = { account: aoi.accountId, publicKey: exchange.publicKey };
    const content = await sealHandover(
      await handoverKeyFor(exchange, to),
      { vault: id, recipient: umi.accountId, term: 3, keyVersion: 1 },
      me,
      [me],
    );
    const wrap = await wrapSecret(
      await memberKeyFor(exchange, to),
      { account: umi.accountId, target: id, version: 2 },
      generateVaultKey(),
    );
    server.replaceKey(home, new Map([[umi.accountId, { kind: 'member', wrap }]]));
    server.tamper = (it) => ({
      ...it,
      ...{ managerId: aoi.accountId, term: 3 },
      handoverMessages: [
        { term: 3, managerId: aoi.accountId, keyVersion: 1, content, takeover: null },
      ],
    });
  }

  it('控えを書き直す前に鍵を開いても、端末に覚えたオーナーからたどる', async () => {
    const found = await three();
    const { aoi, sora, umi, id } = found;
    await handOver(aoi, sora);
    await umi.refresh();
    await forged(found);
    await umi.refresh();
    expect(umi.household.keys).toBe('owner-changed');
    await umi.change({ kind: 'open' });
    expect(umi.household.keys).toBe('owner-changed');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: sora.accountId, term: 2 },
      vault: { keyVersion: 1 },
    });
  });

  it('交代を受け取っていないもう 1 つのタブも、前のオーナーの鍵を端末に置かない', async () => {
    const found = await three();
    const { server, aoi, sora, umi, id, home } = found;
    const second = new Tab(server, umi.browser, umi.email);
    await second.identity.start();
    await second.idle();
    await handOver(aoi, sora);
    await umi.refresh();
    await forged(found);
    server.tamper = (it) => ({
      ...it,
      ...{ managerId: aoi.accountId, term: 1, handoverMessages: [] },
    });
    await second.refresh();
    await second.idle();
    expect(home.keyVersion).toBe(2);
    expect(second.household.keys).not.toBe('open');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: sora.accountId },
      vault: { keyVersion: 1 },
    });
  });

  /** 控えも書き直した端末に、古い控えを出し、下限を上げて「前に戻した」と偽る */
  async function pretended(
    { server, aoi, id, home }: Awaited<ReturnType<typeof three>>,
    old: Home,
    victim: Tab,
    { teller, heir, needsCheck }: { teller: Tab; heir: Tab; needsCheck: boolean },
  ) {
    const { exchange } = aoi.keysOf(id) ?? expect.fail('鍵がない');
    const to = victim.keysOf(id)?.exchange.publicKey ?? expect.fail('鍵がない');
    const manager = {
      account: heir.accountId,
      publicKey: heir.keysOf(id)?.exchange.publicKey ?? expect.fail('鍵がない'),
    };
    const content = await sealHandover(
      await handoverKeyFor(exchange, to),
      { vault: id, recipient: victim.accountId, term: 4, keyVersion: 1 },
      manager,
      [manager],
    );
    const wrap = await wrapSecret(
      await memberKeyFor(exchange, to),
      { account: victim.accountId, target: id, version: 2 },
      generateVaultKey(),
    );
    const notes =
      old.members.find(({ accountId }) => accountId === victim.accountId)?.notes ??
      expect.fail('控えがない');
    if (!needsCheck) {
      server.replaceKey(home, new Map([[victim.accountId, { kind: 'member', wrap }]]));
    }
    // 鍵を開く画面の間は、端末から ID を聞けない
    const managerId = teller.accountId;
    server.tamper = (it) => ({
      ...it,
      ...{ notes, needsCheck, versionFloor: 9000, managerId: manager.account, term: 4 },
      handoverMessages: [{ term: 4, managerId, keyVersion: 1, content, takeover: null }],
    });
  }

  it('自分がオーナーに戻ったと偽られても、ほかの人の作った伝言を受け取らない', async () => {
    const found = await three();
    const { aoi, sora, umi, id, home } = found;
    const old: Home = structuredClone(home);
    await handOver(aoi, sora);
    await handOver(sora, umi);
    await sora.refresh();
    await sora.change({ kind: 'open' });
    await pretended(found, old, sora, { teller: sora, heir: aoi, needsCheck: false });
    await sora.refresh();
    await sora.change({ kind: 'open' });
    expect(sora.household.keys).not.toBe('open');
    expect(sora.keysOf(id)).toMatchObject({
      manager: { account: umi.accountId, term: 3 },
      vault: { keyVersion: 1 },
    });
  });

  it('自分が新しいオーナーだと偽られても、確かめ直しを始めない', async () => {
    const found = await three();
    const { server, aoi, sora, umi, id, home } = found;
    const old: Home = structuredClone(home);
    await handOver(aoi, sora);
    await umi.refresh();
    await umi.change({ kind: 'open' });
    await pretended(found, old, umi, { teller: aoi, heir: umi, needsCheck: true });
    await umi.refresh();
    await umi.change({ kind: 'open' });
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    expect(umi.keysOf(id)?.members).toBeUndefined();
    // 伝えた人があおいだと言うので、本人に確かめるまで進まない
    await rotate(umi, [aoi, sora]);
    expect(umi.households.state().problem).toBe('owner-returned');
    expect(server.sent('remove')).toEqual([]);
  });
});

describe('譲る前の時点に戻す', () => {
  /** 譲って、全員が受け取り、譲る前の時点に戻した */
  async function restored() {
    const found = await three();
    const { server, aoi, sora, umi, home } = found;
    await sora.change({ kind: 'open' });
    const before: Home = structuredClone(home);
    await handOver(aoi, sora);
    // 新しいオーナーが、自分の名簿を作る
    await sora.invite();
    for (const tab of [aoi, sora, umi]) await tab.refresh();
    server.restore(home, before, 2);
    return found;
  }

  it('確かめ直しが済むと、押すまで、前のオーナーの鍵を受け取らない', async () => {
    const { aoi, sora, umi, id, home } = await restored();
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'checking', paused: true, returned: null });
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ keys: 'check', role: 'manager' });
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBeNull();
    expect(home).toMatchObject({ keyVersion: 2001, term: 1 });
    expect(aoi.household).toMatchObject({ keys: 'open', returned: null });
    expect(aoi.keysOf(id)?.former).toBeUndefined();

    for (const tab of [sora, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({
        ...{ keys: 'owner-returned', paused: true },
        // うみは、譲る前に鍵を開いていないので、控えにあおいがいない。端末に覚えた名前を出す
        returned: { accountId: aoi.accountId, name: 'あおい' },
      });
      // 鍵を開いても、聞かずには進めない
      await tab.change({ kind: 'open' });
      expect(tab.keysOf(id)?.vault?.keyVersion).toBe(1);
      expect(await tab.households.trustReturned(id, sora.accountId)).toBe('household-changed');
      expect(tab.keysOf(id)?.manager).toMatchObject({ account: sora.accountId });
      expect(await tab.households.trustReturned(id, aoi.accountId)).toBeNull();
      await tab.idle();
      expect(tab.household).toMatchObject({ keys: 'open', paused: false, returned: null });
      expect(tab.household.members.every(({ confirmed }) => confirmed === 'yes')).toBe(true);
      expect(tab.keysOf(id)).toMatchObject({
        manager: { account: aoi.accountId, term: 1 },
        vault: { keyVersion: 2001, previous: [{ keyVersion: 1 }] },
      });
    }

    // もう一度譲れる
    await handOver(aoi, sora);
    expect(home.term).toBe(2001);
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2001 });
  });

  it('つながらない間に、戻して、また別の人に譲っても、押すまで受け取らない', async () => {
    const { aoi, sora, umi, id } = await restored();
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    await sora.refresh();
    await sora.households.trustReturned(id, aoi.accountId);
    await handOver(aoi, sora);
    await umi.refresh();
    expect(umi.household).toMatchObject({
      keys: 'owner-returned',
      returned: { accountId: aoi.accountId },
    });
    expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await umi.idle();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: sora.accountId, term: 2001 },
      former: [{ account: aoi.accountId, term: 1 }],
    });
  });

  it('前の代のオーナーでない人に戻ったと言われても、聞かずに止める', async () => {
    const { server, aoi, sora, umi, home } = await restored();
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    server.tamper = (it) => ({ ...it, managerId: umi.accountId });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'went-back', returned: null });
    expect(home.managerId).toBe(aoi.accountId);
  });

  it('下限が上がっていなければ、戻ったかどうかを聞かない', async () => {
    const { server, aoi, sora, umi } = await restored();
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    server.tamper = (it) => ({ ...it, versionFloor: 0 });
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'went-back', returned: null });
  });

  it('戻った後にオーナーがいなければ、端末の鍵をそのまま使う', async () => {
    const { aoi, sora, umi, home } = await restored();
    Object.assign(home, { managerId: null, needsCheck: false });
    home.members = home.members.filter(({ accountId }) => accountId !== aoi.accountId);
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', name: HOME, returned: null });
    // だれかが名札を書き直し、見たことのある版が下限を超えても、続けられる
    await sora.refresh();
    expect(await sora.households.rename(home.id, 'household-member', 'そらまめ')).toBeNull();
    for (const tab of [umi, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'open', paused: false });
    }
  });

  it('譲った後に参加した人も、戻ったオーナーに招き直してもらえる', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    const before: Home = structuredClone(home);
    await handOver(aoi, sora);
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(sora, kai, 'かい');
    expect(kai.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    server.restore(home, before, 2);
    await kai.refresh();
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    await admit(aoi, kai, 'かい');
    expect(kai.household).toMatchObject({ keys: 'open', name: HOME });
    expect(kai.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 2001, previous: [{ keyVersion: 1 }] },
    });
  });

  /** 端末を足すと、前のログインは切れるので、使うたびに入れ替える */
  async function withSecond(first: Tab) {
    const { server } = first.browser;
    const own = server.session;
    const second = await first.another();
    const other = server.session;
    server.session = own;
    const on = async (work: () => Promise<void>) => {
      server.session = other;
      await work();
      server.session = own;
    };
    return { second, on };
  }

  it('確かめ直す前に鍵を開いて閉じても、覚えたオーナーは消えず、続きから確かめ直せる', async () => {
    const { aoi, sora, umi, id } = await restored();
    await aoi.refresh();
    await aoi.change({ kind: 'open' });
    const isSora = { account: sora.accountId, term: 2 };
    expect(aoi.keysOf(id)).toMatchObject({ manager: isSora, former: [{ term: 1 }] });
    expect(aoi.household.keys).toBe('check');
    aoi.server.fail('remove');
    await rotate(aoi, [sora, umi]);
    expect(aoi.keysOf(id)).toMatchObject({ manager: isSora, former: [{ term: 1 }] });
    aoi.households.leave();
    await aoi.refresh();
    expect(aoi.household.keys).toBe('check');
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.household).toMatchObject({ keys: 'open', role: 'manager', returned: null });
    expect(aoi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 2001 },
    });
    expect(aoi.keysOf(id)?.former).toBeUndefined();
  });

  it('入れ替えたのに応答が届かないまま閉じても、1 度確かめると続けられる', async () => {
    const { aoi, sora, umi, id, home } = await restored();
    await aoi.refresh();
    aoi.server.lose('remove');
    await rotate(aoi, [sora, umi]);
    expect(home).toMatchObject({ keyVersion: 2001, needsCheck: false });
    aoi.households.giveUp();
    expect(aoi.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    await aoi.refresh();
    expect(aoi.household).toMatchObject({
      ...{ keys: 'owner-returned', returned: { accountId: aoi.accountId } },
    });
    expect(await aoi.households.trustReturned(id, aoi.accountId)).toBeNull();
    await aoi.change({ kind: 'open' });
    expect(aoi.household).toMatchObject({ keys: 'open', role: 'manager', returned: null });
    await handOver(aoi, sora);
    expect(home.term).toBe(2001);
  });

  it('オーナーに戻った人の 2 台目の端末も、1 度確かめると自分に戻る', async () => {
    const { aoi, sora, umi, id, home } = await three();
    const before: Home = structuredClone(home);
    const { second, on } = await withSecond(aoi);
    await handOver(aoi, sora);
    await on(() => second.refresh());
    expect(second.keysOf(id)?.manager).toMatchObject({ account: sora.accountId, term: 2 });
    aoi.server.restore(home, before, 2);
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBeNull();
    await on(() => second.refresh());
    // 1 台目で確かめ直したかどうかは、サーバーの言うことだけでは分からない
    const isAsked = { keys: 'owner-returned', returned: { accountId: aoi.accountId } };
    expect(second.household).toMatchObject(isAsked);
    await on(() => second.change({ kind: 'open' }));
    expect(second.household).toMatchObject(isAsked);
    await on(async () => {
      expect(await second.households.trustReturned(id, aoi.accountId)).toBeNull();
      await second.change({ kind: 'open' });
    });
    expect(second.household).toMatchObject({ keys: 'open', role: 'manager' });
    expect(second.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 2001 },
    });
  });

  it('つながらない間に、自分に戻って、また譲っていても、2 台目の端末で開ける', async () => {
    const { aoi, sora, umi, id, home } = await three();
    const before: Home = structuredClone(home);
    const { second, on } = await withSecond(aoi);
    await handOver(aoi, sora);
    await on(() => second.refresh());
    aoi.server.restore(home, before, 2);
    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    await sora.refresh();
    await sora.households.trustReturned(id, aoi.accountId);
    await sora.idle();
    await handOver(aoi, umi);
    await on(() => second.refresh());
    expect(second.household).toMatchObject({
      ...{ keys: 'owner-returned', returned: { accountId: aoi.accountId } },
    });
    await on(async () => {
      expect(await second.households.trustReturned(id, aoi.accountId)).toBeNull();
      await second.change({ kind: 'open' });
    });
    expect(second.household).toMatchObject({ keys: 'open', role: 'edit' });
    expect(second.keysOf(id)).toMatchObject({
      manager: { account: umi.accountId, term: 2001 },
      former: [{ account: aoi.accountId, term: 1 }],
    });
  });
});
