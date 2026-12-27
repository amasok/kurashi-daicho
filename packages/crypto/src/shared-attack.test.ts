// 段 5-5 で足した形の、取り違え・すり替え・使い回しを断る
import { describe, expect, it } from 'vitest';
import type { Bytes } from './bytes.ts';
import {
  type ConfirmedContact,
  type ContactsContext,
  MAX_CONTACTS,
  openContacts,
  rememberContact,
  sealContacts,
} from './contacts.ts';
import { encodeContact } from './content.ts';
import {
  exchangeWrappingKeyFromAccountKey,
  inviteKeyFromSecret,
  notesKeyFromAccountKey,
  sharedWrappingKeyFromAccountKey,
  wrappingKeyFromAccountKey,
} from './derive.ts';
import {
  type DirectInvite,
  type DirectInviteContext,
  openDirectInvite,
  sealDirectInvite,
} from './direct-invite.ts';
import {
  createExchangeKeyPair,
  directInviteKeyFor,
  directInviteKeyFrom,
  type ExchangePublicKey,
  handoverKeyFrom,
  memberKeyFor,
  memberKeyFrom,
  rosterSealKeyFor,
  rosterSealKeyFrom,
  toExchangePublicKey,
} from './exchange.ts';
import { knownKeyPairs, knownPublicKeys } from './household-known-values.ts';
import { type HouseholdInvite, openInvite, sealInvite } from './invite.ts';
import { openNotes, sealNotes } from './notes.ts';
import { recordAdditionalData, recordKeyFromVaultKey } from './record.ts';
import { openRoster, type RosterContext, sealRoster } from './roster.ts';
import { seal } from './seal.ts';
import { type AccountKey, importVaultKey, type InviteSecret, type VaultKey } from './secrets.ts';
import { flip, sequence } from './test-support.ts';
import { unwrapSecret, wrapSecret } from './wrap.ts';

const FAILED = 'decryption-failed';
const INVALID = 'invalid-input';

const accountKey = (first = 0) => sequence(32, first) as AccountKey;
const vaultKey = () => sequence(32, 0x40) as VaultKey;
const recordKey = async (key = vaultKey()) => recordKeyFromVaultKey(await importVaultKey(key));
const json = (content: unknown) => new TextEncoder().encode(JSON.stringify(content));

const manager = { account: 'account-manager', publicKey: knownPublicKeys.manager };
const member = { account: 'account-member', publicKey: knownPublicKeys.member };

async function createPair() {
  const key = await exchangeWrappingKeyFromAccountKey(accountKey());
  return (await createExchangeKeyPair(key, 'account-other')).keyPair;
}

/** 曲線の上にない点、長さ違い、圧縮した形、x だけ・y だけを替えたもの */
const badPoints: [string, () => ExchangePublicKey][] = [
  ['y が違う', () => toExchangePublicKey(flip(member.publicKey, 64))],
  ['x が違う', () => toExchangePublicKey(flip(member.publicKey, 1))],
  ['すべて 0', () => toExchangePublicKey(Uint8Array.of(4, ...new Uint8Array(64)))],
  ['体の大きさを超える', () => toExchangePublicKey(new Uint8Array(65).fill(0xff).fill(4, 0, 1))],
  ['短い', () => member.publicKey.slice(0, 64) as ExchangePublicKey],
  ['長い', () => new Uint8Array([...member.publicKey, 0]) as ExchangePublicKey],
  ['空', () => new Uint8Array() as ExchangePublicKey],
  ['圧縮した形', () => Uint8Array.of(2, ...member.publicKey.slice(1, 33)) as ExchangePublicKey],
];

describe('公開鍵', () => {
  it.each(badPoints)('%s点からは、名前の招待の鍵も名簿の印の鍵も作らない', async (_, bad) => {
    const pairs = await knownKeyPairs();
    for (const derive of [
      () => directInviteKeyFor(pairs.manager, bad()),
      () => directInviteKeyFrom(bad(), pairs.member),
      () => rosterSealKeyFor(pairs.manager, bad()),
      () => rosterSealKeyFrom(bad(), pairs.member),
    ]) {
      await expect((async () => derive())()).rejects.toThrow(INVALID);
    }
  });

  it('曲線にない公開鍵の人がいる名簿は作らない', async () => {
    const pairs = await knownKeyPairs();
    const publicKey = toExchangePublicKey(flip(member.publicKey, 64));
    await expect(
      sealRoster(
        await recordKey(),
        { account: manager.account, keyPair: pairs.manager },
        { vault: 'vault-1', keyVersion: 1, term: 1, version: 1 },
        [manager, { ...member, publicKey }],
      ),
    ).rejects.toThrow(INVALID);
  });
});

describe('共有の包み', () => {
  const context = { account: 'account-1', target: 'vault-1', version: 1 };

  it('自分だけの保管庫の包みとして開かない。逆も同じ', async () => {
    const shared = await sharedWrappingKeyFromAccountKey(accountKey());
    const own = await wrappingKeyFromAccountKey(accountKey());
    const wrappedShared = await wrapSecret(shared, context, vaultKey());
    const wrappedOwn = await wrapSecret(own, context, vaultKey());
    expect(wrappedShared).toHaveLength(61);
    expect(await unwrapSecret(shared, context, wrappedShared)).toEqual(vaultKey());
    await expect(unwrapSecret(own, context, wrappedShared)).rejects.toThrow(FAILED);
    await expect(unwrapSecret(shared, context, wrappedOwn)).rejects.toThrow(FAILED);
    // 鍵が同じでも、種類の名前だけで分かれる
    await expect(
      unwrapSecret({ kind: 'vault', key: shared.key }, context, wrappedShared),
    ).rejects.toThrow(FAILED);
    await expect(
      unwrapSecret({ kind: 'shared', key: own.key }, context, wrappedOwn),
    ).rejects.toThrow(FAILED);
  });

  it('別の人・保管庫・版・AK のものと、オーナーから届いた包みを断る', async () => {
    const shared = await sharedWrappingKeyFromAccountKey(accountKey());
    const wrapped = await wrapSecret(shared, context, vaultKey());
    for (const other of [
      { ...context, account: 'account-2' },
      { ...context, target: 'vault-2' },
      { ...context, version: 2 },
    ]) {
      await expect(unwrapSecret(shared, other, wrapped)).rejects.toThrow(FAILED);
    }
    await expect(
      unwrapSecret(await sharedWrappingKeyFromAccountKey(accountKey(1)), context, wrapped),
    ).rejects.toThrow(FAILED);
    const pairs = await knownKeyPairs();
    const received = await memberKeyFrom(manager.publicKey, pairs.member);
    await expect(unwrapSecret(received, context, wrapped)).rejects.toThrow(FAILED);
  });
});

describe('リンクの招待の権限', () => {
  const context = { vault: 'vault-1', keyVersion: 1, invite: 'invite-1' };
  const invite: HouseholdInvite = {
    household: 'みどり荘',
    manager: { ...manager, name: 'あおい', term: 1 },
  };
  const inviteKey = () => inviteKeyFromSecret(sequence(32, 3) as InviteSecret);

  it.each(['view', 'edit'] as const)('%s を渡す', async (role) => {
    const key = await inviteKey();
    const sealed = await sealInvite(key, context, { ...invite, role });
    expect(await openInvite(key, context, sealed)).toEqual({ ...invite, role });
  });

  it('権限のない前の招待には、権限を付けて返さない', async () => {
    const key = await inviteKey();
    const opened = await openInvite(key, context, await sealInvite(key, context, invite));
    expect(opened).not.toHaveProperty('role');
  });

  it.each([null, '', 'manager', 'VIEW', 1, true, ['edit'], {}])(
    '知らない権限 %j は、作らず、開かない',
    async (role) => {
      const key = await inviteKey();
      await expect(sealInvite(key, context, { ...invite, role } as never)).rejects.toThrow(INVALID);
      const data = recordAdditionalData({
        vault: 'vault-1',
        keyVersion: 1,
        type: 'household-invite',
        id: 'invite-1',
        version: 1,
      });
      const content = json({
        format: 1,
        vault: 'vault-1',
        household: 'みどり荘',
        manager: { ...encodeContact(manager), name: 'あおい', term: 1 },
        role,
      });
      await expect(openInvite(key, context, await seal(key.key, data, content))).rejects.toThrow(
        INVALID,
      );
    },
  );
});

describe('控えの「招待中」', () => {
  const context = { vault: 'vault-1', account: 'account-manager', version: 1 };
  const managers = [{ ...manager, term: 1 }];

  it('付けた人だけに残る', async () => {
    const key = await notesKeyFromAccountKey(accountKey());
    const other = { ...member, account: 'account-other' };
    const notes = { managers, members: [{ ...member, isInvited: true as const }, other] };
    expect(await openNotes(key, context, await sealNotes(key, context, notes))).toEqual(notes);
  });

  it.each([null, false, 0, 'true', {}])(
    '印が %j なら、受けた人とみなさず断る',
    async (isInvited) => {
      const key = await notesKeyFromAccountKey(accountKey());
      const data = recordAdditionalData({
        vault: 'vault-1',
        keyVersion: 1,
        type: 'household-notes',
        id: 'account-manager',
        version: 1,
      });
      const content = json({
        format: 1,
        managers: [{ ...encodeContact(manager), term: 1 }],
        members: [{ ...encodeContact(member), isInvited }],
      });
      await expect(openNotes(key, context, await seal(key.key, data, content))).rejects.toThrow(
        INVALID,
      );
    },
  );
});

describe('相手の控え', () => {
  const context: ContactsContext = { vault: 'vault-own', account: 'account-manager', version: 2 };
  const contact: ConfirmedContact = { ...member, name: 'そら', confirmedAt: 1000 };
  const numbered = (index: number): ConfirmedContact => ({
    ...contact,
    account: `account-${String(index)}`,
    confirmedAt: index,
  });
  const notesKey = () => notesKeyFromAccountKey(accountKey());

  it('だれもいない控えと、上限までの控えを、置いて戻す', async () => {
    const key = await notesKey();
    const full = Array.from({ length: MAX_CONTACTS }, (_, index) => numbered(index + 1));
    for (const contacts of [[], [contact], full]) {
      const sealed = await sealContacts(key, context, contacts);
      expect(await openContacts(key, context, sealed)).toEqual(contacts);
    }
    await expect(sealContacts(key, context, [...full, contact])).rejects.toThrow(INVALID);
  });

  it('別の人・保管庫・版・AK のものと、書き換えたものを断る', async () => {
    const key = await notesKey();
    const sealed = await sealContacts(key, context, [contact]);
    for (const attempt of [
      () => openContacts(key, { ...context, account: 'account-2' }, sealed),
      () => openContacts(key, { ...context, vault: 'vault-1' }, sealed),
      () => openContacts(key, { ...context, version: 1 }, sealed),
      async () => openContacts(await notesKeyFromAccountKey(accountKey(1)), context, sealed),
      () => openContacts(key, context, flip(sealed, 40)),
    ]) {
      await expect(attempt()).rejects.toThrow(FAILED);
    }
  });

  it('保管庫の控えを相手の控えとして、相手の控えを保管庫の控えとして開かない', async () => {
    const key = await notesKey();
    const notes = await sealNotes(key, context, { managers: [{ ...manager, term: 1 }] });
    await expect(openContacts(key, context, notes)).rejects.toThrow(FAILED);
    const contacts = await sealContacts(key, context, [contact]);
    await expect(openNotes(key, context, contacts)).rejects.toThrow(FAILED);
  });

  it.each<[string, ConfirmedContact[]]>([
    ['同じ人が 2 度ある', [contact, contact]],
    ['自分がいる', [{ ...contact, account: 'account-manager' }]],
    ['名前がない', [{ ...contact, name: '' }]],
    ['日時が 0', [{ ...contact, confirmedAt: 0 }]],
    ['日時が整数でない', [{ ...contact, confirmedAt: 1.5 }]],
    ['日時が無限', [{ ...contact, confirmedAt: Infinity }]],
  ])('%s控えは作らない', async (_, contacts) => {
    await expect(sealContacts(await notesKey(), context, contacts)).rejects.toThrow(INVALID);
  });

  it.each([
    {},
    { contacts: {} },
    { contacts: [null] },
    { contacts: [{ ...encodeContact(member), name: 'そら' }] },
    { contacts: [{ ...encodeContact(member), name: 'そら', confirmedAt: '1000' }] },
    { contacts: [{ account: 'account-member', name: 'そら', confirmedAt: 1000 }] },
  ])('開けても、形の違う中身 %j を断る', async (content) => {
    const key = await notesKey();
    const data = recordAdditionalData({
      vault: 'vault-own',
      keyVersion: 1,
      type: 'contacts',
      id: 'account-manager',
      version: 2,
    });
    const sealed = await seal(key.key, data, json({ format: 1, ...content }));
    await expect(openContacts(key, context, sealed)).rejects.toThrow(INVALID);
  });

  it('確かめ直した人は 1 人のまま新しくし、50 人を超えたら、いちばん古い人を外す', () => {
    const renamed = { ...contact, name: 'うみ', confirmedAt: 2000 };
    expect(rememberContact('account-manager', [contact], renamed)).toEqual([renamed]);

    // 並びではなく日時で選ぶ
    const full = Array.from({ length: MAX_CONTACTS }, (_, index) => numbered(MAX_CONTACTS - index));
    const kept = rememberContact('account-manager', full, contact);
    expect(kept).toHaveLength(MAX_CONTACTS);
    expect(kept).toContainEqual(contact);
    expect(kept.map(({ account }) => account)).not.toContain('account-1');
    expect(
      rememberContact('account-manager', full, { ...numbered(7), confirmedAt: 9000 }),
    ).toHaveLength(MAX_CONTACTS);
    // 時計が戻っていても、いま確かめた人は残る
    expect(
      rememberContact('account-manager', full, { ...contact, confirmedAt: 1 }).at(-1)?.account,
    ).toBe('account-member');
  });

  it('自分は足さない', () => {
    expect(() => rememberContact(contact.account, [], contact)).toThrow(INVALID);
  });

  it('同じ人の公開鍵が違えば、書き換えない', () => {
    const swapped = { ...contact, publicKey: manager.publicKey };
    expect(() => rememberContact('account-manager', [contact], swapped)).toThrow(INVALID);
  });
});

describe('名前の招待', () => {
  const context: DirectInviteContext = {
    vault: 'vault-1',
    keyVersion: 3,
    invite: 'invite-1',
    manager: 'account-manager',
    recipient: 'account-member',
  };
  const invite: DirectInvite = {
    household: 'みどり荘',
    manager: { name: 'あおい', term: 1 },
    role: 'view',
    expiresAt: 5000,
  };
  const content = {
    format: 1,
    vault: 'vault-1',
    household: 'みどり荘',
    manager: { account: 'account-manager', name: 'あおい', term: 1 },
    recipient: 'account-member',
    role: 'view',
    expiresAt: 5000,
  };
  async function keys() {
    const pairs = await knownKeyPairs();
    return {
      pairs,
      sending: await directInviteKeyFor(pairs.manager, member.publicKey),
      receiving: await directInviteKeyFrom(manager.publicKey, pairs.member),
    };
  }

  it('宛先の人だけが開ける', async () => {
    const { sending, receiving } = await keys();
    const sealed = await sealDirectInvite(sending, context, invite);
    expect(await openDirectInvite(receiving, context, sealed, 4999)).toEqual(invite);
    const other = await directInviteKeyFrom(manager.publicKey, await createPair());
    await expect(openDirectInvite(other, context, sealed, 4999)).rejects.toThrow(FAILED);
  });

  it('期限を過ぎたら、ちょうどの時刻から断る。時刻が数でないときも断る', async () => {
    const { sending, receiving } = await keys();
    const sealed = await sealDirectInvite(sending, context, invite);
    for (const now of [5000, 5001, NaN, Infinity]) {
      await expect(openDirectInvite(receiving, context, sealed, now)).rejects.toThrow('expired');
    }
  });

  it.each<[string, Partial<DirectInviteContext>, string]>([
    ['保管庫', { vault: 'vault-2' }, FAILED],
    ['鍵の版', { keyVersion: 4 }, FAILED],
    ['招待', { invite: 'invite-2' }, FAILED],
    ['招いた人', { manager: 'account-other' }, INVALID],
    ['宛先', { recipient: 'account-other' }, INVALID],
  ])('%s を替えると断る', async (_, change, code) => {
    const { sending, receiving } = await keys();
    const sealed = await sealDirectInvite(sending, context, invite);
    await expect(openDirectInvite(receiving, { ...context, ...change }, sealed, 1)).rejects.toThrow(
      code,
    );
  });

  it('控えにない人・逆向きの鍵で作った招待と、書き換えた招待を断る', async () => {
    const { pairs, sending, receiving } = await keys();
    for (const forger of [
      await directInviteKeyFor(await createPair(), member.publicKey),
      await directInviteKeyFor(pairs.member, manager.publicKey),
    ]) {
      const forged = await sealDirectInvite(forger, context, invite);
      await expect(openDirectInvite(receiving, context, forged, 1)).rejects.toThrow(FAILED);
    }
    const sealed = await sealDirectInvite(sending, context, invite);
    for (let index = 1; index < sealed.length; index++) {
      await expect(openDirectInvite(receiving, context, flip(sealed, index), 1)).rejects.toThrow(
        FAILED,
      );
    }
  });

  it('同じ 2 人の、ほかの用途の鍵では開けない', async () => {
    const { pairs, sending } = await keys();
    const sealed = await sealDirectInvite(sending, context, invite);
    for (const { key } of [
      await memberKeyFrom(manager.publicKey, pairs.member),
      await handoverKeyFrom(manager.publicKey, pairs.member),
      await rosterSealKeyFrom(manager.publicKey, pairs.member),
    ]) {
      await expect(
        openDirectInvite({ kind: 'direct-invite', key }, context, sealed, 1),
      ).rejects.toThrow(FAILED);
    }
  });

  it.each([
    { vault: 'vault-2' },
    { vault: undefined },
    { household: '' },
    { manager: undefined },
    { manager: { name: 'あおい', term: 1 } },
    { manager: { ...content.manager, term: 0 } },
    { recipient: undefined },
    { role: undefined },
    { role: 'manager' },
    { expiresAt: undefined },
    { expiresAt: '5000' },
    { expiresAt: 0 },
    { expiresAt: 2 ** 53 },
  ])('開けても、中身が %j なら断る', async (change) => {
    const { sending, receiving } = await keys();
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 3,
      type: 'household-direct-invite',
      id: 'invite-1',
      version: 1,
    });
    const sealed = await seal(sending.key, data, json({ ...content, ...change }));
    await expect(openDirectInvite(receiving, context, sealed, 1)).rejects.toThrow(INVALID);
  });

  it('決まりに合わない招待は作らない', async () => {
    const { sending } = await keys();
    for (const wrong of [
      { ...invite, household: '' },
      { ...invite, role: 'manager' },
      { ...invite, expiresAt: NaN },
      { ...invite, manager: { name: 'あおい', term: 0 } },
    ]) {
      await expect(sealDirectInvite(sending, context, wrong as DirectInvite)).rejects.toThrow(
        INVALID,
      );
    }
  });
});

describe('名簿', () => {
  const context: RosterContext = { vault: 'vault-1', keyVersion: 3, term: 2, version: 4 };

  async function household() {
    const pairs = await knownKeyPairs();
    const other = await createPair();
    const members = [manager, member, { account: 'account-other', publicKey: other.publicKey }];
    const owner = { account: 'account-manager', keyPair: pairs.manager };
    const key = await recordKey();
    const { roster, seals } = await sealRoster(key, owner, context, members);
    const sealOf = (account: string): Bytes => {
      const found = seals.find((one) => one.account === account);
      if (!found) throw new Error('印がない');
      return found.seal;
    };
    return {
      pairs,
      other,
      members,
      owner,
      key,
      seals,
      own: { roster, seal: sealOf('account-member') },
      others: { roster, seal: sealOf('account-other') },
      sealKey: await rosterSealKeyFrom(manager.publicKey, pairs.member),
    };
  }
  const asMember = { ...context, recipient: 'account-member' };

  it('オーナーのほかの全員が、自分の印で、全員の公開鍵を確かめられる', async () => {
    const { key, sealKey, own, others, other, members, seals } = await household();
    expect(seals.map(({ account }) => account)).toEqual(['account-member', 'account-other']);
    expect(seals.every((one) => one.seal.length === 61)).toBe(true);
    expect(await openRoster(key, sealKey, asMember, own)).toEqual(members);
    const otherKey = await rosterSealKeyFrom(manager.publicKey, other);
    const asOther = { ...context, recipient: 'account-other' };
    expect(await openRoster(key, otherKey, asOther, others)).toEqual(members);
  });

  it('VK を持つだけの人が、人を足した名簿を断る', async () => {
    const { pairs, key, sealKey, own, members } = await household();
    const forger = { account: 'account-member', keyPair: pairs.member };
    const added = { account: 'account-added', publicKey: manager.publicKey };
    const forged = await sealRoster(key, forger, context, [...members, added]);
    await expect(
      openRoster(key, sealKey, asMember, { ...own, roster: forged.roster }),
    ).rejects.toThrow(INVALID);
    // 自分の鍵で付けた印は、オーナーの印として開かない
    const stranger = { account: 'account-other', keyPair: await createPair() };
    const swapped = [member, { account: 'account-other', publicKey: stranger.keyPair.publicKey }];
    const { roster, seals } = await sealRoster(key, stranger, context, swapped);
    const [first] = seals;
    if (!first) throw new Error('印がない');
    await expect(openRoster(key, sealKey, asMember, { roster, seal: first.seal })).rejects.toThrow(
      FAILED,
    );
  });

  it.each<[string, Partial<typeof asMember>]>([
    ['保管庫', { vault: 'vault-2' }],
    ['鍵の版', { keyVersion: 4 }],
    ['代', { term: 3 }],
    ['名簿の版', { version: 5 }],
    ['受け取る人', { recipient: 'account-other' }],
  ])('%s を替えると断る', async (_, change) => {
    const { key, sealKey, own } = await household();
    await expect(openRoster(key, sealKey, { ...asMember, ...change }, own)).rejects.toThrow(FAILED);
  });

  it('前の版の名簿と印を、どちらか片方でも両方でも、新しい版として出せない', async () => {
    const { key, owner, sealKey, own, members } = await household();
    const next = { ...context, version: 5 };
    const newer = await sealRoster(key, owner, next, members.slice(0, 2));
    const newSeal = newer.seals[0]?.seal ?? new Uint8Array();
    const asNext = { ...next, recipient: 'account-member' };
    for (const mixed of [
      own,
      { roster: own.roster, seal: newSeal },
      { roster: newer.roster, seal: own.seal },
    ]) {
      await expect(openRoster(key, sealKey, asNext, mixed)).rejects.toThrow(FAILED);
    }
  });

  it('ほかの人の印、名簿と印の入れ替え、書き換えを断る', async () => {
    const { key, sealKey, own, others } = await household();
    await expect(openRoster(key, sealKey, asMember, others)).rejects.toThrow(FAILED);
    await expect(
      openRoster(key, sealKey, asMember, { roster: own.seal, seal: own.roster }),
    ).rejects.toThrow();
    for (const changed of [
      { ...own, roster: flip(own.roster, 30) },
      { ...own, seal: flip(own.seal, 30) },
    ]) {
      await expect(openRoster(key, sealKey, asMember, changed)).rejects.toThrow(FAILED);
    }
    for (const length of [0, 60]) {
      await expect(
        openRoster(key, sealKey, asMember, { ...own, seal: own.seal.slice(0, length) }),
      ).rejects.toThrow(INVALID);
    }
  });

  it('別の VK と、同じ 2 人のほかの用途の鍵では開けない', async () => {
    const { pairs, key, sealKey, own } = await household();
    const otherVault = await recordKey(sequence(32) as VaultKey);
    await expect(openRoster(otherVault, sealKey, asMember, own)).rejects.toThrow(FAILED);
    for (const { key: wrong } of [
      await memberKeyFrom(manager.publicKey, pairs.member),
      await handoverKeyFrom(manager.publicKey, pairs.member),
      await directInviteKeyFrom(manager.publicKey, pairs.member),
      await rosterSealKeyFrom(member.publicKey, pairs.manager),
    ]) {
      await expect(
        openRoster(key, { kind: 'roster-seal', key: wrong }, asMember, own),
      ).rejects.toThrow(FAILED);
    }
  });

  it('オーナーがいない・オーナーの公開鍵が違う・同じ人が 2 度ある名簿は作らない', async () => {
    const { key, owner, members } = await household();
    for (const wrong of [
      [],
      [member],
      [{ ...manager, publicKey: member.publicKey }, member],
      [...members, member],
    ]) {
      await expect(sealRoster(key, owner, context, wrong)).rejects.toThrow(INVALID);
    }
  });

  it('待つ間に公開鍵を書き換えても、渡したときの名簿と印になる', async () => {
    const { key, owner, sealKey } = await household();
    const publicKey = new Uint8Array(member.publicKey) as ExchangePublicKey;
    const pending = sealRoster(key, owner, context, [manager, { ...member, publicKey }]);
    publicKey.fill(0);
    const { roster, seals } = await pending;
    const sealed = { roster, seal: seals[0]?.seal ?? new Uint8Array() };
    expect(await openRoster(key, sealKey, asMember, sealed)).toEqual([manager, member]);
  });

  it('オーナーの引き継ぎ: 名簿で知った公開鍵だけで、新しいオーナーから VK を受け取れる', async () => {
    const { pairs, key, sealKey, own, other } = await household();
    const roster = await openRoster(key, sealKey, asMember, own);
    const next = roster.find(({ account }) => account === 'account-other');
    const recipient = roster.find(({ account }) => account === 'account-member');
    if (!next || !recipient) throw new Error('名簿にいない');

    const wrapContext = { account: 'account-member', target: 'vault-1', version: 4 };
    const wrapped = await wrapSecret(
      await memberKeyFor(other, recipient.publicKey),
      wrapContext,
      vaultKey(),
    );
    const receiving = await memberKeyFrom(next.publicKey, pairs.member);
    expect(await unwrapSecret(receiving, wrapContext, wrapped)).toEqual(vaultKey());
  });
});
