// 共有の保管庫を作り、招き、参加する流れを、2 人の端末でたどる。名前は架空のもの
import {
  createExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  type AccountKey,
  generateVaultKey,
  inviteKeyFromSecret,
  memberKeyFor,
  parseInviteSecret,
  sealRequest,
  wrapSecret,
} from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import type { HouseholdKeys } from '../src/contexts/vault/index.ts';
import { mergeKeys } from '../src/contexts/vault/index.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { FakeHouseholdServer } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const CREATE = { kind: 'create', name: 'みどり家', memberName: 'あおい' } as const;
const inviteOf = (tab: Tab) => {
  const [invite] = tab.household.invites;
  if (!invite) throw new Error('no invite');
  return invite.id;
};
const zeros = (values: readonly Uint8Array[]) =>
  values.length > 0 && values.every((value) => value.every((byte) => byte === 0));

/** あおいが作って招き、そらが申し込んだところまで */
async function asked() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change(CREATE);
  const secret = await aoi.invite();
  aoi.households.dismiss();
  const sora = await Tab.signUp(server, 'sora@example.com');
  await sora.join(secret, 'そら');
  await aoi.refresh();
  return { server, aoi, sora, secret };
}

async function joined() {
  const found = await asked();
  const { aoi, sora } = found;
  await aoi.review();
  await aoi.households.approve();
  await aoi.idle();
  await sora.refresh();
  return found;
}

/** オーナーの端末の代わりに、新しい版の VK を作って、そらに配る */
async function replaceKey(server: FakeHouseholdServer, aoi: Tab, sora: Tab, forged = false) {
  const [home] = server.homes;
  const own = aoi.stored?.exchange;
  const other = server.keyPairs.get(sora.accountId);
  if (!home || !own || !other) throw new Error('not ready');
  const { keyPair } = await createExchangeKeyPair(
    await exchangeWrappingKeyFromAccountKey(new Uint8Array(32) as AccountKey),
    aoi.accountId,
  );
  const key = await memberKeyFor(forged ? keyPair : own, other.publicKey as typeof own.publicKey);
  const context = { account: sora.accountId, target: home.id, version: home.keyVersion + 1 };
  const wrap = await wrapSecret(key, context, generateVaultKey());
  server.replaceKey(home, new Map([[sora.accountId, { kind: 'member', wrap }]]));
}

describe('作る', () => {
  it('鍵を開くと作り、名前と自分が見える。共有の鍵は、自分だけの保管庫とは別の項目で端末に置く', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    expect(aoi.households.state().list).toEqual({
      enabled: true,
      households: [],
      waiting: 0,
      ...{ received: [], people: [], hasNewPeople: false },
    });
    await aoi.change(CREATE);
    expect(aoi.households.state()).toMatchObject({
      ...{ done: { kind: 'create', household: aoi.household.id }, sending: null, problem: null },
    });
    expect(aoi.household).toMatchObject({
      name: 'みどり家',
      role: 'manager',
      keys: 'open',
      members: [{ name: 'あおい', role: 'manager', isSelf: true }],
    });
    const { id } = aoi.household;
    const device = aoi.browser.store.current;
    expect(device?.vaults).toHaveLength(1);
    expect(device?.vaults.map((vault) => vault.id)).not.toContain(id);
    expect(aoi.stored?.vault).toMatchObject({ id, keyVersion: 1 });
    expect(aoi.stored?.vault?.key.extractable).toBe(false);
    // 製品のほうは共有の保管庫も開き、エージェントには渡さない
    expect(aoi.vaults.map((vault) => vault.id)).toEqual([device?.vaults[0]?.id, id]);
    expect(aoi.agentVaults.map((vault) => vault.id)).toEqual([device?.vaults[0]?.id]);
    // 名前は暗号文だけを送り、使った鍵は消す
    expect(JSON.stringify(server.requests)).not.toMatch(/みどり家|あおい/);
    expect(zeros(server.authKeys)).toBe(true);
    expect(zeros(aoi.accountKeys)).toBe(true);
  });

  it('応答が届かなければ、同じ内容を送り直す。やめても、できていれば出る', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    server.lose('create');
    await aoi.change(CREATE);
    expect(aoi.households.state().sending).toMatchObject({ kind: 'create', step: 'unknown' });
    expect(aoi.stored).toBeUndefined();
    server.fail('create', 'too-many-requests');
    await aoi.households.retry();
    expect(aoi.households.state().sending).toMatchObject({ problem: 'too-many-requests' });
    await aoi.households.retry();
    await aoi.idle();
    const [first, second] = server.sent('create');
    expect(second).toEqual(first);
    expect(aoi.stored?.vault?.keyVersion).toBe(1);
    expect(aoi.household.keys).toBe('open');
    expect(zeros(server.authKeys)).toBe(true);

    const other = await Tab.signUp(server, 'umi@example.com');
    server.lose('create');
    await other.change(CREATE);
    other.households.giveUp();
    await other.idle();
    // 鍵を置く前なので、開いてもらう
    expect(other.household.keys).toBe('locked');
    await other.change({ kind: 'open' });
    expect(other.household).toMatchObject({ keys: 'open', name: 'みどり家' });
  });

  it('覚えない端末では、鍵を端末に置かずに使える', async () => {
    const aoi = await Tab.signUp(new FakeHouseholdServer(), 'aoi@example.com', false);
    await aoi.change(CREATE);
    expect(aoi.household.keys).toBe('open');
    expect(aoi.vaults).toHaveLength(2);
    expect(aoi.browser.store.current).toBeNull();
  });
});

describe('招く', () => {
  it('秘密は、画面の状態にだけあり、サーバーに送らない。閉じると、もう出せない', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    await aoi.change(CREATE);
    const secret = await aoi.invite();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const raw = JSON.stringify([...(parseInviteSecret(secret) ?? [])]);
    const sent = JSON.stringify(server.requests, (_key, value: unknown) =>
      value instanceof Uint8Array ? [...value] : value,
    );
    expect(sent).not.toContain(secret);
    expect(sent).not.toContain(raw);
    expect(aoi.household.invites).toHaveLength(1);
    aoi.households.dismiss();
    expect(JSON.stringify(aoi.households.state())).not.toContain(secret);
  });

  it('断られた理由を出し、聞き直す', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    await aoi.change(CREATE);
    for (let count = 0; count < 3; count += 1) await aoi.invite();
    await aoi.change({ kind: 'invite', household: aoi.household.id, role: 'view' });
    expect(aoi.households.state()).toMatchObject({
      problem: 'too-many-invites',
      sending: null,
      invite: null,
    });
    // 取り消すと、もう 1 度招ける。もう消えていても、取り消せたことにする
    server.fail('cancelInvite', 'not-found');
    expect(await aoi.households.cancel(aoi.household.id, inviteOf(aoi))).toBeNull();
    expect(await aoi.households.cancel(aoi.household.id, inviteOf(aoi))).toBeNull();
    expect(aoi.household.invites).toHaveLength(2);
    await aoi.invite();
  });
});

describe('参加する', () => {
  it('申し込み、認められると、聞かずに保管庫の鍵を受け取る。製品も続けて受け取る', async () => {
    const { server, aoi, sora } = await asked();
    expect(sora.households.state()).toMatchObject({
      done: { kind: 'join' },
      joining: null,
      list: { waiting: 1, households: [] },
    });
    expect(sora.stored).toMatchObject({ vault: null });
    expect(sora.vaults).toHaveLength(1);
    expect(aoi.household.invites[0]?.requestedAt).toBe(server.time);

    await aoi.review();
    expect(aoi.households.state().review).toMatchObject({ name: 'そら' });
    // 開いただけでは、まだ認めない
    expect(server.sent('approve')).toEqual([]);
    await aoi.households.approve();
    await aoi.idle();
    expect(aoi.households.state()).toMatchObject({ done: { kind: 'approve' }, review: null });
    expect(aoi.household.members.map(({ name }) => name)).toEqual(['あおい', 'そら']);
    expect(aoi.household.invites).toEqual([]);

    const before = sora.synced.length;
    const asks = sora.accountKeys.length;
    await sora.refresh();
    expect(sora.accountKeys).toHaveLength(asks);
    expect(sora.household).toMatchObject({ name: 'みどり家', role: 'edit', keys: 'open' });
    expect(sora.households.state().list).toMatchObject({ waiting: 0 });
    expect(sora.stored?.vault).toMatchObject({ keyVersion: 1 });
    expect(sora.stored).not.toHaveProperty('waitingUntil');
    // 鍵だけが替わったときも、受け取って送る
    expect(sora.synced.length).toBeGreaterThan(before);
    expect(sora.synced.at(-1)).toHaveLength(2);
    expect(zeros(server.authKeys)).toBe(true);
  });

  it('次に鍵を開いたついでに、届いた包みを自分の鍵で包み直す。別の端末でも、同じ操作で開く', async () => {
    const { server, sora } = await joined();
    const member = server.homes[0]?.members[1];
    expect(member?.keyWrap?.kind).toBe('member');
    const second = await sora.another();
    expect(second.household).toMatchObject({ keys: 'open', name: 'みどり家' });
    expect(second.stored?.vault?.keyVersion).toBe(1);
    expect(member?.keyWrap?.kind).toBe('shared');
    const third = await sora.another();
    expect(third.household.keys).toBe('open');
  });

  it('知らせは、ほかの人の分を新しいものとして出し、見たら印を消す', async () => {
    const { server, aoi, sora } = await joined();
    expect(await aoi.notices()).toMatchObject([{ name: 'そら', isNew: true }]);
    expect(await sora.notices()).toMatchObject([{ name: 'そら', isNew: false }]);
    await aoi.households.markSeen();
    await aoi.idle();
    // 同じ日時の分は、もう一度届くが、重ねない
    expect(await aoi.notices()).toMatchObject([{ isNew: false }]);
    expect(server.sent('events').at(-1)).toMatchObject({ since: server.time });
    expect(await aoi.notices()).toHaveLength(1);
    expect(aoi.stored?.seenAt).toBe(server.time);
  });

  it('申し込みの応答が届かない間に認められていても、送り直せば済む', async () => {
    const server = new FakeHouseholdServer();
    const aoi = await Tab.signUp(server, 'aoi@example.com');
    await aoi.change(CREATE);
    const secret = await aoi.invite();
    const sora = await Tab.signUp(server, 'sora@example.com');
    server.lose('request');
    await sora.join(secret, 'そら');
    expect(sora.households.state().sending).toMatchObject({ kind: 'join', step: 'unknown' });
    await aoi.refresh();
    await aoi.review();
    await aoi.households.approve();
    await sora.households.retry();
    await sora.idle();
    expect(sora.households.state()).toMatchObject({ sending: null, problem: null });
    expect(sora.household.keys).toBe('open');
  });

  it('使われたリンクと、使えないリンクと、形の違うものを見分ける', async () => {
    const { server, secret } = await asked();
    const umi = await Tab.signUp(server, 'umi@example.com');
    umi.households.receive(secret);
    await umi.households.openLink();
    expect(umi.households.state().joining).toEqual({ step: 'failed', problem: 'invite-taken' });
    umi.households.receive('A'.repeat(43));
    await umi.households.openLink();
    expect(umi.households.state().joining).toEqual({ step: 'failed', problem: 'not-found' });
    for (const text of ['', '#', 'https://app.example/join', `${secret}A`, 'こんにちは']) {
      expect(umi.households.receive(text)).toBe(false);
    }
  });

  it('ログインする前に開いたリンクは、登録の間も残し、ログアウトすると捨てる', async () => {
    const { server, secret } = await asked();
    const [home] = server.homes;
    if (home?.invites[0]) home.invites[0].asked = null;
    const umi = new Tab(server, new FakeBrowser(), 'umi@example.com');
    umi.households.receiveFromUrl(`#${secret}`);
    await umi.identity.start();
    await umi.identity.requestCode(umi.email);
    await umi.identity.verifyCode(CODE);
    const { view } = umi.identity.state();
    if (view.screen !== 'recovery-key') throw new Error(view.screen);
    await umi.identity.recoveryKeySaved();
    await umi.identity.register(view.text.slice(-4), true);
    await umi.idle();
    // 申し込むか離れるまでは、ログインし直しても戻す
    expect([umi.households.arrive(), umi.households.arrive()]).toEqual([true, true]);
    await umi.households.openLink();
    expect(umi.households.state().joining).toMatchObject({
      ...{ step: 'opened', household: 'みどり家', manager: 'あおい', members: 1 },
    });
    await umi.identity.signOut();
    expect(umi.households.state().joining).toBeNull();
  });
});

describe('招待を開くとき', () => {
  /** 申し込みを取り消した形にして、まだ使われていないリンクにする */
  async function unused() {
    const found = await asked();
    const [home] = found.server.homes;
    if (home?.invites[0]) home.invites[0].asked = null;
    return { ...found, umi: await Tab.signUp(found.server, 'umi@example.com') };
  }

  it('1 度つながらなくても、同じリンクをもう一度開ける。離れると捨てる', async () => {
    const { server, secret, umi } = await unused();
    umi.households.receive(secret);
    server.fail('openInvite');
    await umi.households.openLink();
    expect(umi.households.state().joining).toEqual({ step: 'failed', problem: 'unreachable' });
    await umi.households.openLink();
    expect(umi.households.state().joining).toMatchObject({ step: 'opened' });
    umi.households.dropLink();
    expect(umi.households.state().joining).toBeNull();
    expect(umi.households.arrive()).toBe(false);
  });

  it('自分の鍵の組を替えられていたら、確かめられないと出して、申し込まない', async () => {
    const { server, aoi, secret, umi } = await unused();
    const other = server.keyPairs.get(aoi.accountId);
    if (other) server.keyPairs.set(umi.accountId, other);
    const before = server.sent('request').length;
    await umi.join(secret, 'うみ');
    expect(umi.households.state().problem).toBe('unverified');
    expect(server.sent('request')).toHaveLength(before);
  });
});

describe('すり替えを見つける', () => {
  it('サーバーが作った申し込みは、名前を出さず、認める要求も作らない', async () => {
    const { server, aoi, sora } = await asked();
    const invite = server.homes[0]?.invites[0];
    if (!invite?.asked) throw new Error('no request');
    const forged = await sealRequest(
      await inviteKeyFromSecret(parseInviteSecret('A'.repeat(43)) as never),
      { vault: server.homes[0]?.id ?? '', keyVersion: 1, invite: invite.request.id },
      {
        account: sora.accountId,
        publicKey: invite.asked.keyPair.publicKey as never,
        name: 'そら',
      },
    );
    invite.asked = { ...invite.asked, content: forged };
    await aoi.review();
    expect(aoi.households.state().review).toMatchObject({ name: null });
    await aoi.households.approve();
    expect(server.sent('approve')).toEqual([]);
  });

  it('申し込んだ人のアカウントの ID だけを替えられても、認めない', async () => {
    const { server, aoi } = await asked();
    const invite = server.homes[0]?.invites[0];
    if (!invite?.asked) throw new Error('no request');
    invite.asked.accountId = crypto.randomUUID();
    await aoi.review();
    expect(aoi.households.state().review).toMatchObject({ name: null });
  });

  it('招待の中身を替えられたら、使えないと出す', async () => {
    const { server, secret } = await asked();
    const invite = server.homes[0]?.invites[0];
    if (!invite) throw new Error('no invite');
    invite.asked = null;
    const content = new Uint8Array(invite.request.content);
    content[content.length - 1] = (content.at(-1) ?? 0) ^ 1;
    invite.request = { ...invite.request, content };
    const umi = await Tab.signUp(server, 'umi@example.com');
    umi.households.receive(secret);
    await umi.households.openLink();
    expect(umi.households.state().joining).toEqual({ step: 'failed', problem: 'unverified' });
  });

  it('オーナーのものではない鍵が届いたら、前の鍵を使い続ける。本物が届けば替える', async () => {
    const { server, aoi, sora } = await joined();
    const before = sora.stored?.vault;
    await replaceKey(server, aoi, sora, true);
    await sora.refresh();
    expect(sora.household).toMatchObject({ keys: 'unverified', name: 'みどり家' });
    expect(sora.stored?.vault).toEqual(before);
    expect(sora.vaults).toHaveLength(2);

    await replaceKey(server, aoi, sora);
    const synced = sora.synced.length;
    await sora.refresh();
    expect(sora.household.keys).toBe('open');
    expect(sora.stored?.vault).toMatchObject({ keyVersion: 3, previous: [{ keyVersion: 1 }] });
    expect(sora.synced.length).toBeGreaterThan(synced);
    // 前の版の鍵で暗号化した名前も、まだ開ける
    expect(sora.household.name).toBe('みどり家');
  });

  it('前の版の鍵を配り直されても、戻らない', async () => {
    const { server, aoi, sora } = await joined();
    await replaceKey(server, aoi, sora);
    await sora.refresh();
    const stored = sora.stored?.vault;
    const [home] = server.homes;
    if (home) home.keyVersion = 1;
    await sora.refresh();
    expect(sora.household.keys).toBe('went-back');
    expect(sora.stored?.vault).toEqual(stored);
    await sora.change({ kind: 'open' });
    expect(sora.households.state().problem).toBe('key-went-back');
    expect(sora.stored?.vault).toEqual(stored);
  });

  it('オーナーの公開鍵は、サーバーの答えではなく、控えから決める', async () => {
    const { server, sora } = await joined();
    // 控えだけを、別の人のものに替える
    server.tamper = (home) => ({
      ...home,
      notes: { ...home.notes, content: server.homes[0]?.members[0]?.notes.content as never },
    });
    const second = await sora.another();
    expect(second.household).toMatchObject({ keys: 'locked', name: null });
    await second.change({ kind: 'open' });
    expect(second.households.state().problem).toBe('unverified');
    expect(second.stored).toBeUndefined();
  });
});

describe('鍵が閉じる', () => {
  it('ログアウトすると、保管庫のことも画面から消える', async () => {
    const { sora } = await joined();
    await sora.identity.signOut();
    expect(sora.households.state()).toMatchObject({ list: 'loading', review: null, invite: null });
    expect(sora.vaults).toEqual([]);
  });

  it('外された端末に残す鍵に、共有の保管庫の鍵も入る。まだ送っていない変更を書き出せるように', async () => {
    const { sora } = await joined();
    const { browser, accountId, household } = sora;
    await browser.store.leave(browser.store.current?.deviceId ?? '');
    const keys = await sora.identity.keysOf(accountId);
    expect(keys?.vaults).toHaveLength(2);
    expect(keys?.vaults[1]?.id).toBe(household.id);
  });

  it('聞く間に別のアカウントになっていたら、鍵を置かない', async () => {
    const { aoi, sora } = await joined();
    const keys = sora.stored;
    if (!keys) throw new Error('no keys');
    const before = aoi.stored;
    await aoi.identity.keepHouseholds(sora.accountId, [keys]);
    expect(aoi.stored).toEqual(before);
  });
});

describe('ほかのタブと鍵を分け合う', () => {
  it('ほかのタブが受け取った鍵を、こちらでも使う', async () => {
    const { server, aoi, sora } = await asked();
    const tab = new Tab(server, sora.browser, sora.email);
    await tab.identity.start();
    await tab.idle();
    expect(tab.households.state().list).toMatchObject({ waiting: 1 });
    await aoi.review();
    await aoi.households.approve();
    await sora.refresh();
    await tab.idle();
    expect(tab.household).toMatchObject({ keys: 'open', name: 'みどり家' });
    expect(tab.synced.at(-1)).toHaveLength(2);
    // 鍵を受け取ったのは 1 回だけで、包みは置き直していない
    expect(sora.stored?.vault?.keyVersion).toBe(1);
  });

  it('古い版の鍵を後から置いても、新しい版と、前の版の鍵を失わない', async () => {
    const { sora } = await joined();
    const keys = sora.stored;
    const vault = keys?.vault;
    if (!vault) throw new Error('no keys');
    const at = (keyVersion: number, previous?: number[]): HouseholdKeys => ({
      ...keys,
      vault: {
        ...{ id: vault.id, key: vault.key, keyVersion },
        ...(previous && {
          previous: previous.map((version) => ({ keyVersion: version, key: vault.key })),
        }),
      },
    });
    const versionsOf = ({ vault: kept }: HouseholdKeys) => [
      kept?.keyVersion,
      ...(kept?.previous ?? []).map(({ keyVersion }) => keyVersion),
    ];
    const merged = (before: HouseholdKeys[], next: HouseholdKeys) => mergeKeys(before, [next]);
    const only = (before: HouseholdKeys[], next: HouseholdKeys) =>
      merged(before, next)[0] ?? expect.fail('鍵がない');
    expect(versionsOf(only([at(3, [2])], at(2)))).toEqual([3, 2]);
    expect(versionsOf(only([at(2, [1])], at(3)))).toEqual([3, 2, 1]);
    expect(only([at(2)], { ...keys, vault: null }).vault?.keyVersion).toBe(2);
    expect(only([], at(1)).vault?.keyVersion).toBe(1);
    // ほかの保管庫の鍵には触れない
    expect(merged([at(2)], { ...at(1), id: 'other' }).map(({ id }) => id)).toEqual([
      ...[vault.id, 'other'],
    ]);
    // 見たことのある版は、項目ごとに新しいほうを残す
    const seen = only([{ ...at(2), seen: { name: 3, notes: 1 } }], {
      ...at(3),
      seen: { name: 2, notes: 4 },
    });
    expect(seen.seen).toEqual({ name: 3, notes: 4 });

    // オーナーは、後から確かめたほう。前のオーナーに戻ったと確かめたら、代が小さくても新しい
    const { manager } = keys;
    const heir = { ...manager, account: 'heir', term: 2 };
    const given = { ...at(1), manager: heir, former: [manager], seen: { 'roster:2': 5, notes: 1 } };
    const back = { ...at(1), manager, ownerFloor: 2000 };
    for (const [before, next] of [
      [given, at(1)],
      [at(1), given],
      [at(2), given],
    ] as const) {
      expect(only([before], next)).toMatchObject({ manager: heir, former: [manager] });
    }
    for (const [before, next] of [
      [given, back],
      [back, given],
      [{ ...at(2), ...given, vault: at(2).vault }, back],
    ] as const) {
      const kept = only([before], next);
      expect(kept).toMatchObject({ manager: { term: 1 }, ownerFloor: 2000 });
      expect(kept.former).toBeUndefined();
      // 後の代の名簿を見たことは忘れる
      expect(kept.seen).not.toHaveProperty(['roster:2']);
    }
  });
});
