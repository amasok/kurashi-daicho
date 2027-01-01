// オーナーの引き継ぎ (docs/takeover.md)。名前は架空のもの
import { describe, expect, it } from 'vitest';
import {
  admit,
  choose,
  complete,
  DAY,
  family,
  offer,
  rotate,
  takeOver,
  waitForTakeover,
} from './support/family.ts';
import { Tab } from './support/household-tab.ts';

describe('あとを頼む人を選ぶ', () => {
  it('選んだ人を全員に見せ、オーナーは替わらない。名前はサーバーに見えない', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    expect(aoi.households.state().done).toMatchObject({ people: ['そら'] });
    for (const tab of [aoi, sora, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({
        successor: { accountId: sora.accountId, name: 'そら', isSelf: tab === sora },
        offer: null,
      });
      expect(tab.keysOf(id)?.manager).toMatchObject({ account: aoi.accountId, term: 1 });
    }
    expect(home).toMatchObject({ managerId: aoi.accountId, successor: sora.accountId });
    expect(JSON.stringify(server.sent('chooseSuccessor'))).not.toContain('そら');
  });

  it('選び直しと、取り消しができる', async () => {
    const { aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await choose(aoi, umi);
    expect(aoi.household.successor?.name).toBe('うみ');
    await choose(aoi, null);
    expect(aoi.household.successor).toBeNull();
    expect(home.successor).toBeNull();
    await umi.refresh();
    expect(umi.household.successor).toBeNull();
  });

  it('「見るだけ」の人と、オーナー自身は選べない', async () => {
    const { server, aoi, id } = await family();
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい', 'view');
    await aoi.refresh();
    for (const member of [kai.accountId, aoi.accountId, 'someone']) {
      await aoi.change({ kind: 'choose-successor', household: id, member });
      expect(aoi.households.state().problem).not.toBeNull();
    }
    expect(server.sent('chooseSuccessor')).toEqual([]);
  });

  it('オーナーでなければ選べない', async () => {
    const { sora, umi, id } = await family();
    await sora.change({ kind: 'choose-successor', household: id, member: umi.accountId });
    expect(sora.households.state().problem).toBe('not-allowed');
  });

  it('応答だけが届かなければ、同じ内容を送り直す', async () => {
    const { server, aoi, sora, id } = await family();
    server.lose('chooseSuccessor');
    await aoi.change({ kind: 'choose-successor', household: id, member: sora.accountId });
    expect(aoi.households.state().sending).toMatchObject({ step: 'unknown' });
    await aoi.households.retry();
    await aoi.idle();
    const [first, again] = server.sent('chooseSuccessor');
    expect(again).toEqual(first);
    expect(aoi.household.successor?.name).toBe('そら');
  });
});

describe('選んだ人を、次の名簿に書き写す', () => {
  it('人が入っても、鍵を入れ替えても続き、後から入った人にも見える', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    expect(kai.household.successor?.name).toBe('そら');
    await aoi.refresh();
    await rotate(aoi, [sora, kai], [umi]);
    expect(aoi.households.state().problem).toBeNull();
    expect(home.successor).toBe(sora.accountId);
    for (const tab of [aoi, sora, kai]) {
      await tab.refresh();
      expect(tab.household.successor?.name).toBe('そら');
    }
  });

  it('選んだ人を外すと、選んでいないことになる', async () => {
    const { aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await rotate(aoi, [umi], [sora]);
    expect(aoi.households.state().problem).toBeNull();
    expect(home.successor).toBeNull();
    expect(aoi.household.successor).toBeNull();
  });

  it('権限を下げた人は、名簿に残っていても書き写さない', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    await aoi.households.lower(id, sora.accountId);
    await aoi.refresh();
    expect(aoi.household.successor).toBeNull();
    await aoi.change({ kind: 'raise', household: id, member: sora.accountId });
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    expect(home.successor).toBeNull();
    await umi.refresh();
    expect(umi.household.successor).toBeNull();
  });

  it('サーバーが別の人だと言っても、次の名簿に入れない', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    server.tamper = (it) => ({ ...it, successor: umi.accountId });
    await aoi.refresh();
    expect(aoi.household.successor).toBeNull();
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    expect(home.roster?.successor).toBeUndefined();
  });

  it('サーバーが、選ぶ前の古い名簿を返しても、前に選んだ人を書き写さない', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    const old = structuredClone(home.roster);
    await choose(aoi, umi);
    const seal = old?.seals.find((it) => it.accountId === aoi.accountId)?.seal ?? null;
    server.tamper = (it) => ({
      ...it,
      successor: sora.accountId,
      roster: it.managerId && old && it.roster ? { ...it.roster, ...old, seal } : it.roster,
    });
    await aoi.refresh();
    expect(aoi.household.successor).toBeNull();
  });
});

describe('申し出る', () => {
  it('知らせが送れてから 30 日を待つ。ほかの人にも見える', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await offer(sora);
    expect(sora.household.offer).toMatchObject({ step: 'notifying', at: null });
    server.sendNotice(home);
    const readyAt = server.time + 30 * DAY;
    for (const tab of [sora, umi]) {
      await tab.refresh();
      expect(tab.household.offer).toMatchObject({ step: 'waiting', at: readyAt });
    }
    server.time = readyAt - 1;
    await sora.refresh();
    await complete(sora);
    expect(sora.households.state().problem).toBe('not-found');
    expect(home.handoverMessages).toEqual([]);
    server.time = readyAt;
    await sora.refresh();
    expect(sora.household.offer).toMatchObject({ step: 'ready', at: readyAt + 30 * DAY });
    server.time = readyAt + 30 * DAY;
    await sora.refresh();
    expect(sora.household.offer).toMatchObject({ step: 'expired' });
  });

  it('知らせを 7 日送れなければ終わり、もう一度申し出られる', async () => {
    const { server, aoi, sora } = await family();
    await choose(aoi, sora);
    await offer(sora);
    server.time += 7 * DAY;
    await sora.refresh();
    expect(sora.household.offer).toMatchObject({ step: 'unsent' });
    await offer(sora);
    expect(sora.household.offer).toMatchObject({ step: 'notifying' });
  });

  it('オーナーが開くと取りやめになり、7 日たつと、また申し出られる', async () => {
    const { server, aoi, sora, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    const { offer: made, successor } = sora.household;
    await aoi.refresh();
    expect(aoi.household.offer).toMatchObject({ step: 'cancelled', isNew: true });
    // 画面を受け取り直す前に押しても、替わらない
    await sora.change({
      ...{ kind: 'complete-takeover', household: sora.household.id },
      ...{ request: made?.id ?? '', people: successor?.people ?? [] },
    });
    expect(sora.households.state().problem).toBe('not-found');
    expect(server.sent('completeTakeover')).toEqual([]);
    expect(home.managerId).toBe(aoi.accountId);
    // 申し出てから 30 日たっているので、次は待たずに申し出られる
    await sora.refresh();
    expect(sora.household.offer).toMatchObject({ step: 'cancelled', at: null });
    await offer(sora);
    await aoi.refresh();
    await sora.refresh();
    expect(sora.household.offer).toMatchObject({ step: 'cancelled', at: server.time + 7 * DAY });
  });

  it('選ばれていない人は、申し出られない', async () => {
    const { server, aoi, sora, umi, id } = await family();
    await choose(aoi, sora);
    await umi.refresh();
    await umi.change({ kind: 'offer-takeover', household: id });
    expect(umi.households.state().problem).toBe('household-changed');
    // サーバーが、選ばれたと偽っても同じ
    const { accountId } = umi;
    server.tamper = (it) => ({ ...it, successor: accountId });
    await umi.refresh();
    expect(umi.household.successor).toBeNull();
    await umi.change({ kind: 'offer-takeover', household: id });
    expect(umi.households.state().problem).toBe('household-changed');
    expect(server.sent('requestTakeover')).toEqual([]);
  });

  it('オーナーのアカウントがなければ、7 日で替えられ、入れ替えの印が残る', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    server.loseOwner(home);
    await offer(sora);
    expect(sora.household.offer).toMatchObject({ step: 'waiting', at: server.time + 7 * DAY });
    server.time += 7 * DAY;
    await sora.refresh();
    await complete(sora);
    expect(sora.households.state()).toMatchObject({ problem: null });
    expect(sora.household).toMatchObject({ role: 'manager', needsNewKey: true });
    await rotate(sora, [umi]);
    expect(sora.households.state().problem).toBeNull();
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
  });
});

describe('替わる', () => {
  it('ほかの人と前のオーナーは、聞かれずに受け取る。名前は、前のオーナーが確かめたもの', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    // 名札は、あとから変えられる
    await sora.households.rename(id, 'household-member', 'あおい');
    await takeOver(server, home, sora);
    for (const tab of [aoi, sora, umi]) {
      await tab.refresh();
      expect(tab.household).toMatchObject({ keys: 'open', successor: null, offer: null });
      expect(tab.household.members.every(({ confirmed }) => confirmed === 'yes')).toBe(true);
      expect(tab.keysOf(id)).toMatchObject({
        manager: { account: sora.accountId, term: 2 },
        former: [{ account: aoi.accountId, term: 1, lastKeyVersion: 1 }],
      });
    }
    expect((await umi.notices())?.[0]).toMatchObject({ kind: 'taken-over', name: 'そら' });
    expect(aoi.household).toMatchObject({ role: 'edit', takenOverBy: 'そら' });
    expect(umi.household.takenOverBy).toBeNull();
  });

  it('新しいオーナーの控えと名簿が続けて書かれ、外す・入れ替える・選ぶができる', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    expect(home.roster).toMatchObject({ term: 2 });
    expect(home.members[1]).toMatchObject({ notes: { term: 2 } });
    expect(sora.household.members.map(({ confirmedName }) => confirmedName)).toContain('うみ');
    await choose(sora, umi);
    await rotate(sora, [umi], [aoi]);
    expect(sora.households.state().problem).toBeNull();
    await umi.refresh();
    expect(umi.household).toMatchObject({ keys: 'open', successor: { isSelf: true } });
    expect(umi.keysOf(id)?.vault?.keyVersion).toBe(2);
  });

  it('応答だけが届かなければ、同じ内容を送り直して確かめる', async () => {
    const { server, aoi, sora, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.lose('completeTakeover');
    await complete(sora);
    expect(sora.households.state().sending).toMatchObject({ step: 'unknown' });
    await sora.households.retry();
    await sora.idle();
    const [first, again] = server.sent('completeTakeover');
    expect(again).toEqual(first);
    expect(home.handoverMessages).toHaveLength(3);
    expect(sora.household).toMatchObject({ keys: 'open', role: 'manager' });
  });

  it('替わった直後に控えを書けなくても、次に鍵を開けば続く', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.fail('rewrap');
    await complete(sora);
    expect(sora.households.state()).toMatchObject({
      problem: null,
      done: { kind: 'complete-takeover' },
    });
    await sora.change({ kind: 'open' });
    expect(home.roster).toMatchObject({ term: 2 });
    await rotate(sora, [umi], [aoi]);
    expect(sora.households.state().problem).toBeNull();
  });

  it('控えを書けないまま、先にあとを頼む人を選んでも、管理を続けられる', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    server.fail('rewrap');
    await complete(sora);
    server.fail('rewrap');
    await choose(sora, umi);
    expect(home.members[1]).toMatchObject({ notes: { term: 1 } });
    await rotate(sora, [umi], [aoi]);
    expect(sora.households.state().problem).toBeNull();
    expect(home).toMatchObject({ keyVersion: 2, successor: umi.accountId });
  });

  it('画面で見せた人と違うか、名簿にいない人がいれば、替えない', async () => {
    const { server, aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    const { successor } = sora.household;
    await umi.households.quit(umi.household.id);
    await sora.change({
      ...{ kind: 'complete-takeover', household: sora.household.id },
      ...{ request: home.takeover?.id ?? '', people: successor?.people ?? [] },
    });
    expect(sora.households.state().problem).toBe('household-changed');
    server.tamper = (it) => {
      const [first] = it.members;
      if (!first) return it;
      return { ...it, members: [...it.members, { ...first, accountId: crypto.randomUUID() }] };
    };
    await sora.refresh();
    expect(sora.household.successor?.people.map(({ isListed }) => isListed)).toContain(false);
    await complete(sora);
    expect(sora.households.state().problem).toBe('member-unverified');
    expect(server.sent('completeTakeover')).toEqual([]);
  });

  it('つながらない間に、引き継ぎと譲るのが続いても、順にたどる', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    await aoi.refresh();
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(sora, kai, 'かい');
    await sora.refresh();
    await rotate(sora, [aoi, umi], [kai]);
    await choose(sora, aoi);
    await takeOver(server, home, aoi);
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
    expect(umi.keysOf(id)).toMatchObject({
      manager: { account: aoi.accountId, term: 3 },
      former: [
        { term: 1, lastKeyVersion: 1 },
        { term: 2, lastKeyVersion: 2 },
      ],
      vault: { keyVersion: 2, previous: [{ keyVersion: 1 }] },
    });
    const second = await umi.another();
    expect(second.household.keys).toBe('open');
  });

  it('替わって鍵も入れ替わった後に、はじめて開く端末でも受け取れる', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    await rotate(sora, [umi], [aoi]);
    expect(sora.households.state().problem).toBeNull();
    const fresh = await umi.another();
    expect(fresh.household.keys).toBe('open');
    expect(fresh.keysOf(id)).toMatchObject({
      manager: { account: sora.accountId, term: 2 },
      vault: { keyVersion: 2, previous: [{ keyVersion: 1 }] },
    });
  });
});
