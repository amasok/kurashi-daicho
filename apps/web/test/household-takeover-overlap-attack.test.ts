// 引き継ぎが、ほかの端末・ほかの操作・戻した時点と重なる場合 (docs/takeover.md の「重なったとき」)。名前は架空のもの
import {
  createExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  generateAccountKey,
  recordKeyFromVaultKey,
  sealRoster,
} from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import {
  admit,
  choose,
  complete,
  family,
  offer,
  rotate,
  takeOver,
  waitForTakeover,
} from './support/family.ts';
import { Tab } from './support/household-tab.ts';

type Family = Awaited<ReturnType<typeof family>>;

/** 譲り受けてほしいと頼んで、引き受けてもらい、替える */
async function handOver(owner: Tab, heir: Tab) {
  await owner.refresh();
  const { id } = owner.household;
  expect(await owner.households.askHandover(id, heir.accountId)).toBeNull();
  await heir.refresh();
  const request = heir.household.handover?.id ?? expect.fail('頼みが届いていない');
  await heir.change({ kind: 'take-over', household: id, request });
  await owner.refresh();
  await owner.change({ kind: 'hand-over', household: id, member: heir.accountId, request });
  expect(owner.households.state()).toMatchObject({ problem: null, done: { kind: 'hand-over' } });
  await heir.change({ kind: 'open' });
}

/** 端末ごとのセッション。代わりのサーバーは 1 つしか覚えないので、使う端末のものに切り替える */
const sessions = new WeakMap<Tab, Tab['browser']['server']['session']>();

/** 同じ人の別の端末 */
async function device(tab: Tab): Promise<Tab> {
  sessions.set(tab, tab.browser.server.session);
  const other = await tab.another();
  sessions.set(other, other.browser.server.session);
  return other;
}

function use(tab: Tab): Tab {
  tab.browser.server.session = sessions.get(tab) ?? tab.browser.server.session;
  return tab;
}

/** 同じ端末の、もう 1 つのタブ。端末に置いた鍵を、一緒に使う */
async function sameDevice(tab: Tab): Promise<Tab> {
  const other = new Tab(tab.server, tab.browser, tab.email);
  await other.identity.start();
  other.recoveryKey = tab.recoveryKey;
  await other.idle();
  return other;
}

/** 4 人目のかいを入れてから外して、鍵を入れ替える */
async function rotateKey({ server }: Pick<Family, 'server'>, owner: Tab, keep: readonly Tab[]) {
  const kai = await Tab.signUp(server, `kai${String(server.homes[0]?.keyVersion)}@example.com`);
  await admit(owner, kai, 'かい');
  await rotate(owner, keep, [kai]);
  expect(owner.households.state().problem).toBeNull();
}

/** だれも鍵を失っていない。どの端末も開けて、同じオーナーと同じ版の鍵になる */
async function expectAllOpen(
  { id }: Pick<Family, 'id'>,
  tabs: readonly Tab[],
  manager: { readonly tab: Tab; readonly term: number },
  keyVersion: number,
) {
  for (const tab of tabs) {
    await tab.refresh();
    if (tab.household.keys !== 'open') await tab.change({ kind: 'open' });
    expect(tab.household.keys).toBe('open');
    expect(tab.keysOf(id)).toMatchObject({
      manager: { account: manager.tab.accountId, term: manager.term },
      vault: { keyVersion },
    });
  }
}

describe('鍵の包みが AK のものになっている端末', () => {
  /** うみの古い端末は版 1 のまま。別の端末が版 2 を受け取って、AK で包み直した */
  async function lagging() {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    await rotateKey(made, aoi, [sora, umi]);
    await device(umi);
    use(umi);
    expect(home.members[2]?.keyWrap?.kind).toBe('shared');
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    return made;
  }

  it('端末の鍵だけでは替わらず、前の鍵を使い続ける。鍵を開くと続く', async () => {
    const made = await lagging();
    const { umi, aoi, sora, id } = made;
    await umi.refresh();
    expect(umi.household.keys).toBe('locked');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 1 },
      vault: { keyVersion: 1 },
    });
    expect(umi.keysOf(id)?.former).toBeUndefined();
    await umi.change({ kind: 'open' });
    expect(umi.households.state().problem).toBeNull();
    await expectAllOpen(made, [umi], { tab: sora, term: 2 }, 2);
    expect(umi.keysOf(id)?.vault?.previous).toMatchObject([{ keyVersion: 1 }]);
  });

  it('新しいオーナーが鍵を入れ替えた後でも、鍵を開けば続き、版 1 と 2 も持つ', async () => {
    const made = await lagging();
    const { umi, aoi, sora, id } = made;
    await rotate(sora, [umi], [aoi]);
    expect(sora.households.state().problem).toBeNull();
    await umi.refresh();
    expect(umi.household.keys).toBe('locked');
    expect(umi.keysOf(id)?.vault?.keyVersion).toBe(1);
    await expectAllOpen(made, [umi], { tab: sora, term: 2 }, 3);
    expect(umi.keysOf(id)?.vault?.previous).toMatchObject([{ keyVersion: 2 }, { keyVersion: 1 }]);
  });
});

describe('同じ端末の 2 つのタブ', () => {
  it('片方で替わった後に、もう片方の古い画面で押しても、2 度は送らず、鍵も戻らない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home, id } = made;
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    const second = await sameDevice(sora);
    await second.refresh();
    const { offer: shown, successor } = second.household;
    await complete(sora);
    expect(sora.households.state().problem).toBeNull();
    await second.change({
      ...{ kind: 'complete-takeover', household: id },
      ...{ request: shown?.id ?? '', people: successor?.people ?? [] },
    });
    expect(second.households.state().problem).not.toBeNull();
    expect(server.sent('completeTakeover')).toHaveLength(1);
    expect(home.handoverMessages).toHaveLength(3);
    await expectAllOpen(made, [sora, second, aoi, umi], { tab: sora, term: 2 }, 1);
  });

  it('前のオーナーの古いタブは、選べず、鍵も入れ替えられない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home, id } = made;
    await choose(aoi, sora);
    const stale = await sameDevice(aoi);
    await stale.refresh();
    await takeOver(server, home, sora);
    const roster = structuredClone(home.roster);
    await stale.change({ kind: 'choose-successor', household: id, member: umi.accountId });
    expect(stale.households.state().problem).toBe('not-allowed');
    await rotate(stale, [umi], [sora]);
    expect(stale.households.state().problem).toBe('not-allowed');
    expect(home.roster).toEqual(roster);
    expect(home).toMatchObject({ keyVersion: 1, successor: null });
    await expectAllOpen(made, [stale, aoi, sora, umi], { tab: sora, term: 2 }, 1);
  });
});

describe('同じ人の 2 つの端末', () => {
  it('新しい名簿を見ていないオーナーの端末で人を認めても、別の端末の選び直しが続く', async () => {
    const { server, aoi, sora, umi, home } = await family();
    const second = await device(aoi);
    await choose(use(aoi), sora);
    await use(second).refresh();
    await choose(use(aoi), umi);
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(use(second), kai, 'かい');
    expect(home.successor).toBe(umi.accountId);
    expect(kai.household.successor?.name).toBe('うみ');
  });

  it('新しい名簿を見た端末は、古い名簿に戻されても書き写さず、その鍵の入れ替えで消える', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    const second = await device(aoi);
    await choose(use(aoi), sora);
    const old = structuredClone(home);
    await choose(aoi, umi);
    await use(second).refresh();
    expect(second.household.successor?.name).toBe('うみ');
    // サーバーが、名簿と選んだ人だけを、前のものにして見せる
    const seal = old.roster?.seals.find((it) => it.accountId === aoi.accountId)?.seal ?? null;
    server.tamper = (it) => ({
      ...it,
      successor: old.successor,
      roster: it.managerId && old.roster ? { ...old.roster, seal } : it.roster,
    });
    await second.refresh();
    expect(second.household.successor).toBeNull();
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(second, kai, 'かい');
    expect(second.households.state().problem).toBeNull();
    expect(home.successor).toBeNull();
    expect(home.roster?.successor).toBeUndefined();
  });

  it('選ばれた人の片方の端末で替えた後、もう片方も聞かれずに受け取り、その先を続けられる', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    const second = await device(sora);
    await choose(aoi, sora);
    await takeOver(server, home, use(sora));
    await use(second).refresh();
    expect(second.household).toMatchObject({ keys: 'open', role: 'manager' });
    await choose(second, umi);
    expect(home.successor).toBe(umi.accountId);
    await rotate(second, [umi], [aoi]);
    expect(second.households.state().problem).toBeNull();
    await expectAllOpen(made, [second, umi], { tab: sora, term: 2 }, 2);
    await expectAllOpen(made, [use(sora)], { tab: sora, term: 2 }, 2);
  });
});

describe('替えるのと、ほかの操作が重なる', () => {
  /** 「オーナーになる」の要求が、届く前に失敗したところ */
  async function held() {
    const made = await family();
    const { server, aoi, sora, home } = made;
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.fail('completeTakeover');
    await complete(sora);
    expect(sora.households.state().sending).toMatchObject({ step: 'unknown' });
    return made;
  }

  async function retry(tab: Tab) {
    await tab.households.retry();
    await tab.idle();
  }

  it.each<[string, (made: Family) => Promise<unknown>, string, number]>([
    ['オーナーが開く', ({ aoi }) => aoi.refresh(), 'not-found', 1],
    ['オーナーが選び直す', ({ aoi, umi }) => choose(aoi, umi), 'not-found', 1],
    [
      'オーナーが鍵を入れ替える',
      (made) => rotateKey(made, made.aoi, [made.sora, made.umi]),
      'not-found',
      2,
    ],
    ['ほかの人が抜ける', ({ umi, id }) => umi.households.quit(id), 'household-changed', 1],
  ])('送り直す前に%sと、断られて、だれも鍵を失わない', async (_, overlap, problem, version) => {
    const made = await held();
    const { sora, aoi, umi, home } = made;
    await overlap(made);
    await retry(sora);
    expect(sora.households.state()).toMatchObject({ problem, sending: null });
    expect(home).toMatchObject({ managerId: aoi.accountId, term: 1, handoverMessages: [] });
    const stayed = home.members.length === 3 ? [aoi, sora, umi] : [aoi, sora];
    await expectAllOpen(made, stayed, { tab: aoi, term: 1 }, version);
  });

  it('応答だけが届かず送り直しても、端末の鍵は前の代に戻らず、次に開くと名簿を書く', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home, id } = made;
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.lose('completeTakeover');
    await complete(sora);
    await sora.households.retry();
    await sora.idle();
    await sora.refresh();
    expect(sora.keysOf(id)).toMatchObject({ manager: { account: sora.accountId, term: 2 } });
    await sora.change({ kind: 'open' });
    expect(home.roster).toMatchObject({ term: 2 });
    await expectAllOpen(made, [sora, aoi, umi], { tab: sora, term: 2 }, 1);
  });

  it('届いていたのに確かめずにやめても、聞き直せばオーナーになっている', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.lose('completeTakeover');
    await complete(sora);
    sora.households.giveUp();
    await sora.idle();
    expect(sora.household).toMatchObject({ keys: 'open', role: 'manager' });
    await expectAllOpen(made, [sora, aoi, umi], { tab: sora, term: 2 }, 1);
  });

  it('画面を出した後にオーナーが別の人を選んでいたら、伝言を 1 つも作らない', async () => {
    const { server, aoi, sora, umi, home, id } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    const { offer: shown, successor } = sora.household;
    await choose(aoi, umi);
    await sora.change({
      ...{ kind: 'complete-takeover', household: id },
      ...{ request: shown?.id ?? '', people: successor?.people ?? [] },
    });
    expect(sora.households.state().problem).not.toBeNull();
    expect(server.sent('completeTakeover')).toEqual([]);
    expect(home.handoverMessages).toEqual([]);
  });
});

describe('譲ると引き継ぐが混じる', () => {
  it('ずっとつながらなかった端末も、順にたどる', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home, id } = made;
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    const away = await device(kai);
    use(kai);
    await handOver(aoi, sora);
    await choose(sora, umi);
    await takeOver(server, home, umi);
    await handOver(umi, aoi);
    await use(away).refresh();
    expect(away.household.keys).toBe('open');
    expect(away.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 4 },
      former: [
        { account: aoi.accountId, term: 1 },
        { account: sora.accountId, term: 2 },
        { account: umi.accountId, term: 3 },
      ],
    });
    await expectAllOpen(made, [aoi, sora, umi, away], { tab: aoi, term: 4 }, 1);
    await expectAllOpen(made, [use(kai)], { tab: aoi, term: 4 }, 1);
  });
});

describe('D1 を前の時点に戻した後', () => {
  it('確かめ直すまで、選ぶ・申し出る・替えるができず、確かめ直しの名簿に書き写さない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home, id } = made;
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    const { offer: shown, successor } = sora.household;
    server.restore(home, structuredClone(home), 1);
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ keys: 'check', successor: null, offer: null });
    await aoi.change({ kind: 'choose-successor', household: id, member: umi.accountId });
    expect(aoi.households.state().problem).not.toBeNull();
    await sora.refresh();
    expect(sora.household).toMatchObject({ keys: 'checking', successor: null });
    await sora.change({ kind: 'offer-takeover', household: id });
    expect(sora.households.state().problem).not.toBeNull();
    await sora.change({
      ...{ kind: 'complete-takeover', household: id },
      ...{ request: shown?.id ?? '', people: successor?.people ?? [] },
    });
    expect(sora.households.state().problem).toBe('vault-key-changed');
    expect(server.sent('chooseSuccessor')).toHaveLength(1);
    expect(server.sent('requestTakeover')).toHaveLength(1);
    expect(server.sent('completeTakeover')).toEqual([]);

    await aoi.refresh();
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBeNull();
    expect(home.successor).toBeNull();
    expect(home.roster?.successor).toBeUndefined();
    // 選び直せば、もう一度引き継げる
    server.time += 7 * 24 * 60 * 60_000;
    await sora.refresh();
    expect(sora.household.successor).toBeNull();
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    await expectAllOpen(made, [aoi, sora, umi], { tab: sora, term: 1001 }, home.keyVersion);
  });

  it('引き継ぎの前に戻したら、前のオーナーに戻ると確かめて、もう一度引き継げる', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    await choose(aoi, sora);
    const before = structuredClone(home);
    await takeOver(server, home, sora);
    await umi.refresh();
    server.restore(home, before, 1);
    await aoi.refresh();
    await aoi.change({ kind: 'open' });
    await rotate(aoi, [sora, umi]);
    expect(aoi.households.state().problem).toBeNull();
    for (const tab of [sora, umi]) {
      await tab.refresh();
      expect(tab.household.returned).toMatchObject({ accountId: aoi.accountId });
      await tab.households.trustReturned(tab.household.id, aoi.accountId);
      await tab.idle();
    }
    await expectAllOpen(made, [aoi, sora, umi], { tab: aoi, term: 1 }, home.keyVersion);
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    await expectAllOpen(made, [aoi, sora, umi], { tab: sora, term: 1001 }, home.keyVersion);
  });
});

describe('前の版の画面が名簿を書く', () => {
  it('successor のない名簿になると「選んでいません」になり、次の名簿でも戻らない', async () => {
    const { server, aoi, sora, umi, home, id } = await family();
    await choose(aoi, sora);
    const { exchange, vault } = aoi.keysOf(id) ?? expect.fail('鍵がない');
    if (!vault) expect.fail('鍵がない');
    const wrapping = await exchangeWrappingKeyFromAccountKey(generateAccountKey());
    const others = await Promise.all(
      [sora, umi].map(async (tab) => {
        const own = tab.keysOf(id)?.exchange;
        const made = own ?? (await createExchangeKeyPair(wrapping, tab.accountId)).keyPair;
        return { account: tab.accountId, publicKey: made.publicKey };
      }),
    );
    const version = (home.roster?.version ?? 0) + 1;
    const { roster, seals } = await sealRoster(
      await recordKeyFromVaultKey(vault.key),
      { account: aoi.accountId, keyPair: exchange },
      { vault: id, keyVersion: 1, term: 1, version },
      [{ account: aoi.accountId, publicKey: exchange.publicKey }, ...others],
    );
    home.roster = {
      ...{ version, term: 1, keyVersion: 1, content: roster },
      seals: seals.map(({ account, seal }) => ({ accountId: account, seal })),
    };
    home.successor = null;
    for (const tab of [aoi, sora, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'open', successor: null, offer: null });
    }
    // 1 つ前のコードに戻していた間は、サーバーにだけ残る
    home.successor = sora.accountId;
    await sora.refresh();
    expect(sora.household.successor).toBeNull();
    await sora.change({ kind: 'offer-takeover', household: id });
    expect(sora.households.state().problem).toBe('household-changed');
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    expect(home.successor).toBeNull();
    expect(home.roster.successor).toBeUndefined();
  });
});

describe('確かめたときの名前がない人', () => {
  it('サーバーが混ぜた「編集できる」人は、選べず、何も送らない', async () => {
    const { server, aoi, id, home } = await family();
    const stranger = crypto.randomUUID();
    server.tamper = (it) => {
      const [, second] = it.members;
      if (!second) return it;
      return { ...it, members: [...it.members, { ...second, accountId: stranger }] };
    };
    const roster = structuredClone(home.roster);
    await aoi.refresh();
    expect(aoi.household.members.at(-1)).toMatchObject({ confirmed: 'no', confirmedName: null });
    await aoi.change({ kind: 'choose-successor', household: id, member: stranger });
    expect(aoi.households.state().problem).toBe('member-unverified');
    expect(server.sent('chooseSuccessor')).toEqual([]);
    expect(home.roster).toEqual(roster);
  });

  it('選ばれた後で申し出ていないうちに、選ばれた人が抜けたら、選んだことは消える', async () => {
    const { aoi, sora, home, id } = await family();
    await choose(aoi, sora);
    await offer(sora);
    await sora.households.quit(id);
    await aoi.refresh();
    expect(home).toMatchObject({ successor: null, takeover: null });
    expect(aoi.household).toMatchObject({ successor: null, offer: null });
  });
});
