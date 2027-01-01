// 引き継ぎを受け取る端末を壊しにいく (docs/takeover.md の「ほかの人の端末」の 5 つの確かめ)。名前は架空のもの
import {
  type Contact,
  createExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  generateAccountKey,
  handoverKeyFor,
  sealHandover,
  sealRoster,
  recordKeyFromVaultKey,
  sealTakeover,
  type Successor,
} from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import type {
  HandoverMessage,
  StoredHousehold,
} from '../src/contexts/household/application/ports.ts';
import { admit, choose, family, rotate, takeOver, waitForTakeover } from './support/family.ts';
import type { Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

type Family = Awaited<ReturnType<typeof family>>;

const messageTo = (home: Home, to: Tab): HandoverMessage =>
  home.handoverMessages.find(({ accountId }) => accountId === to.accountId) ??
  expect.fail('伝言がない');

const flip = (bytes: Uint8Array<ArrayBuffer>, at = 30) =>
  bytes.map((byte, index) => (index === at ? byte ^ 1 : byte));

/** 止まって、前のオーナーの鍵を使い続けている */
function expectUnmoved(tab: Tab, { id, aoi }: Family, keyVersion = 1) {
  expect(tab.household.keys).toBe('owner-changed');
  expect(tab.keysOf(id)).toMatchObject({
    manager: { account: aoi.accountId, term: 1 },
    vault: { keyVersion },
  });
  expect(tab.keysOf(id)?.former).toBeUndefined();
}

/** そらが引き継いだ。うみはまだ受け取っていない */
async function taken() {
  const made = await family();
  const { server, aoi, sora, umi, home } = made;
  await choose(aoi, sora);
  await takeOver(server, home, sora);
  return { ...made, message: messageTo(home, umi) };
}

type Made = Awaited<ReturnType<typeof taken>>;
type Proof = NonNullable<HandoverMessage['takeover']>;

/** 端末が持つ鍵で、その人の代わりに何でも作れる相手 */
const own = (tab: Tab, id: string) => {
  const { exchange, vault } = tab.keysOf(id) ?? expect.fail('鍵がない');
  if (!vault) throw new Error('鍵がない');
  return { exchange, vault, contact: { account: tab.accountId, publicKey: exchange.publicKey } };
};

/** `author` が作った、`to` への引き継ぎの伝言 */
async function sealAs(
  { id }: Pick<Made, 'id'>,
  author: Tab,
  to: Tab,
  claimed: Contact = own(author, id).contact,
) {
  const key = await handoverKeyFor(own(author, id).exchange, own(to, id).contact.publicKey);
  const context = { vault: id, recipient: to.accountId, term: 2, keyVersion: 1 };
  return sealTakeover(key, context, claimed, [claimed]);
}

/** オーナーの鍵を持たない人が、オーナーの ID をかたって作った名簿と、`to` への印 */
async function forgedRoster(
  { id, home, aoi }: Pick<Made, 'id' | 'home' | 'aoi'>,
  to: Tab,
  heir: Tab,
) {
  const wrapping = await exchangeWrappingKeyFromAccountKey(generateAccountKey());
  const { keyPair } = await createExchangeKeyPair(wrapping, aoi.accountId);
  const { vault, contact } = own(heir, id);
  const successor: Successor = { ...contact, name: 'うみ' };
  const people = [
    { account: aoi.accountId, publicKey: keyPair.publicKey },
    own(to, id).contact,
    successor,
  ];
  const version = (home.roster?.version ?? 0) + 1;
  const { roster, seals } = await sealRoster(
    await recordKeyFromVaultKey(vault.key),
    { account: aoi.accountId, keyPair },
    { vault: id, keyVersion: 1, term: 1, version },
    people,
    successor,
  );
  const seal = seals.find(({ account }) => account === to.accountId)?.seal;
  if (!seal) throw new Error('印がない');
  return { version, term: 1, keyVersion: 1, content: roster, seal };
}

const withProof = (message: HandoverMessage, change: (proof: Proof) => Proof): HandoverMessage => {
  if (!message.takeover) throw new Error('引き継ぎの伝言ではない');
  return { ...message, takeover: change(message.takeover) };
};

describe('5 つの確かめを、1 つずつ破る', () => {
  type Break = (made: Made) => Promise<HandoverMessage> | HandoverMessage;
  it.each<[string, Break]>([
    [
      '1: 名簿の代が、いまのオーナーの代と違う',
      ({ message }) =>
        withProof(message, (proof) => ({ ...proof, roster: { ...proof.roster, term: 2 } })),
    ],
    [
      '3: 名簿の鍵の版が、伝言と違う',
      ({ message }) =>
        withProof(message, (proof) => ({ ...proof, roster: { ...proof.roster, keyVersion: 2 } })),
    ],
    [
      '4: 印が、ほかの人の分',
      ({ message, home, aoi }) => {
        const other = messageTo(home, aoi).takeover ?? expect.fail('引き継ぎの伝言ではない');
        return withProof(message, (proof) => ({
          ...proof,
          roster: { ...proof.roster, seal: other.roster.seal },
        }));
      },
    ],
    [
      '4: 名簿が書き換わっている',
      ({ message }) =>
        withProof(message, (proof) => ({
          ...proof,
          roster: { ...proof.roster, content: flip(proof.roster.content) },
        })),
    ],
    [
      '4: 前のオーナーの鍵ではなく、ほかの鍵で印を付けた名簿',
      async (made) => {
        const roster = await forgedRoster(made, made.umi, made.sora);
        return withProof(made.message, (proof) => ({ ...proof, roster }));
      },
    ],
    [
      '5: 選ばれていない、前のオーナーが作った伝言',
      async (made) => ({ ...made.message, content: await sealAs(made, made.aoi, made.umi) }),
    ],
    [
      '5: 選ばれた人が、別の人をオーナーだと書いた伝言',
      async (made) => ({
        ...made.message,
        content: await sealAs(made, made.sora, made.umi, own(made.aoi, made.id).contact),
      }),
    ],
    [
      '5: 伝言が書き換わっている',
      ({ message }) => ({ ...message, content: flip(message.content) }),
    ],
    ['伝言の代が違う', ({ message }) => ({ ...message, term: 3 })],
    ['譲る伝言に見せる', ({ message }) => ({ ...message, takeover: null })],
  ])('%s', async (_, broken) => {
    const made = await taken();
    const { server, umi } = made;
    const message = await broken(made);
    server.tamper = (it) => ({ ...it, handoverMessages: [message] });
    await umi.refresh();
    expectUnmoved(umi, made);
    await umi.change({ kind: 'open' });
    expectUnmoved(umi, made);
    // 本物が届けば、続けられる
    server.tamper = null;
    await umi.refresh();
    expect(umi.household.keys).toBe('open');
  });

  it('2: 見たことのあるものより前の名簿では、前に選ばれた人が替われない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    await choose(aoi, sora);
    await umi.refresh();
    const old = structuredClone(home);
    await choose(aoi, null);
    await umi.refresh();
    Object.assign(home, old);
    await takeOver(server, home, sora);
    await umi.refresh();
    expectUnmoved(umi, made);
    await umi.change({ kind: 'open' });
    expectUnmoved(umi, made);
  });

  it('3: 前の版の鍵の名簿では、前に選ばれた人が替われない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, home } = made;
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    await choose(aoi, sora);
    const old = structuredClone(home);
    await rotate(aoi, [umi, kai], [sora]);
    // 新しい名簿を隠されて、名簿の古さでは気づけない
    server.tamper = (it) => ({ ...it, roster: null });
    await umi.refresh();
    server.tamper = null;
    expect(umi.keysOf(made.id)?.vault?.keyVersion).toBe(2);
    const late = structuredClone(home);
    Object.assign(home, old);
    await takeOver(server, home, sora);
    const message = messageTo(home, umi);
    Object.assign(home, late);
    server.tamper = (it) => ({
      ...it,
      ...{ managerId: message.managerId, term: 2, handoverMessages: [message] },
    });
    await umi.refresh();
    expectUnmoved(umi, made, 2);
    await umi.change({ kind: 'open' });
    expectUnmoved(umi, made, 2);
  });

  it('3: 持っていない版の鍵は、前のオーナーからの包みでなければ使わない', async () => {
    const made = await taken();
    const { server, umi, message } = made;
    for (const keyWrap of [
      null,
      { kind: 'member', wrap: flip(message.takeover?.keyWrap?.wrap ?? new Uint8Array(61)) },
    ] as const) {
      const broken = withProof({ ...message, keyVersion: 2 }, (proof) => ({
        ...{ keyWrap, roster: { ...proof.roster, keyVersion: 2 } },
      }));
      server.tamper = (it) => ({ ...it, keyVersion: 2, handoverMessages: [broken] });
      await umi.refresh();
      expect(umi.household.keys).not.toBe('open');
      expect(umi.keysOf(made.id)?.manager).toMatchObject({ account: made.aoi.accountId });
    }
  });
});

describe('選ばれていない人', () => {
  it('自分で名簿を作っても、ほかの人は受け取らない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, id } = made;
    await choose(aoi, sora);
    await umi.refresh();
    const roster = await forgedRoster(made, sora, umi);
    const content = await sealAs(made, umi, sora);
    const managerId = umi.accountId;
    server.tamper = (it) => ({
      ...it,
      ...{ managerId, term: 2 },
      handoverMessages: [
        { ...{ term: 2, managerId, keyVersion: 1, content }, takeover: { roster, keyWrap: null } },
      ],
    });
    await sora.refresh();
    expectUnmoved(sora, made);
    expect(sora.keysOf(id)?.vault?.keyVersion).toBe(1);
  });

  it('選ばれた人でも、譲る伝言では替われない', async () => {
    const made = await family();
    const { server, aoi, sora, umi, id } = made;
    await choose(aoi, sora);
    await umi.refresh();
    const { exchange, contact } = own(sora, id);
    const key = await handoverKeyFor(exchange, own(umi, id).contact.publicKey);
    const context = { vault: id, recipient: umi.accountId, term: 2, keyVersion: 1 };
    const content = await sealHandover(key, context, contact, [contact]);
    const managerId = sora.accountId;
    server.tamper = (it: StoredHousehold) => ({
      ...it,
      ...{ managerId, term: 2 },
      handoverMessages: [{ term: 2, managerId, keyVersion: 1, content, takeover: null }],
    });
    await umi.refresh();
    expectUnmoved(umi, made);
  });
});

describe('サーバーの嘘', () => {
  it('サーバーだけでは、替わったと見せられない', async () => {
    const made = await family();
    const { server, aoi, sora, umi } = made;
    await choose(aoi, sora);
    const managerId = sora.accountId;
    server.tamper = (it) => ({ ...it, managerId, term: 2, handoverMessages: [] });
    for (const tab of [aoi, umi]) {
      await tab.refresh();
      expectUnmoved(tab, made);
    }
  });

  it('ほかの人が替わったと言われても、伝言の中の人を見る', async () => {
    const made = await taken();
    const { server, umi } = made;
    const managerId = made.aoi.accountId;
    server.tamper = (it) => ({ ...it, managerId });
    await umi.refresh();
    expectUnmoved(umi, made);
  });

  it('前のオーナーの端末も、同じ確かめで受け取る', async () => {
    const made = await taken();
    const { server, aoi, home } = made;
    const mine = messageTo(home, aoi);
    server.tamper = (it) => ({
      ...it,
      handoverMessages: [{ ...mine, content: flip(mine.content) }],
    });
    await aoi.refresh();
    expectUnmoved(aoi, made);
    server.tamper = null;
    await aoi.refresh();
    expect(aoi.household).toMatchObject({ keys: 'open', takenOverBy: 'そら' });
  });

  it('替える人に古い名簿を見せても、替えない', async () => {
    const { aoi, sora, umi, home } = await family();
    await choose(aoi, sora);
    await sora.refresh();
    const old = structuredClone(home);
    await choose(aoi, umi);
    await sora.refresh();
    expect(sora.household.successor?.name).toBe('うみ');
    Object.assign(home, old);
    await sora.refresh();
    expect(sora.household.successor).toBeNull();
    await sora.change({ kind: 'offer-takeover', household: sora.household.id });
    expect(sora.households.state().problem).toBe('household-changed');
  });

  it('知らせの中の名前は信じず、確かめた名前を出す', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    await choose(aoi, sora);
    await waitForTakeover(server, home, sora);
    await sora.households.rename(id, 'household-member', 'うみ');
    await sora.refresh();
    const { offer: made, successor } = sora.household;
    await sora.change({
      ...{ kind: 'complete-takeover', household: id },
      ...{ request: made?.id ?? '', people: successor?.people ?? [] },
    });
    await umi.refresh();
    expect((await umi.notices())?.[0]).toMatchObject({ kind: 'taken-over', name: 'そら' });
  });
});

describe('オーナーの 2 つの端末', () => {
  /** 端末を足すと、前のログインは切れるので、使うたびに入り直す */
  async function two(tab: Tab) {
    const { server } = tab.browser;
    const before = server.session;
    const second = await tab.another();
    const after = server.session;
    return {
      second,
      useFirst: () => (server.session = before),
      useSecond: () => (server.session = after),
    };
  }

  it('片方で取り消すと、もう片方も、前に選んだ人の引き継ぎを断る', async () => {
    const made = await family();
    const { server, aoi, sora, home } = made;
    await choose(aoi, sora);
    const { second, useFirst, useSecond } = await two(aoi);
    expect(second.household.successor?.name).toBe('そら');
    const old = structuredClone(home);
    useFirst();
    await choose(aoi, null);
    useSecond();
    await second.refresh();
    Object.assign(home, old);
    await takeOver(server, home, sora);
    await second.refresh();
    expectUnmoved(second, made);
  });

  it('D1 を戻した後に引き継がれても、譲ったのを見た古い端末が続けられる', async () => {
    const { server, aoi, sora, umi, id, home } = await family();
    const before = structuredClone(home);
    await choose(aoi, sora);
    await takeOver(server, home, sora);
    await aoi.refresh();
    expect(aoi.keysOf(id)?.seen).toHaveProperty('roster:2');
    server.restore(home, before, 2);
    const { second, useFirst } = await two(aoi);
    await rotate(second, [sora, umi]);
    await choose(second, umi);
    await umi.refresh();
    if (umi.household.keys === 'owner-returned') {
      expect(await umi.households.trustReturned(id, aoi.accountId)).toBeNull();
    }
    await takeOver(server, home, umi);
    useFirst();
    await aoi.refresh();
    await aoi.change({ kind: 'open' });
    expect(aoi.household.keys).toBe('open');
    expect(aoi.keysOf(id)?.manager.account).toBe(umi.accountId);
  });

  it.each([
    ['かい', null],
    ['そら', 'household-changed'],
  ])('もう片方で認めた人の名札が%sなら、鍵を開いて比べる', async (label, problem) => {
    const { server, aoi } = await family();
    const { second, useFirst, useSecond } = await two(aoi);
    useFirst();
    const kai = await Tab.signUp(server, 'kai@example.com');
    await admit(aoi, kai, 'かい');
    await kai.households.rename(aoi.household.id, 'household-member', label);
    useSecond();
    await second.refresh();
    const shown = () =>
      second.household.members.find(({ accountId }) => accountId === kai.accountId);
    expect(shown()).toMatchObject({ confirmed: 'unknown', confirmedName: null });
    const household = second.household.id;
    await second.change({ kind: 'choose-successor', household, member: kai.accountId });
    expect(second.households.state().problem).toBe(problem);
    expect(server.sent('chooseSuccessor')).toHaveLength(problem ? 0 : 1);
    expect(shown()).toMatchObject({ confirmed: 'yes', confirmedName: 'かい' });
    await second.change({ kind: 'choose-successor', household, member: kai.accountId });
    expect(second.household.successor?.name).toBe('かい');
  });
});
