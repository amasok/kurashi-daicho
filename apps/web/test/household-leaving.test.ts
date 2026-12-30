// 外す・抜ける・なくす・権限・確かめ直し (docs/stage-5.md の「鍵の入れ替え」「D1 を前の時点に戻したとき」)。名前は架空のもの
import type { MemberRole } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];

const homeOf = (server: FakeHouseholdServer, id: string): Home =>
  server.homes.find((home) => home.id === id) ?? expect.fail('保管庫がない');
const versionsOf = (tab: Tab, id: string) => {
  const vault = tab.keysOf(id)?.vault;
  return vault && [vault, ...(vault.previous ?? [])].map(({ keyVersion }) => keyVersion);
};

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
  return { server, aoi, sora, umi, id, home: homeOf(server, id) };
}

const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

describe('外す', () => {
  it('残した人は、聞かれずに新しい鍵を受け取り、前の鍵も持ち続ける。外した人には渡らない', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state()).toMatchObject({
      problem: null,
      done: { kind: 'rotate', people: ['そら'] },
    });
    expect(versionsOf(aoi, id)).toEqual([2, 1]);
    expect(home.members.map(({ accountId }) => accountId)).not.toContain(sora.accountId);

    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', name: HOME });
    expect(umi.household.members.map(({ name }) => name)).toEqual(['あおい', 'うみ']);
    expect(versionsOf(umi, id)).toEqual([2, 1]);

    await sora.refresh();
    expect(sora.households.state()).toMatchObject({
      list: { households: [] },
      departed: [{ id, name: HOME, reason: 'removed' }],
    });
    // 送っていない変更のために、前の鍵だけを残し、製品のほうに渡す
    expect(versionsOf(sora, id)).toEqual([1]);
    expect(sora.vaults.map((vault) => vault.id)).not.toContain(id);
    expect(sora.ended.map((vault) => vault.id)).toEqual([id]);
    expect(JSON.stringify(server.sent('remove'))).not.toContain('そら');
  });

  it('外れたと端末に書く間に、次の読み直しが始まっても、知らせは 1 つ残る', async () => {
    const { aoi, sora, umi, id } = await three();
    await rotate(aoi, [umi], [sora]);
    const { store } = sora.browser;
    const save = store.saveHouseholds.bind(store);
    let next: Promise<unknown> | undefined;
    store.saveHouseholds = (...given) => {
      next ??= sora.households.refresh();
      return save(...given);
    };
    await sora.refresh();
    expect(next).toBeDefined();
    await next;
    expect(sora.households.state()).toMatchObject({
      list: { households: [] },
      departed: [{ id, name: HOME, reason: 'removed' }],
    });
  });

  it('外された端末は、もう 1 つの保管庫をそのまま使える', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await umi.change({ kind: 'create', name: CAMP, memberName: 'うみ' });
    const camp = umi.named(CAMP).id;
    const secret = await umi.invite('edit', camp);
    umi.households.dismiss();
    await sora.join(secret, 'そら');
    await umi.refresh();
    await umi.review(umi.named(CAMP));
    await umi.households.approve();
    await sora.refresh();
    await rotate(aoi, [umi], [sora]);
    await sora.refresh();
    expect(sora.vaults.map((vault) => vault.id)).toContain(camp);
    expect(sora.ended.map((vault) => vault.id)).toEqual([id]);
    expect(sora.named(CAMP).keys).toBe('open');
    expect(server.homesOf(sora.accountId)).toHaveLength(1);
  });

  it('つながらない間に 2 回入れ替わっても、途中の版の鍵も、たどって受け取る', async () => {
    const { aoi, sora, umi, id } = await three();
    await rotate(aoi, [umi], [sora]);
    await umi.households.quit(id);
    const kai = await Tab.signUp(aoi.server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    await rotate(aoi, [kai]);
    await rotate(aoi, [], [kai]);
    const second = await aoi.another();
    expect(versionsOf(second, id)).toEqual([4, 3, 2, 1]);
  });

  it('前の鍵を偽られても、その版だけを開かず、いまの鍵は使う', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await rotate(aoi, [umi], [sora]);
    server.tamper = (home) => ({
      ...home,
      previousKeys: home.previousKeys.map((held) => ({
        ...held,
        key: held.key.map((byte, at) => (at === 20 ? byte ^ 1 : byte)),
      })),
    });
    const second = await aoi.another();
    expect(second.household.keys).toBe('open');
    expect(versionsOf(second, id)).toEqual([2]);
  });

  it('サーバーが、前に外した人を混ぜても、残す相手にできない。一緒に外せば進める', async () => {
    const { server, aoi, sora, umi, home } = await three();
    const [, before] = home.members;
    if (!before) return expect.fail('そらがいない');
    const ghost = structuredClone(before);
    await rotate(aoi, [umi], [sora]);
    home.members.push(ghost);
    await aoi.refresh();
    const sent = server.sent('remove').length;
    await rotate(aoi, [umi, sora]);
    expect(aoi.households.state()).toMatchObject({
      problem: 'member-unverified',
      unverified: { household: home.id, members: [sora.accountId] },
    });
    expect(server.sent('remove')).toHaveLength(sent);
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state()).toMatchObject({ problem: null, unverified: null });
    expect(home.keyVersion).toBe(3);
  });

  it('名札が 2 人分壊れていても、まとめて外せる', async () => {
    const { aoi, sora, umi, home } = await three();
    for (const member of home.members.slice(1)) {
      member.name = { ...member.name, content: new Uint8Array(40) };
    }
    await aoi.refresh();
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().unverified?.members).toEqual([umi.accountId]);
    await rotate(aoi, [], [sora, umi]);
    expect(aoi.households.state()).toMatchObject({
      problem: null,
      done: { people: [null, null] },
    });
  });

  it('見せた後に人が増えていたら、鍵を渡さずにやめ、いまの様子を見せる', async () => {
    const { server, aoi, sora } = await three();
    await rotate(aoi, [], [sora]);
    expect(aoi.households.state().problem).toBe('household-changed');
    expect(server.sent('remove')).toEqual([]);
  });

  it('応答だけが届かなければ、同じ内容で確かめ直し、鍵を端末に置く', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    server.lose('remove');
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().sending).toMatchObject({ kind: 'rotate', step: 'unknown' });
    expect(versionsOf(aoi, id)).toEqual([1]);
    await aoi.households.retry();
    await aoi.idle();
    const [first, second] = server.sent('remove');
    expect(second).toEqual(first);
    expect(home.keyVersion).toBe(2);
    expect(versionsOf(aoi, id)).toEqual([2, 1]);
    expect(server.authKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it('オーナーの 2 台で重なると、後のほうは断られ、受け取り直してからやり直せる', async () => {
    const { aoi, sora, umi, home } = await three();
    const second = await aoi.another();
    aoi.browser.server.session = null;
    await second.refresh();
    second.browser.server.session = null;
    const other = await aoi.another();
    await rotate(other, [umi], [sora]);
    expect(home.keyVersion).toBe(2);
    await rotate(other, [umi], [sora]);
    expect(other.households.state().problem).toBe('household-changed');
    expect(home.keyVersion).toBe(2);
  });
});

describe('抜ける', () => {
  it('抜けた人の名前を出して、オーナーに入れ替えを頼む。入れ替えると消える', async () => {
    const { server, aoi, sora, umi, id } = await three();
    server.time += 1;
    expect(await sora.households.quit(id)).toBeNull();
    await sora.idle();
    expect(sora.households.state().departed).toEqual([{ id, name: HOME, reason: 'left' }]);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({
      needsNewKey: true,
      left: [{ name: 'そら' }],
      missing: [],
    });
    expect(await aoi.notices()).toMatchObject([{ kind: 'left', name: 'そら' }, {}, {}]);
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', left: [] });
    await rotate(aoi, [umi]);
    expect(aoi.household).toMatchObject({ needsNewKey: false, left: [] });
    expect(server.ended.map(({ accountId }) => accountId)).toEqual([sora.accountId]);
  });

  it('いまの鍵を開けない端末でも、知らせを残さずに抜けられる', async () => {
    const { server, aoi, sora, umi, id } = await three();
    server.tamper = (home) => ({ ...home, keyWrap: null });
    await rotate(aoi, []);
    server.tamper = null;
    await umi.households.quit(id);
    await aoi.refresh();
    await rotate(aoi, [sora]);
    server.tamper = (home) => ({ ...home, keyWrap: null });
    expect(await sora.households.quit(id)).toBeNull();
    expect(server.sent('leave').at(-1)).toBeNull();
  });

  it('送っていない変更を決めるまでは、同じ保管庫に入り直せない。決めた後は入れる', async () => {
    const { server, aoi, sora, umi, id } = await three();
    await sora.households.quit(id);
    await sora.idle();
    await aoi.refresh();
    await rotate(aoi, [umi]);
    const secret = await aoi.invite('edit');
    await sora.join(secret, 'そら');
    expect(sora.households.state().joining).toEqual({ step: 'failed', problem: 'unsettled' });
    expect(server.sent('request')).toHaveLength(2);
    await sora.identity.dropHouseholds(sora.accountId, [id]);
    expect(sora.keysOf(id)).toBeUndefined();
    await sora.households.openLink();
    await sora.change({ kind: 'join', memberName: 'そら' });
    expect(sora.households.state()).toMatchObject({ problem: null, done: { kind: 'join' } });
    // 入っている保管庫の鍵は、頼まれても消さない
    await umi.identity.dropHouseholds(umi.accountId, [id]);
    expect(umi.keysOf(id)?.vault).toBeTruthy();
  });

  it('一覧にないだけでは、鍵も控えも消さない', async () => {
    const { server, sora, id } = await three();
    server.homes.splice(0);
    await sora.refresh();
    expect(sora.households.state().departed).toEqual([]);
    expect(sora.keysOf(id)?.ended).toBeUndefined();
    expect(sora.vaults.map((vault) => vault.id)).toContain(id);
  });
});

describe('できることと名前', () => {
  it('下げるのは鍵を開かずに、上げるのは鍵を開いて行う。全員に知らせが出る', async () => {
    const { server, aoi, sora, umi, id } = await three();
    const used = aoi.accountKeys.length;
    server.time += 1;
    expect(await aoi.households.lower(id, sora.accountId)).toBeNull();
    expect(aoi.accountKeys).toHaveLength(used);
    await sora.refresh();
    expect(sora.household.role).toBe('view');
    expect(sora.access.get(id)).toMatchObject({ paused: false, canChange: false, isOwned: false });
    expect((await sora.notices())?.[0]).toMatchObject({
      ...{ kind: 'role-changed', isSelf: true, role: 'view' },
    });
    server.time += 1;
    await aoi.change({ kind: 'raise', household: id, member: sora.accountId });
    expect(aoi.accountKeys.length).toBeGreaterThan(used);
    await umi.refresh();
    expect((await umi.notices())?.map(({ name, role }) => [name, role])).toEqual(
      expect.arrayContaining([
        ['そら', 'edit'],
        ['そら', 'view'],
      ]),
    );
    expect(server.sent('changeRole')).toHaveLength(2);
  });

  it('名前を変えると、版が進み、ほかの人にも出る。メンバーは保管庫の名前を変えられない', async () => {
    const { aoi, sora, id, home } = await three();
    expect(await aoi.households.rename(id, 'household', 'あおぞら家')).toBeNull();
    expect(await sora.households.rename(id, 'household-member', 'そらまめ')).toBeNull();
    expect(home.name.version).toBe(2);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ name: 'あおぞら家' });
    expect(aoi.household.members.map(({ name }) => name)).toEqual(['あおい', 'そらまめ', 'うみ']);
    expect(await sora.households.rename(id, 'household', '別の名前')).toBe('not-allowed');
  });
});

describe('なくす', () => {
  it('ほかの人がいるか、中身があれば断る。なくすと、端末からも外れる', async () => {
    const { server, aoi, sora, umi, id, home } = await three();
    await aoi.change({ kind: 'disband', household: id });
    expect(aoi.households.state().problem).toBe('has-members');
    await rotate(aoi, [], [sora, umi]);
    home.hasProducts = true;
    await aoi.change({ kind: 'disband', household: id });
    expect(aoi.households.state().problem).toBe('not-empty');
    home.hasProducts = false;
    server.lose('disband');
    await aoi.change({ kind: 'disband', household: id });
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.households.state()).toMatchObject({
      ...{ problem: null, done: { kind: 'disband' }, list: { households: [] } },
      departed: [{ id, reason: 'disbanded' }],
    });
    expect(aoi.ended.map((vault) => vault.id)).toEqual([id]);
  });
});

describe('サーバーを前の時点に戻した後', () => {
  /** そらを外す前の時点に戻り、運営者が印を付けた。そらを終わらせ忘れていても、確かめ直しで気づける */
  async function restored() {
    const found = await three();
    const { server, aoi, sora, umi, home } = found;
    const before = structuredClone(home);
    await rotate(aoi, [umi], [sora]);
    await umi.refresh();
    // 戻る前に、控えと名前を何度も書いていた
    for (const name of ['春', '夏', '秋']) await aoi.households.rename(home.id, 'household', name);
    await aoi.refresh();
    await umi.refresh();
    server.restore(home, before, 2);
    server.ended.splice(0);
    return found;
  }

  it('確かめ直すまで、ほかの人は開けず、送り受けも止める。外したことのある人が分かる', async () => {
    const { aoi, umi, id } = await restored();
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'checking', paused: true });
    expect(umi.access.get(id)).toMatchObject({ paused: true });
    // 控えと鍵は、そのまま残す
    expect(versionsOf(umi, id)).toEqual([2, 1]);
    await umi.change({ kind: 'open' });
    expect(versionsOf(umi, id)).toEqual([2, 1]);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ keys: 'check', name: HOME });
    expect(aoi.household.members.map(({ name, wasRemoved }) => [name, wasRemoved])).toEqual([
      ['あおい', false],
      ['そら', true],
      ['うみ', false],
    ]);
  });

  it('入れ替えると、どの番号も下限を超え、全員がまた開ける。外した人には渡らない', async () => {
    const { server, aoi, sora, umi, id, home } = await restored();
    await umi.refresh();
    await aoi.refresh();
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().problem).toBeNull();
    expect(home).toMatchObject({ keyVersion: 2001, needsCheck: false, name: { version: 2001 } });
    expect(aoi.household).toMatchObject({ keys: 'open', paused: false });
    // 戻す前の版の鍵も、送っていない変更のために残っている
    expect(versionsOf(aoi, id)).toEqual([2001, 2, 1]);
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', paused: false, name: HOME });
    expect(versionsOf(umi, id)).toEqual([2001, 2, 1]);
    await sora.refresh();
    expect(sora.households.state().departed).toMatchObject([{ reason: 'removed' }]);
    // ほかの人の控えも、次に鍵を開いたときに、下限より大きい版になる
    const second = await umi.another();
    expect(second.household.keys).toBe('open');
    expect(home.members.at(-1)?.notes.version).toBe(2001);
    expect(server.sent('rewrap')).toHaveLength(1);
  });

  it('何も覚えていない端末でも、オーナーは鍵を開いて確かめ直せる', async () => {
    const { aoi, sora, umi, home } = await restored();
    const second = await aoi.another();
    expect(second.household.keys).toBe('check');
    await rotate(second, [umi], [sora]);
    expect(second.households.state().problem).toBeNull();
    expect(home.keyVersion).toBe(2001);
  });

  it('印がなければ、戻った鍵も古い控えも使わず、送り受けを止める', async () => {
    const { aoi, umi, id, home } = await restored();
    Object.assign(home, { needsCheck: false, versionFloor: 0 });
    for (const tab of [aoi, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'went-back', paused: true });
      await tab.change({ kind: 'open' });
      expect(versionsOf(tab, id)).toEqual([2, 1]);
    }
    expect(aoi.households.state().problem).toBe('key-went-back');
  });

  it('印だけがあって世代が進んでいなければ、オーナーも古い控えを開かない', async () => {
    const { server, aoi, sora, umi, home } = await restored();
    home.versionFloor = 0;
    await aoi.refresh();
    expect(aoi.household.keys).toBe('went-back');
    const sent = server.sent('remove').length;
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().problem).toBe('key-went-back');
    expect(server.sent('remove')).toHaveLength(sent);
  });
});
