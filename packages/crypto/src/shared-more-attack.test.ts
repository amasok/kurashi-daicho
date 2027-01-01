// 段 5-5 の形の続き。種類の総当たり、開けても形のおかしい中身、待つ間の書き換え、
// 名簿と印の使い回し、相手の控えの境目
import { describe, expect, it } from 'vitest';
import { encodeBase64Url } from './base64-url.ts';
import { type Bytes, sha256 } from './bytes.ts';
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
  wrappingKeyFromAgentToken,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from './derive.ts';
import {
  type DirectInvite,
  type DirectInviteContext,
  openDirectInvite,
  sealDirectInvite,
} from './direct-invite.ts';
import { CryptoError } from './error.ts';
import {
  createExchangeKeyPair,
  directInviteKeyFor,
  directInviteKeyFrom,
  handoverKeyFor,
  handoverKeyFrom,
  memberKeyFor,
  memberKeyFrom,
  rosterSealKeyFor,
  rosterSealKeyFrom,
} from './exchange.ts';
import { knownKeyPairs, knownPublicKeys } from './household-known-values.ts';
import { openInviteSecret, openNotes, sealInviteSecret, sealNotes } from './notes.ts';
import { openPreviousKey, sealPreviousKey } from './previous-key.ts';
import {
  decryptRecord,
  encryptRecord,
  recordAdditionalData,
  recordKeyFromVaultKey,
} from './record.ts';
import { openRoster, type RosterContext, sealRoster } from './roster.ts';
import { open, seal } from './seal.ts';
import {
  type AccountKey,
  type AgentToken,
  importVaultKey,
  type InviteSecret,
  type PrfOutput,
  type RecoveryKey,
  type VaultKey,
} from './secrets.ts';
import { sequence } from './test-support.ts';
import { unwrapSecret, wrapSecret } from './wrap.ts';

const FAILED = 'decryption-failed';
const INVALID = 'invalid-input';

const accountKey = () => sequence(32) as AccountKey;
const vaultKey = () => sequence(32, 0x40) as VaultKey;
const recordKey = async (key = vaultKey()) => recordKeyFromVaultKey(await importVaultKey(key));
const notesKey = () => notesKeyFromAccountKey(accountKey());
const utf8 = (text: string) => new TextEncoder().encode(text);

const manager = { account: 'account-manager', publicKey: knownPublicKeys.manager };
const member = { account: 'account-member', publicKey: knownPublicKeys.member };
const publicKey = encodeBase64Url(knownPublicKeys.member);
const contact: ConfirmedContact = { ...member, name: 'そら', confirmedAt: 1000 };

const contactsContext: ContactsContext = {
  vault: 'vault-own',
  account: 'account-manager',
  version: 1,
};
const directContext: DirectInviteContext = {
  vault: 'vault-1',
  keyVersion: 1,
  invite: 'invite-1',
  manager: 'account-manager',
  recipient: 'account-member',
};
const directInvite: DirectInvite = {
  household: 'みどり荘',
  manager: { name: 'あおい', term: 1 },
  role: 'view',
  expiresAt: 5000,
};
const rosterContext: RosterContext = { vault: 'vault-1', keyVersion: 2, term: 1, version: 1 };
const asMember = { ...rosterContext, recipient: 'account-member' };

/** 大きいバッファの中ほどに置いた写し。前後は 0xaa で埋める */
function inside<Type extends Uint8Array>(bytes: Type): Type {
  const buffer = new Uint8Array(bytes.length + 200).fill(0xaa);
  buffer.set(bytes, 100);
  return buffer.subarray(100, 100 + bytes.length) as Uint8Array as Type;
}

/** どの鍵で暗号化したものも、同じ番号の鍵だけで開く */
async function expectDistinct(keys: readonly CryptoKey[]) {
  const data = utf8('same-place');
  for (const [from, key] of keys.entries()) {
    const sealed = await seal(key, data, sequence(32));
    for (const [to, other] of keys.entries()) {
      const opened = open(other, data, sealed);
      if (from === to) await expect(opened).resolves.toEqual(sequence(32));
      else await expect(opened).rejects.toThrow(FAILED);
    }
  }
}

describe('種類の取り違えの総当たり', () => {
  it('同じ 32 バイトから導く鍵は、用途が違えばすべて別', async () => {
    const secret = sequence(32);
    await expectDistinct(
      await Promise.all(
        [
          wrappingKeyFromPrf(secret as PrfOutput),
          wrappingKeyFromRecoveryKey(secret as RecoveryKey),
          wrappingKeyFromAccountKey(secret as AccountKey),
          wrappingKeyFromAgentToken(secret as AgentToken),
          exchangeWrappingKeyFromAccountKey(secret as AccountKey),
          sharedWrappingKeyFromAccountKey(secret as AccountKey),
          notesKeyFromAccountKey(secret as AccountKey),
          inviteKeyFromSecret(secret as InviteSecret),
        ].map(async (derived) => (await derived).key),
      ),
    );
  });

  it('2 人だけの鍵は、4 つの用途と 2 つの向きで、8 つとも別', async () => {
    const pairs = await knownKeyPairs();
    const toMember = [memberKeyFor, handoverKeyFor, directInviteKeyFor, rosterSealKeyFor].map(
      (derive) => derive(pairs.manager, member.publicKey),
    );
    const toManager = [memberKeyFor, handoverKeyFor, directInviteKeyFor, rosterSealKeyFor].map(
      (derive) => derive(pairs.member, manager.publicKey),
    );
    await expectDistinct(
      await Promise.all([...toMember, ...toManager].map(async (derived) => (await derived).key)),
    );
  });

  it('2 人だけの鍵は、送る側と受け取る側で、用途ごとに同じになる', async () => {
    const pairs = await knownKeyPairs();
    const data = utf8('same-place');
    for (const [send, receive] of [
      [memberKeyFor, memberKeyFrom],
      [handoverKeyFor, handoverKeyFrom],
      [directInviteKeyFor, directInviteKeyFrom],
      [rosterSealKeyFor, rosterSealKeyFrom],
    ] as const) {
      const sending = await send(pairs.manager, member.publicKey);
      const receiving = await receive(manager.publicKey, pairs.member);
      const sealed = await seal(sending.key, data, sequence(32));
      expect(await open(receiving.key, data, sealed)).toEqual(sequence(32));
    }
  });

  it('控えの鍵の 3 種類は、場所がそろっていても、ほかの種類として開かない', async () => {
    const key = await notesKey();
    // 認証データの保管庫・ID・版をそろえて、違いを種類だけにする
    const place = { vault: 'vault-1', account: 'account-manager', version: 1 };
    const secretPlace = { vault: 'vault-1', invite: 'account-manager' };
    const sealed = [
      await sealNotes(key, place, { managers: [{ ...manager, term: 1 }] }),
      await sealInviteSecret(key, secretPlace, sequence(32) as InviteSecret),
      await sealContacts(key, place, [contact]),
    ];
    const openers = [
      (bytes: Bytes) => openNotes(key, place, bytes),
      (bytes: Bytes) => openInviteSecret(key, secretPlace, bytes),
      (bytes: Bytes) => openContacts(key, place, bytes),
    ];
    for (const [from, bytes] of sealed.entries()) {
      for (const [to, opener] of openers.entries()) {
        if (from === to) await expect(opener(bytes)).resolves.toBeDefined();
        // 招待の秘密は 32 バイトでないと、開く前に断る
        else await expect(opener(bytes)).rejects.toThrow(to === 1 ? INVALID : FAILED);
      }
    }
  });

  const recordTypes = [
    'household',
    'household-member',
    'household-event',
    'previous-key',
    'household-roster',
  ];
  const recordPlace = (type: string) => ({
    vault: 'vault-1',
    keyVersion: 2,
    type,
    id: 'vault-1',
    version: 1,
  });

  it.each(recordTypes)('VK の %s の記録は、ほかの種類として開かない', async (type) => {
    const key = await recordKey();
    const sealed = await encryptRecord(key, recordPlace(type), sequence(32));
    for (const other of recordTypes) {
      const opened = decryptRecord(key, recordPlace(other), sealed);
      if (other === type) await expect(opened).resolves.toEqual(sequence(32));
      else await expect(opened).rejects.toThrow(FAILED);
    }
  });

  it('名簿と同じ中身を別の種類で暗号化しても、印が正しくても、名簿として開かない', async () => {
    const pairs = await knownKeyPairs();
    const key = await recordKey();
    const content = utf8(JSON.stringify({ format: 1, members: [encodeContact(member)] }));
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    const forged = await sealWithDigest(content);
    for (const type of recordTypes.filter((one) => one !== 'household-roster')) {
      const roster = await encryptRecord(key, recordPlace(type), content);
      await expect(
        openRoster(key, sealKey, asMember, { roster, seal: forged.seal }),
      ).rejects.toThrow(FAILED);
    }
  });

  it('名簿と前の版の鍵を、互いの開き方で開かない', async () => {
    const pairs = await knownKeyPairs();
    const key = await recordKey();
    const previousPlace = { vault: 'vault-1', keyVersion: 2, previousVersion: 1 };
    const previous = await sealPreviousKey(key, previousPlace, vaultKey());
    const { roster, seals } = await sealRoster(
      key,
      { account: manager.account, keyPair: pairs.manager },
      rosterContext,
      [manager, member],
    );
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    const own = { roster: previous, seal: seals[0]?.seal ?? new Uint8Array() };
    await expect(openRoster(key, sealKey, asMember, own)).rejects.toThrow(FAILED);
    await expect(openPreviousKey(key, previousPlace, roster)).rejects.toThrow(INVALID);
  });
});

/** 正しい鍵の組のオーナーが、好きなバイト列を名簿にして、正しい印を付けたもの */
async function sealWithDigest(content: Bytes, context: RosterContext = rosterContext) {
  const pairs = await knownKeyPairs();
  const key = await recordKey();
  const sealKey = await rosterSealKeyFor(pairs.manager, member.publicKey);
  return {
    roster: await encryptRecord(
      key,
      {
        vault: context.vault,
        keyVersion: context.keyVersion,
        type: 'household-roster',
        id: context.vault,
        version: context.version,
      },
      content,
    ),
    seal: await seal(
      sealKey.key,
      recordAdditionalData({
        vault: context.vault,
        keyVersion: context.term,
        type: 'household-roster-seal',
        id: 'account-member',
        version: context.version,
      }),
      await sha256(content),
    ),
  };
}

/** 正しい鍵と場所で、好きな中身を暗号化して開かせる */
const openers = {
  contacts: async (plaintext: Bytes) => {
    const key = await notesKey();
    const data = recordAdditionalData({
      vault: 'vault-own',
      keyVersion: 1,
      type: 'contacts',
      id: 'account-manager',
      version: 1,
    });
    return openContacts(key, contactsContext, await seal(key.key, data, plaintext));
  },
  direct: async (plaintext: Bytes) => {
    const pairs = await knownKeyPairs();
    const key = await directInviteKeyFor(pairs.manager, member.publicKey);
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-direct-invite',
      id: 'invite-1',
      version: 1,
    });
    return openDirectInvite(key, directContext, await seal(key.key, data, plaintext), 1);
  },
  roster: async (plaintext: Bytes) => {
    const pairs = await knownKeyPairs();
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    return openRoster(await recordKey(), sealKey, asMember, await sealWithDigest(plaintext));
  },
};

const listed = { account: 'account-member', publicKey };
const valid = {
  contacts: { format: 1, contacts: [{ ...listed, name: 'ひみつ', confirmedAt: 1000 }] },
  direct: {
    format: 1,
    vault: 'vault-1',
    household: 'ひみつ荘',
    manager: { account: 'account-manager', name: 'ひみつ', term: 1 },
    recipient: 'account-member',
    role: 'view',
    expiresAt: 5000,
  },
  roster: { format: 1, members: [listed] },
};
type Kind = keyof typeof valid;
const KINDS = Object.keys(valid) as Kind[];

async function refused(kind: Kind, plaintext: string | Bytes) {
  const bytes = typeof plaintext === 'string' ? utf8(plaintext) : plaintext;
  const error: unknown = await openers[kind](bytes).then(
    () => 'opened',
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CryptoError);
  const { code, message, cause } = error as CryptoError;
  expect(['invalid-input', 'unsupported-format']).toContain(code);
  expect(message).toBe(code);
  expect(cause).toBeUndefined();
  expect(Object.keys(error as object).sort()).toEqual(['code', 'name']);
}

describe('段 5-5 の形の、開けてもおかしい中身', () => {
  it.each(KINDS)('%s: 正しい中身は開ける', async (kind) => {
    await expect(openers[kind](utf8(JSON.stringify(valid[kind])))).resolves.toBeDefined();
  });

  it.each(KINDS)('%s: 壊れた JSON、壊れた UTF-8、違う形の版を断る', async (kind) => {
    const json = JSON.stringify(valid[kind]);
    for (const text of [
      json.slice(0, -1),
      `${json}ひみつ`,
      `[${json}]`,
      'null',
      '"ひみつ"',
      '1e999',
      '['.repeat(100_000),
      `${'['.repeat(100_000)}${']'.repeat(100_000)}`,
      json.replace('"format":1', '"format":2'),
      json.replace('"format":1', '"format":"1"'),
      // 同じ項目が 2 度あるときは後の値を読む
      `${json.slice(0, -1)},"format":2}`,
    ]) {
      await refused(kind, text);
    }
    await refused(kind, Uint8Array.of(0x7b, 0xff, 0x7d));
    const bytes = utf8(json);
    bytes[bytes.length - utf8(json.split('account-')[1] ?? '').length] = 0xff;
    await refused(kind, bytes);
  });

  it.each<[Kind, string, string]>([
    ['contacts', '}]}', '}],"contacts":"ひみつ"}'],
    ['contacts', '"confirmedAt":1000', '"confirmedAt":1000,"confirmedAt":-1'],
    ['contacts', '"confirmedAt":1000', '"confirmedAt":1e999'],
    ['contacts', '"confirmedAt":1000', `"confirmedAt":${'9'.repeat(400)}`],
    ['contacts', '"confirmedAt":1000', '"confirmedAt":9007199254740992'],
    ['direct', '"role":"view"', '"role":"view","role":"manager"'],
    ['direct', '"term":1', '"term":1e999'],
    ['direct', '"term":1', '"term":4294967296'],
    ['direct', '"expiresAt":5000', '"expiresAt":1e999'],
    ['direct', '"expiresAt":5000', '"expiresAt":9007199254740992'],
    ['direct', '"expiresAt":5000', '"expiresAt":-5000'],
    ['direct', '"expiresAt":5000', '"expiresAt":5000.5'],
    ['roster', '}]}', '}],"members":[]}'],
    ['roster', '"account":"account-member"', '"account":"account-member","account":"account-x"'],
  ])('%s: %s を %s にすると断る', async (kind, from, to) => {
    const json = JSON.stringify(valid[kind]);
    expect(json).toContain(from);
    await refused(kind, json.replace(from, to));
  });

  it.each(KINDS)('%s: `__proto__` に置いた値は読まず、原型も汚れない', async (kind) => {
    const json = JSON.stringify(valid[kind]);
    await refused(kind, `{"__proto__":${json}}`);
    await refused(kind, `{"format":1,"__proto__":${json}}`);
    const polluted = `${json.slice(0, -1)},"__proto__":{"polluted":"yes","role":"edit"}}`;
    const opened = await openers[kind](utf8(polluted));
    expect((opened as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it.each(KINDS)('%s: 知らない項目の深い入れ子は、開くか、CryptoError で断る', async (kind) => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const json = JSON.stringify(valid[kind]);
    const result = await openers[kind](utf8(`${json.slice(0, -1)},"extra":${deep}}`)).catch(
      (e: unknown) => e,
    );
    if (result instanceof Error) expect(result).toBeInstanceOf(CryptoError);
    else expect(result).not.toHaveProperty('extra');
  });

  const listOf = (items: unknown) => JSON.stringify({ format: 1, contacts: items });
  const entry = (account: string) => ({ ...listed, account, name: 'ひみつ', confirmedAt: 1 });

  it('contacts: 開けても、51 人・自分・同じ人が 2 度・おかしい要素は断る', async () => {
    const many = Array.from({ length: MAX_CONTACTS + 1 }, (_, i) => entry(`account-${String(i)}`));
    await expect(openers.contacts(utf8(listOf(many.slice(1))))).resolves.toHaveLength(MAX_CONTACTS);
    for (const items of [
      many,
      [entry('account-manager')],
      [entry('account-a'), entry('account-a')],
      ['ひみつ'],
      [[entry('account-a')]],
      [{ ...entry('account-a'), publicKey: `${publicKey}=` }],
      [{ ...entry('account-a'), name: '\ud800' }],
      { length: 1, 0: entry('account-a') },
    ]) {
      await refused('contacts', listOf(items));
    }
  });

  it('roster: 印が正しくても、受け取る人がいない・2 度いる・形のおかしい名簿は断る', async () => {
    for (const members of [
      [],
      [{ ...listed, account: 'account-other' }],
      [listed, listed],
      [listed, null],
      [{ ...listed, publicKey: publicKey.slice(1) }],
      { length: 1, 0: listed },
      undefined,
    ]) {
      await refused('roster', JSON.stringify({ format: 1, members }));
    }
  });

  it('切り詰めた・伸ばした・版の違う暗号文は、CryptoError で断る', async () => {
    const pairs = await knownKeyPairs();
    const key = await notesKey();
    const sending = await directInviteKeyFor(pairs.manager, member.publicKey);
    const contacts = await sealContacts(key, contactsContext, [contact]);
    const direct = await sealDirectInvite(sending, directContext, directInvite);
    const { roster, seals } = await sealRoster(
      await recordKey(),
      { account: manager.account, keyPair: pairs.manager },
      rosterContext,
      [manager, member],
    );
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    const record = await recordKey();
    const rosterSeal = seals[0]?.seal ?? new Uint8Array();
    const cases: [Bytes, (bytes: Bytes) => Promise<unknown>][] = [
      [contacts, (bytes) => openContacts(key, contactsContext, bytes)],
      [direct, (bytes) => openDirectInvite(sending, directContext, bytes, 1)],
      [
        roster,
        (bytes) => openRoster(record, sealKey, asMember, { roster: bytes, seal: rosterSeal }),
      ],
      [rosterSeal, (bytes) => openRoster(record, sealKey, asMember, { roster, seal: bytes })],
    ];
    for (const [sealed, attempt] of cases) {
      await expect(attempt(sealed)).resolves.toBeDefined();
      for (const wrong of [
        new Uint8Array(),
        sealed.slice(0, 1),
        sealed.slice(0, 29),
        sealed.slice(0, -1),
        new Uint8Array([...sealed, 0]),
        new Uint8Array([2, ...sealed.slice(1)]),
      ]) {
        await expect(attempt(wrong)).rejects.toBeInstanceOf(CryptoError);
      }
    }
  });
});

describe('段 5-5 の形で、渡したバイト列を待つ間に書き換える', () => {
  it('共有の包みの鍵は、AK を直後に 0 で埋めても同じになる', async () => {
    const secret = inside(accountKey());
    const pending = sharedWrappingKeyFromAccountKey(secret);
    secret.fill(0);
    const context = { account: 'account-1', target: 'vault-1', version: 1 };
    const wrapped = inside(await wrapSecret(await pending, context, vaultKey()));
    const receiving = await sharedWrappingKeyFromAccountKey(accountKey());
    const opened = unwrapSecret(receiving, context, wrapped);
    wrapped.fill(0);
    expect(await opened).toEqual(vaultKey());
  });

  it('名前の招待と名簿の鍵は、相手の公開鍵を直後に書き換えても同じになる', async () => {
    const pairs = await knownKeyPairs();
    const data = utf8('same-place');
    for (const [send, receive] of [
      [directInviteKeyFor, directInviteKeyFrom],
      [rosterSealKeyFor, rosterSealKeyFrom],
    ] as const) {
      const theirs = inside(member.publicKey);
      const pendingSend = send(pairs.manager, theirs);
      theirs.fill(0);
      const sender = inside(manager.publicKey);
      const pendingReceive = receive(sender, pairs.member);
      sender.fill(0);
      const sealed = await seal((await pendingSend).key, data, sequence(32));
      expect(await open((await pendingReceive).key, data, sealed)).toEqual(sequence(32));
    }
  });

  it('控えは、呼んだ後に公開鍵と並びを書き換えても、渡したときの中身になる', async () => {
    const key = await notesKey();
    const bytes = inside(member.publicKey);
    const contacts = [{ ...contact, publicKey: bytes }];
    const pendingContacts = sealContacts(key, contactsContext, contacts);
    const notesPlace = { vault: 'vault-1', account: 'account-manager', version: 1 };
    const members = [{ account: 'account-member', publicKey: bytes, isInvited: true as const }];
    const pendingNotes = sealNotes(key, notesPlace, {
      managers: [{ ...manager, term: 1 }],
      members,
    });
    bytes.fill(0);
    contacts.length = 0;
    members.length = 0;
    const sealed = inside(await pendingContacts);
    const opened = openContacts(key, contactsContext, sealed);
    sealed.fill(0);
    expect(await opened).toEqual([contact]);
    expect((await openNotes(key, notesPlace, await pendingNotes)).members).toEqual([
      { ...member, isInvited: true },
    ]);
  });

  it('名前の招待の暗号文を直後に 0 で埋めても開く', async () => {
    const pairs = await knownKeyPairs();
    const sending = await directInviteKeyFor(pairs.manager, member.publicKey);
    const sealed = inside(await sealDirectInvite(sending, directContext, directInvite));
    const pending = openDirectInvite(sending, directContext, sealed, 1);
    sealed.fill(0);
    expect(await pending).toEqual(directInvite);
  });

  it('名簿は、人の並びと、開くときの名簿と印を書き換えても、渡したときの値になる', async () => {
    const pairs = await knownKeyPairs();
    const key = await recordKey();
    const members = [
      { account: manager.account, publicKey: inside(manager.publicKey) },
      { account: member.account, publicKey: inside(member.publicKey) },
    ];
    const pending = sealRoster(
      key,
      { account: manager.account, keyPair: pairs.manager },
      rosterContext,
      members,
    );
    members.push({ account: 'account-added', publicKey: inside(member.publicKey) });
    const { roster, seals } = await pending;
    expect(seals.map(({ account }) => account)).toEqual(['account-member']);
    const sealed = { roster: inside(roster), seal: inside(seals[0]?.seal ?? new Uint8Array()) };
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    const opened = openRoster(key, sealKey, asMember, sealed);
    sealed.roster.fill(0);
    sealed.seal.fill(0);
    expect(await opened).toEqual({ members: [manager, member] });
  });

  it('名簿を作る間に、オーナーの鍵の組の公開鍵を書き換えても、印が付く', async () => {
    const pairs = await knownKeyPairs();
    const key = await recordKey();
    const own = inside(manager.publicKey);
    const pending = sealRoster(
      key,
      {
        account: manager.account,
        keyPair: { privateKey: pairs.manager.privateKey, publicKey: own },
      },
      rosterContext,
      [manager, member],
    );
    own.fill(0);
    const { roster, seals } = await pending;
    const sealKey = await rosterSealKeyFrom(manager.publicKey, pairs.member);
    const sealed = { roster, seal: seals[0]?.seal ?? new Uint8Array() };
    expect(await openRoster(key, sealKey, asMember, sealed)).toEqual({
      members: [manager, member],
    });
  });
});

describe('名簿と印の使い回し', () => {
  async function owned(context: RosterContext, members = [manager, member]) {
    const pairs = await knownKeyPairs();
    const key = await recordKey();
    const { roster, seals } = await sealRoster(
      key,
      { account: manager.account, keyPair: pairs.manager },
      context,
      members,
    );
    return {
      pairs,
      key,
      own: { roster, seal: seals[0]?.seal ?? new Uint8Array() },
      sealKey: await rosterSealKeyFrom(manager.publicKey, pairs.member),
    };
  }

  it('譲った後は、前のオーナーが新しい代を名乗って付けた印を、開かない', async () => {
    const { pairs, key, sealKey } = await owned(rosterContext);
    const next = await createExchangeKeyPair(
      await exchangeWrappingKeyFromAccountKey(accountKey()),
      'account-next',
    );
    const context = { ...rosterContext, term: 2, version: 2 };
    const former = await sealRoster(
      key,
      { account: manager.account, keyPair: pairs.manager },
      context,
      [manager, member],
    );
    const sealed = { roster: former.roster, seal: former.seals[0]?.seal ?? new Uint8Array() };
    const newOwnerKey = await rosterSealKeyFrom(next.keyPair.publicKey, pairs.member);
    const place = { ...context, recipient: 'account-member' };
    await expect(openRoster(key, newOwnerKey, place, sealed)).rejects.toThrow(FAILED);
    // 前のオーナーの公開鍵で開けば通るので、呼ぶ側が代に合う公開鍵を選ぶ
    expect((await openRoster(key, sealKey, place, sealed)).members).toHaveLength(2);
  });

  it('同じ人がオーナーに戻っても、前の代の名簿と印は、いまの代として出せない', async () => {
    const { key, sealKey, own } = await owned(rosterContext);
    await expect(openRoster(key, sealKey, { ...asMember, term: 3 }, own)).rejects.toThrow(FAILED);
  });

  it('同じ 2 人の、別の保管庫の名簿と印は、混ぜても丸ごとでも使えない', async () => {
    const here = await owned(rosterContext);
    const there = await owned({ ...rosterContext, vault: 'vault-2' });
    for (const mixed of [
      there.own,
      { roster: here.own.roster, seal: there.own.seal },
      { roster: there.own.roster, seal: here.own.seal },
    ]) {
      await expect(openRoster(here.key, here.sealKey, asMember, mixed)).rejects.toThrow(FAILED);
    }
  });

  it('VK を持つ人が、前の版の名簿をいまの版として暗号化し直しても、通らない', async () => {
    const old = await owned(rosterContext, [manager, member]);
    const context = { ...rosterContext, version: 2 };
    const added = { account: 'account-added', publicKey: member.publicKey };
    const current = await owned(context, [manager, member, added]);
    const place = { ...context, recipient: 'account-member' };
    const oldContent = await decryptRecord(
      old.key,
      { vault: 'vault-1', keyVersion: 2, type: 'household-roster', id: 'vault-1', version: 1 },
      old.own.roster,
    );
    const replayed = await encryptRecord(
      old.key,
      { vault: 'vault-1', keyVersion: 2, type: 'household-roster', id: 'vault-1', version: 2 },
      new Uint8Array(oldContent),
    );
    await expect(
      openRoster(old.key, old.sealKey, place, { roster: replayed, seal: old.own.seal }),
    ).rejects.toThrow(FAILED);
    await expect(
      openRoster(old.key, old.sealKey, place, { roster: replayed, seal: current.own.seal }),
    ).rejects.toThrow(INVALID);
  });

  it('同じ人の並びでも、書き方を変えた中身には、前の印が合わない', async () => {
    const { key, sealKey, own } = await owned(rosterContext);
    const data = {
      vault: 'vault-1',
      keyVersion: 2,
      type: 'household-roster',
      id: 'vault-1',
      version: 1,
    };
    const content = new TextDecoder().decode(await decryptRecord(key, data, own.roster));
    const roster = await encryptRecord(key, data, utf8(`${content} `));
    await expect(openRoster(key, sealKey, asMember, { ...own, roster })).rejects.toThrow(INVALID);
  });
});

describe('相手の控えの境目', () => {
  const numbered = (index: number, confirmedAt = index): ConfirmedContact => ({
    ...contact,
    account: `account-${String(index)}`,
    confirmedAt,
  });
  const many = (length: number, at?: number) =>
    Array.from({ length }, (_, index) => numbered(index + 1, at ?? index + 1));
  const accounts = (contacts: readonly ConfirmedContact[]) =>
    contacts.map(({ account }) => account);

  it.each([
    [MAX_CONTACTS - 1, MAX_CONTACTS, []],
    [MAX_CONTACTS, MAX_CONTACTS, ['account-1']],
    [MAX_CONTACTS + 1, MAX_CONTACTS, ['account-1', 'account-2']],
  ])('%i 人に 1 人足すと %i 人になり、古い人から外れる', async (before, after, dropped) => {
    const contacts = many(before);
    const added: ConfirmedContact = { ...contact, confirmedAt: 9000 };
    const kept = rememberContact('account-manager', contacts, added);
    expect(kept).toHaveLength(after);
    expect(accounts(kept)).toContain('account-member');
    expect(accounts(contacts).filter((one) => !accounts(kept).includes(one))).toEqual(dropped);
    expect(contacts).toEqual(many(before));
    const key = await notesKey();
    const sealed = await sealContacts(key, contactsContext, kept);
    expect(await openContacts(key, contactsContext, sealed)).toEqual(kept);
  });

  it('50 人いて、知っている人を確かめ直しても、だれも外れない', () => {
    const contacts = many(MAX_CONTACTS);
    for (const index of [1, 25, MAX_CONTACTS]) {
      const kept = rememberContact('account-manager', contacts, numbered(index, 9000));
      expect(accounts(kept).sort()).toEqual(accounts(contacts).sort());
    }
  });

  it('日時がすべて同じでも、足した人は残り、外れるのは 1 人', () => {
    const kept = rememberContact('account-manager', many(MAX_CONTACTS, 1000), contact);
    expect(kept).toHaveLength(MAX_CONTACTS);
    expect(new Set(accounts(kept)).size).toBe(MAX_CONTACTS);
    expect(kept.at(-1)).toEqual(contact);
  });
});
