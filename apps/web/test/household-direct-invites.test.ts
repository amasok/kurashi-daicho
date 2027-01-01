// 名前で招く (docs/stage-5.md の「名前で招く」と「名簿」)。サーバーがすり替えたときも見る。名前は架空のもの
import { rewrapSharedRequestSchema } from '@torisetsu/contract/household';
import {
  createExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  generateAccountKey,
  notesKeyFromAccountKey,
  sealContacts,
} from '@torisetsu/crypto';
import type { MemberRole } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import type { ReceivedInvite } from '../src/contexts/household/application/ports.ts';
import { toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];
const OTHER = '00000000-0000-4000-8000-000000000001';
const DAY = 24 * 60 * 60_000;

async function admit(owner: Tab, guest: Tab, memberName: string, household = owner.household) {
  const secret = await owner.invite('edit', household.id);
  owner.households.dismiss();
  await guest.join(secret, memberName);
  await owner.refresh();
  await owner.review(owner.named(household.name ?? ''));
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
  // 参加した人は、次に鍵を開いたときに、オーナーを覚える
  await guest.change({ kind: 'open' });
}

/** みどり家にあおいとそらがいて、あおいだけのキャンプがある */
async function confirmed() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  await admit(aoi, sora, 'そら');
  await aoi.change({ kind: 'create', name: CAMP, memberName: 'あおい' });
  await aoi.refresh();
  const { id } = aoi.named(CAMP);
  const camp: Home = server.homes.find((home) => home.id === id) ?? expect.fail('ない');
  return { server, aoi, sora, id, camp };
}

const inviteByName = (owner: Tab, guest: Tab, household: string, role: MemberRole = 'view') =>
  owner.change({ kind: 'invite-by-name', household, member: guest.accountId, role });

/** 届いた招待を開くところまで */
async function open(guest: Tab, household: string) {
  await guest.refresh();
  await guest.change({ kind: 'open-invite', household });
}

async function invited() {
  const made = await confirmed();
  await inviteByName(made.aoi, made.sora, made.id);
  return made;
}

async function joined() {
  const made = await invited();
  await open(made.sora, made.id);
  await made.sora.households.accept('そら');
  await made.sora.idle();
  await made.aoi.refresh();
  return made;
}

const listOf = (tab: Tab) => {
  const { list } = tab.households.state();
  return typeof list === 'object' ? list : expect.fail(list);
};
const doubted = (tab: Tab, name: string) =>
  tab.named(name).members.flatMap((member) => (member.confirmed === 'no' ? [member.name] : []));

describe('名前で招く', () => {
  it('リンクで確かめ合った 2 人は、互いの名前を覚える。サーバーには読めない', async () => {
    const { server, aoi, sora } = await confirmed();
    expect(listOf(aoi).people).toMatchObject([{ accountId: sora.accountId, name: 'そら' }]);
    expect(listOf(sora).people).toMatchObject([{ accountId: aoi.accountId, name: 'あおい' }]);
    expect(listOf(aoi).hasNewPeople).toBe(false);
    expect(JSON.stringify([...server.contacts])).not.toMatch(/そら|あおい|publicKey/);
  });

  it('名前で招くと相手に届き、開くと中身が見え、受けると認め直さずに入る', async () => {
    const { server, aoi, sora, id, camp } = await invited();
    expect(aoi.households.state()).toMatchObject({
      problem: null,
      done: { kind: 'invite-by-name', household: id, people: ['そら'] },
    });
    expect(aoi.named(CAMP).invited).toMatchObject([
      { accountId: sora.accountId, name: 'そら', role: 'view' },
    ]);
    await sora.refresh();
    expect(listOf(sora).received).toEqual([{ household: id, expiresAt: server.time + 7 * DAY }]);
    expect(sora.vaults.map((vault) => vault.id)).not.toContain(id);

    await sora.change({ kind: 'open-invite', household: id });
    expect(sora.households.state().received).toMatchObject({
      ...{ household: id, name: CAMP, manager: 'あおい', role: 'view', members: 1 },
    });
    expect(camp.members).toHaveLength(1);

    await sora.households.accept('そら');
    await sora.idle();
    expect(sora.households.state()).toMatchObject({ problem: null, done: { kind: 'accept' } });
    expect(sora.named(CAMP)).toMatchObject({ keys: 'open', role: 'view' });
    expect(sora.vaults.map((vault) => vault.id)).toContain(id);
    await aoi.refresh();
    expect(aoi.named(CAMP).members.map(({ name }) => name)).toEqual(['あおい', 'そら']);
    expect(aoi.named(CAMP).invited).toEqual([]);
    expect(doubted(aoi, CAMP)).toEqual([]);
    expect(doubted(sora, CAMP)).toEqual([]);
    expect(JSON.stringify(server.requests)).not.toMatch(/そら|キャンプ/);
    // 使い終わった証しは残さない
    expect(server.authKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it('応答だけが届かなくても、招くのも受けるのも、送り直すと 1 度で済む', async () => {
    const { server, aoi, sora, id, camp } = await confirmed();
    server.lose('inviteDirectly');
    await inviteByName(aoi, sora, id);
    expect(aoi.households.state().sending).toMatchObject({ kind: 'invite-by-name' });
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.households.state()).toMatchObject({ sending: null, problem: null });
    expect(camp.directInvites).toHaveLength(1);
    await open(sora, id);
    server.lose('acceptInvite');
    await sora.households.accept('そら');
    expect(sora.households.state().sending).toMatchObject({ kind: 'accept', step: 'unknown' });
    await sora.households.retry();
    await sora.idle();
    expect(sora.named(CAMP).keys).toBe('open');
    expect(camp.members).toHaveLength(2);
  });

  it('ほかの端末で覚えた人は、鍵を開くと、この端末でも選べる', async () => {
    const { server, aoi } = await confirmed();
    const umi = await Tab.signUp(server, 'umi@example.com');
    const { session } = aoi.browser.server;
    const second = await aoi.another();
    expect(listOf(second).people.map(({ name }) => name)).toEqual(['そら']);
    await admit(second, umi, 'うみ', second.named(HOME));
    aoi.browser.server.session = session;
    await aoi.refresh();
    expect(listOf(aoi)).toMatchObject({ hasNewPeople: true, people: [{ name: 'そら' }] });
    await aoi.change({ kind: 'open' });
    await aoi.refresh();
    expect(listOf(aoi).hasNewPeople).toBe(false);
    expect(
      listOf(aoi)
        .people.map(({ accountId }) => accountId)
        .sort(),
    ).toEqual(
      server.homes
        .flatMap(({ members }) => members.map(({ accountId }) => accountId))
        .filter((id, at, all) => id !== aoi.accountId && all.indexOf(id) === at)
        .sort(),
    );
  });

  it('断ると消え、もう一度招ける', async () => {
    const { aoi, sora, id, camp } = await invited();
    await open(sora, id);
    expect(await sora.households.decline(id)).toBeNull();
    expect(sora.households.state().received).toBeNull();
    expect(camp.directInvites).toEqual([]);
    await sora.households.accept('そら');
    expect(camp.members).toHaveLength(1);
    await inviteByName(aoi, sora, id);
    expect(camp.directInvites).toHaveLength(1);
  });

  it('入っている人と、覚えていない人は招けない', async () => {
    const { server, aoi, sora } = await confirmed();
    await inviteByName(aoi, sora, aoi.named(HOME).id);
    expect(aoi.households.state().problem).toBe('already-in-household');
    const umi = await Tab.signUp(server, 'umi@example.com');
    await inviteByName(aoi, umi, aoi.named(CAMP).id);
    expect(aoi.households.state().problem).toBe('contact-missing');
    expect(server.sent('inviteDirectly')).toEqual([]);
  });

  it('相手の控えを開けなければ、名前では招けない。リンクでは招け、控えは上から書かない', async () => {
    const { server, aoi, sora, id } = await confirmed();
    const broken = { version: 9, content: new Uint8Array(60).fill(1) };
    server.contacts.set(aoi.accountId, broken);
    await inviteByName(aoi, sora, id);
    expect(aoi.households.state().problem).toBe('contact-missing');
    const umi = await Tab.signUp(server, 'umi@example.com');
    await admit(aoi, umi, 'うみ', aoi.named(CAMP));
    expect(umi.named(CAMP).keys).toBe('open');
    expect(server.contacts.get(aoi.accountId)).toEqual(broken);
  });

  it('50 人の長い名前を覚えても、サーバーが受け取る大きさに収まる', async () => {
    const accountKey = generateAccountKey();
    const pairKey = await exchangeWrappingKeyFromAccountKey(accountKey);
    const { publicKey } = (await createExchangeKeyPair(pairKey, crypto.randomUUID())).keyPair;
    const people = Array.from({ length: 50 }, () => ({
      ...{ account: crypto.randomUUID(), publicKey },
      ...{ name: '庭'.repeat(40), confirmedAt: 1_800_000_000_000 },
    }));
    const key = await notesKeyFromAccountKey(accountKey);
    const context = { vault: crypto.randomUUID(), account: crypto.randomUUID(), version: 1 };
    const sealed = await sealContacts(key, context, people);
    const { contacts } = rewrapSharedRequestSchema.shape;
    const content = toBase64Url(sealed);
    expect(contacts.safeParse({ version: 1, content }).success).toBe(true);
  });
});

describe('取り消しと鍵の入れ替え', () => {
  it('取り消すと、開いてあっても受けられない', async () => {
    const { aoi, sora, id, camp } = await invited();
    await open(sora, id);
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    expect(await aoi.households.uninvite(id, guest, false)).toBeNull();
    // もう消えていても、することはない
    expect(await aoi.households.uninvite(id, guest, false)).toBeNull();
    await sora.households.accept('そら');
    expect(sora.households.state().problem).toBe('not-found');
    expect(camp).toMatchObject({ needsNewKey: false, directInvites: [] });
    expect(sora.vaults.map((vault) => vault.id)).not.toContain(id);
  });

  it('まちがえた人なら、取り消して鍵を入れ替える。その人には渡らず、控えと名簿からも消える', async () => {
    const { server, aoi, sora, id, camp } = await invited();
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    expect(await aoi.households.uninvite(id, guest, true)).toBeNull();
    expect(aoi.named(CAMP).needsNewKey).toBe(true);
    // サーバーが、受けたことにして混ぜる
    camp.members.push({
      ...(camp.members[0] ?? expect.fail('いない')),
      accountId: sora.accountId,
    });
    await aoi.refresh();
    expect(aoi.named(CAMP).members).toHaveLength(2);
    await aoi.change({ kind: 'rotate', household: id, keep: [sora.accountId], remove: [] });
    expect(aoi.households.state().unverified).toEqual({
      household: id,
      members: [sora.accountId],
    });
    expect(server.sent('remove')).toEqual([]);
    camp.members.pop();
    await aoi.refresh();
    await aoi.change({ kind: 'rotate', household: id, keep: [], remove: [] });
    expect(aoi.households.state().problem).toBeNull();
    expect(camp).toMatchObject({ keyVersion: 2, needsNewKey: false });
    expect(camp.roster?.seals).toMatchObject([{ accountId: aoi.accountId }]);
  });

  it.each([false, true])(
    '取り消すより先に受けられていたら、そう伝える (入れ替え: %s)',
    async (replaceKey) => {
      const { aoi, sora, id, camp } = await invited();
      const [guest] = aoi.named(CAMP).invited;
      if (!guest) return expect.fail('招待がない');
      await open(sora, id);
      await sora.households.accept('そら');
      expect(await aoi.households.uninvite(id, guest, replaceKey)).toBe('accepted-first');
      expect(aoi.households.state().problem).toBe('accepted-first');
      expect(camp.members).toHaveLength(2);
    },
  );

  it('取り消しを待つ間に閉じたら、次に開いた人に、前の人の理由を見せない', async () => {
    const { aoi, sora, id } = await invited();
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    await open(sora, id);
    await sora.households.accept('そら');
    const asked = aoi.households.uninvite(id, guest, false);
    aoi.households.close();
    await asked;
    expect(aoi.households.state().problem).toBeNull();
  });

  it('入れ替えの印まで付いて、応答だけが届かなかったのなら、できたことにする', async () => {
    const { server, aoi, id } = await invited();
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    server.lose('endDirectInvite');
    expect(await aoi.households.uninvite(id, guest, true)).toBe('unreachable');
    expect(await aoi.households.uninvite(id, guest, true)).toBeNull();
    expect(aoi.named(CAMP).needsNewKey).toBe(true);
  });

  it('取り消した人を、すぐに混ぜられても、確かめた人として出さない', async () => {
    const { aoi, sora, id, camp } = await invited();
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    await aoi.households.uninvite(id, guest, false);
    const [first] = camp.members;
    camp.members.push({ ...(first ?? expect.fail('いない')), accountId: sora.accountId });
    await aoi.refresh();
    expect(doubted(aoi, CAMP)).toHaveLength(1);
  });

  it('断った人は、次に鍵を開くと、確かめた人の並びから消える', async () => {
    const { aoi, sora, id } = await invited();
    expect(aoi.keysOf(id)?.members).toEqual([sora.accountId]);
    await sora.refresh();
    await sora.households.decline(id);
    await aoi.change({ kind: 'open' });
    expect(aoi.keysOf(id)?.members).toEqual([]);
  });

  it('名前で招いて受けた人にも、入れ替えた鍵が渡る', async () => {
    const { aoi, sora, id, camp } = await joined();
    camp.needsNewKey = true;
    await aoi.refresh();
    await aoi.change({ kind: 'rotate', household: id, keep: [sora.accountId], remove: [] });
    expect(aoi.households.state().problem).toBeNull();
    await sora.refresh();
    expect(sora.named(CAMP).keys).toBe('open');
    expect(sora.keysOf(id)?.vault?.keyVersion).toBe(2);
    expect(doubted(sora, CAMP)).toEqual([]);
  });
});

describe('サーバーがすり替えたとき', () => {
  const swaps: [string, (invite: ReceivedInvite, other: string) => Partial<ReceivedInvite>][] = [
    ['できること', () => ({ role: 'edit' })],
    ['代', () => ({ term: 2 })],
    ['鍵の版', () => ({ keyVersion: 2 })],
    ['招待の ID', () => ({ id: OTHER })],
    ['保管庫の ID', () => ({ householdId: OTHER })],
    [
      '中身',
      ({ content }) => ({ content: content.map((byte, at) => (at === 30 ? byte ^ 1 : byte)) }),
    ],
    [
      '鍵の包み',
      ({ keyWrap }) => ({ keyWrap: keyWrap.map((byte, at) => (at === 30 ? byte ^ 1 : byte)) }),
    ],
    ['覚えている別の人からに', (_, other) => ({ managerId: other })],
  ];
  it.each(swaps)('届いた招待の%sを替えると、開かない', async (_, swap) => {
    const { server, aoi, sora, id } = await confirmed();
    const umi = await Tab.signUp(server, 'umi@example.com');
    await sora.change({ kind: 'create', name: 'つり', memberName: 'そら' });
    await sora.refresh();
    await admit(sora, umi, 'うみ', sora.named('つり'));
    await inviteByName(aoi, sora, id);
    server.tamperReceived = (invite) => ({ ...invite, ...swap(invite, umi.accountId) });
    await sora.refresh();
    const [shown] = listOf(sora).received;
    await sora.change({ kind: 'open-invite', household: shown?.household ?? '' });
    expect(sora.households.state()).toMatchObject({ problem: 'unverified', received: null });
  });

  it('控えにいない人からの招待は、開かない', async () => {
    const { server, aoi, sora, id } = await invited();
    server.contacts.delete(sora.accountId);
    await open(sora, id);
    expect(sora.households.state()).toMatchObject({ problem: 'sender-unknown', received: null });
    expect(aoi.named(CAMP).members).toHaveLength(1);
  });

  it('期限が切れた招待を見せ続けても、端末が断る', async () => {
    const { server, sora, id, camp } = await invited();
    server.time += 8 * DAY;
    for (const invite of camp.directInvites) invite.expiresAt += 30 * DAY;
    await open(sora, id);
    expect(sora.households.state()).toMatchObject({ problem: 'not-found', received: null });
  });

  it('人を混ぜると、オーナーにもメンバーにも「確かめていません」と出る', async () => {
    const { server, aoi, sora, camp } = await joined();
    const umi = await Tab.signUp(server, 'umi@example.com');
    const [first] = camp.members;
    camp.members.push({ ...(first ?? expect.fail('いない')), accountId: umi.accountId });
    const strangers = (tab: Tab) =>
      tab.named(CAMP).members.flatMap((it) => (it.confirmed === 'no' ? [it.accountId] : []));
    await sora.refresh();
    await aoi.refresh();
    expect(strangers(sora)).toEqual([umi.accountId]);
    expect(strangers(aoi)).toEqual([umi.accountId]);
  });

  it('控えの版を大きく偽っても、混ぜた人を、確かめた人としては出さない', async () => {
    const { server, aoi, camp } = await joined();
    const umi = await Tab.signUp(server, 'umi@example.com');
    const [first] = camp.members;
    camp.members.push({ ...(first ?? expect.fail('いない')), accountId: umi.accountId });
    server.tamper = (home) => ({
      ...home,
      notes: { ...home.notes, version: home.notes.version + 1 },
    });
    await aoi.refresh();
    expect(aoi.named(CAMP).members.map(({ confirmed }) => confirmed)).toEqual([
      'yes',
      'yes',
      'unknown',
    ]);
  });

  it('前の版の名簿を返されても、オーナーは、出したことのある番号で名簿を作らない', async () => {
    const { server, aoi, sora, id, camp } = await confirmed();
    const first = structuredClone(camp.roster);
    await inviteByName(aoi, sora, id);
    const [guest] = aoi.named(CAMP).invited;
    if (!guest) return expect.fail('招待がない');
    const used = camp.roster?.version ?? 0;
    await aoi.households.uninvite(id, guest, false);
    camp.roster = first;
    await inviteByName(aoi, sora, id);
    const [, again] = server.sent('inviteDirectly') as { roster: { version: number } }[];
    expect(again?.roster.version).toBe(used + 1);
  });

  it('サーバーを戻して相手の控えも戻ったら、鍵を開くと、そのとおりの人が出る', async () => {
    const { server, aoi, sora } = await confirmed();
    const before = server.contacts.get(aoi.accountId) ?? expect.fail('ない');
    const umi = await Tab.signUp(server, 'umi@example.com');
    await admit(aoi, umi, 'うみ', aoi.named(HOME));
    expect(listOf(aoi).people).toHaveLength(2);
    server.contacts.set(aoi.accountId, before);
    server.time += 1;
    await aoi.refresh();
    expect(listOf(aoi).hasNewPeople).toBe(true);
    await aoi.change({ kind: 'open' });
    await aoi.refresh();
    expect(listOf(aoi).hasNewPeople).toBe(false);
    expect(listOf(aoi).people).toMatchObject([{ accountId: sora.accountId }]);
  });

  it('古い名簿か、ない名簿を返すと、オーナーのほかを確かめていないことにする', async () => {
    const { server, aoi, sora, id } = await confirmed();
    const umi = await Tab.signUp(server, 'umi@example.com');
    await admit(aoi, umi, 'うみ', aoi.named(CAMP));
    const camp = server.homes.find((home) => home.id === id) ?? expect.fail('ない');
    const old = structuredClone(camp.roster);
    expect(doubted(umi, CAMP)).toEqual([]);
    await inviteByName(aoi, sora, id);
    await open(sora, id);
    await sora.households.accept('そら');
    await sora.idle();
    await umi.refresh();
    expect(doubted(umi, CAMP)).toEqual([]);
    expect(umi.named(CAMP).members).toHaveLength(3);
    for (const roster of [old, null]) {
      camp.roster = roster;
      await umi.refresh();
      expect(doubted(umi, CAMP)).toEqual(['そら']);
    }
  });

  it('メンバーが、共有の鍵で作った名簿は使わない', async () => {
    const { server, sora, camp } = await joined();
    const { roster } = camp;
    if (!roster) return expect.fail('名簿がない');
    const [seal] = roster.seals;
    if (!seal) return expect.fail('印がない');
    camp.roster = {
      ...roster,
      seals: [{ ...seal, seal: seal.seal.map((byte, at) => (at === 30 ? byte ^ 1 : byte)) }],
    };
    const umi = await Tab.signUp(server, 'umi@example.com');
    const [first] = camp.members;
    camp.members.push({ ...(first ?? expect.fail('いない')), accountId: umi.accountId });
    await sora.refresh();
    expect(sora.named(CAMP).members.filter(({ confirmed }) => confirmed === 'no')).toHaveLength(1);
  });
});
