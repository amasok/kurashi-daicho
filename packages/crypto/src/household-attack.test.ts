// 壊しにいく側のテスト。取り違え・すり替え、非同期の途中の書き換え、開けても形のおかしい中身
import { describe, expect, it } from 'vitest';
import { encodeBase64Url } from './base64-url.ts';
import type { Bytes } from './bytes.ts';
import {
  exchangeWrappingKeyFromAccountKey,
  inviteKeyFromSecret,
  notesKeyFromAccountKey,
  wrappingKeyFromAccountKey,
  wrappingKeyFromAgentToken,
} from './derive.ts';
import { CryptoError } from './error.ts';
import {
  createExchangeKeyPair,
  handoverKeyFor,
  handoverKeyFrom,
  memberKeyFor,
  memberKeyFrom,
  openExchangeKeyPair,
} from './exchange.ts';
import { type HandoverContext, openHandover, sealHandover } from './handover.ts';
import { knownKeyPairs, knownPublicKeys } from './household-known-values.ts';
import {
  openInvite,
  openRequest,
  parseInviteSecret,
  formatInviteSecret,
  sealInvite,
  sealRequest,
} from './invite.ts';
import { openInviteSecret, openNotes, sealInviteSecret, sealNotes } from './notes.ts';
import { openPreviousKey, sealPreviousKey } from './previous-key.ts';
import { encryptRecord, recordAdditionalData, recordKeyFromVaultKey } from './record.ts';
import { seal } from './seal.ts';
import {
  type AccountKey,
  type AgentToken,
  importVaultKey,
  type InviteSecret,
  type VaultKey,
} from './secrets.ts';
import { sequence } from './test-support.ts';
import { unwrapSecret, wrapSecret } from './wrap.ts';

const accountKey = () => sequence(32) as AccountKey;
const vaultKey = () => sequence(32, 0x40) as VaultKey;
const inviteKey = () => inviteKeyFromSecret(sequence(32, 3) as InviteSecret);
const notesKey = () => notesKeyFromAccountKey(accountKey());
const recordKey = async () => recordKeyFromVaultKey(await importVaultKey(vaultKey()));
const utf8 = (text: string) => new TextEncoder().encode(text);

/** 大きいバッファの中ほどに置いた写し。前後は 0xaa で埋める */
function inside(bytes: Uint8Array): Bytes {
  const buffer = new Uint8Array(bytes.length + 200).fill(0xaa);
  buffer.set(bytes, 100);
  return buffer.subarray(100, 100 + bytes.length);
}

const manager = { account: 'account-manager', publicKey: knownPublicKeys.manager };
const member = { account: 'account-member', publicKey: knownPublicKeys.member };
const inviteContext = { vault: 'vault-1', keyVersion: 1, invite: 'invite-1' };
const notesContext = { vault: 'vault-1', account: 'account-manager', version: 1 };
const handoverContext: HandoverContext = {
  vault: 'vault-1',
  recipient: 'account-member',
  term: 2,
  keyVersion: 1,
};
const memberContext = { account: 'account-member', target: 'vault-1', version: 1 };

describe('取り違え', () => {
  it('共有の VK の包みは、ほかの種類の包みの鍵で開かない。逆も同じ', async () => {
    const pairs = await knownKeyPairs();
    const memberKey = await memberKeyFrom(pairs.manager.publicKey, pairs.member);
    const others = [
      await wrappingKeyFromAccountKey(accountKey()),
      await wrappingKeyFromAgentToken(sequence(32) as AgentToken),
      await exchangeWrappingKeyFromAccountKey(accountKey()),
    ];
    const wrapped = await wrapSecret(
      await memberKeyFor(pairs.manager, pairs.member.publicKey),
      memberContext,
      vaultKey(),
    );
    for (const other of others) {
      await expect(unwrapSecret(other, memberContext, wrapped)).rejects.toThrow(
        'decryption-failed',
      );
      const forged = await wrapSecret(other, memberContext, vaultKey() as never);
      await expect(unwrapSecret(memberKey, memberContext, forged)).rejects.toThrow(
        'decryption-failed',
      );
    }
  });

  it('控え・招待の秘密・招待・申し込み・前の鍵は、種類の名前だけでも分かれる', async () => {
    // 同じ鍵と同じ場所を使っても、種類が違えば開かない
    const { key } = await notesKey();
    const sealed = await sealInviteSecret(
      { kind: 'notes', key },
      { vault: 'vault-1', invite: 'invite-1' },
      sequence(32) as InviteSecret,
    );
    await expect(openInvite({ kind: 'invite', key }, inviteContext, sealed)).rejects.toThrow(
      'decryption-failed',
    );
    await expect(openRequest({ kind: 'invite', key }, inviteContext, sealed)).rejects.toThrow(
      'decryption-failed',
    );
    await expect(
      openPreviousKey(
        { kind: 'record', key },
        { vault: 'invite-1', keyVersion: 2, previousVersion: 1 },
        sealed,
      ),
    ).rejects.toThrow('decryption-failed');
  });

  it.each(['household', 'household-member', 'household-event'])(
    '32 バイトの %s の記録を、前の版の鍵として開かない',
    async (type) => {
      const key = await recordKey();
      const context = { vault: 'vault-1', keyVersion: 2, previousVersion: 1 };
      const record = await encryptRecord(
        key,
        { vault: 'vault-1', keyVersion: 2, type, id: 'vault-1', version: 1 },
        sequence(32),
      );
      await expect(openPreviousKey(key, context, record)).rejects.toThrow('decryption-failed');
    },
  );

  it('引き継いだ後は、前のオーナーの包みと新しいオーナーの包みを取り違えない', async () => {
    const pairs = await knownKeyPairs();
    const next = await createExchangeKeyPair(
      await exchangeWrappingKeyFromAccountKey(accountKey()),
      'account-next',
    );
    const fromOld = await wrapSecret(
      await memberKeyFor(pairs.manager, pairs.member.publicKey),
      memberContext,
      vaultKey(),
    );
    const fromNew = await wrapSecret(
      await memberKeyFor(next.keyPair, pairs.member.publicKey),
      memberContext,
      vaultKey(),
    );
    const oldKey = await memberKeyFrom(pairs.manager.publicKey, pairs.member);
    const newKey = await memberKeyFrom(next.keyPair.publicKey, pairs.member);
    await expect(unwrapSecret(oldKey, memberContext, fromNew)).rejects.toThrow('decryption-failed');
    await expect(unwrapSecret(newKey, memberContext, fromOld)).rejects.toThrow('decryption-failed');
  });
});

describe('渡したバイト列を、待つ間に書き換える', () => {
  it('呼んだ直後に 0 で埋めても、渡したときの値で包み、開く', async () => {
    const pairs = await knownKeyPairs();
    const theirs = inside(pairs.member.publicKey) as typeof pairs.member.publicKey;
    const pendingKey = memberKeyFor(pairs.manager, theirs);
    theirs.fill(0);
    const sending = await pendingKey;

    const secret = inside(vaultKey()) as VaultKey;
    const pendingWrap = wrapSecret(sending, memberContext, secret);
    secret.fill(0);
    const wrapped = inside(await pendingWrap);

    const sender = inside(pairs.manager.publicKey) as typeof pairs.manager.publicKey;
    const pendingReceive = memberKeyFrom(sender, pairs.member);
    sender.fill(0);
    const receiving = await pendingReceive;

    const pendingOpen = unwrapSecret(receiving, memberContext, wrapped);
    wrapped.fill(0);
    expect(await pendingOpen).toEqual(vaultKey());
  });

  it('鍵の組の公開鍵と包みを書き換えても、確かめた値を返す', async () => {
    const wrapping = await exchangeWrappingKeyFromAccountKey(accountKey());
    const { keyPair, wrapped } = await createExchangeKeyPair(wrapping, 'account-1');
    const publicKey = inside(keyPair.publicKey) as typeof keyPair.publicKey;
    const blob = inside(wrapped);
    const pending = openExchangeKeyPair(wrapping, 'account-1', publicKey, blob);
    publicKey.fill(0);
    blob.fill(0);
    expect((await pending).publicKey).toEqual(keyPair.publicKey);
  });

  it('秘密・前の版の鍵・暗号文を 0 で埋めても、同じ値になる', async () => {
    const secret = inside(sequence(32, 9)) as InviteSecret;
    const pendingInviteKey = inviteKeyFromSecret(secret);
    secret.fill(0);
    const invite = await pendingInviteKey;
    const expected = await inviteKeyFromSecret(sequence(32, 9) as InviteSecret);
    const request = { ...member, name: 'そら' };
    const sealedRequest = inside(await sealRequest(invite, inviteContext, request));
    const pendingRequest = openRequest(expected, inviteContext, sealedRequest);
    sealedRequest.fill(0);
    expect(await pendingRequest).toEqual(request);

    const notes = await notesKey();
    const place = { vault: 'vault-1', invite: 'invite-1' };
    const inviteSecret = inside(sequence(32, 9)) as InviteSecret;
    const pendingSecret = sealInviteSecret(notes, place, inviteSecret);
    inviteSecret.fill(0);
    expect(await openInviteSecret(notes, place, inside(await pendingSecret))).toEqual(
      sequence(32, 9),
    );

    const key = await recordKey();
    const context = { vault: 'vault-1', keyVersion: 2, previousVersion: 1 };
    const previous = inside(vaultKey()) as VaultKey;
    const pendingPrevious = sealPreviousKey(key, context, previous);
    previous.fill(0);
    expect(await openPreviousKey(key, context, inside(await pendingPrevious))).toEqual(vaultKey());
  });

  it('招待・控え・伝言は、呼んだ後に公開鍵を書き換えても、渡したときの公開鍵が入る', async () => {
    const copy = () => inside(knownPublicKeys.member) as typeof member.publicKey;
    const invite = await inviteKey();
    const notes = await notesKey();
    const pairs = await knownKeyPairs();
    const handover = await handoverKeyFor(pairs.manager, pairs.member.publicKey);

    const forRequest = copy();
    const pendingRequest = sealRequest(invite, inviteContext, {
      account: member.account,
      publicKey: forRequest,
      name: 'そら',
    });
    forRequest.fill(0);
    const forInvite = copy();
    const pendingInvite = sealInvite(invite, inviteContext, {
      household: 'みどり家',
      manager: { account: member.account, publicKey: forInvite, name: 'あおい', term: 1 },
      role: 'edit',
    });
    forInvite.fill(0);
    const forNotes = copy();
    const pendingNotes = sealNotes(notes, notesContext, {
      managers: [{ ...manager, term: 1 }],
      members: [{ account: member.account, publicKey: forNotes }],
    });
    forNotes.fill(0);
    const forHandover = copy();
    const next = { account: member.account, publicKey: forHandover };
    const pendingHandover = sealHandover(handover, handoverContext, next, [next]);
    forHandover.fill(0);

    expect((await openRequest(invite, inviteContext, await pendingRequest)).publicKey).toEqual(
      knownPublicKeys.member,
    );
    expect(
      (await openInvite(invite, inviteContext, await pendingInvite)).manager.publicKey,
    ).toEqual(knownPublicKeys.member);
    expect((await openNotes(notes, notesContext, await pendingNotes)).members).toEqual([member]);
    const receiving = await handoverKeyFrom(pairs.manager.publicKey, pairs.member);
    expect(await openHandover(receiving, handoverContext, await pendingHandover)).toEqual({
      manager: member,
      members: [member],
    });
  });

  it('大きいバッファの一部を渡しても、前後の値は混じらない', () => {
    const secret = inside(sequence(32, 5)) as InviteSecret;
    const text = formatInviteSecret(secret);
    expect(text).toBe(formatInviteSecret(sequence(32, 5) as InviteSecret));
    expect(parseInviteSecret(text)).toEqual(sequence(32, 5));
    expect(parseInviteSecret(text)?.buffer.byteLength).toBe(32);
  });
});

/** 正しい鍵と場所で、好きな中身を暗号化して開かせる */
const openers = {
  invite: async (plaintext: Bytes) => {
    const key = await inviteKey();
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-invite',
      id: 'invite-1',
      version: 1,
    });
    return openInvite(key, inviteContext, await seal(key.key, data, plaintext));
  },
  request: async (plaintext: Bytes) => {
    const key = await inviteKey();
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-request',
      id: 'invite-1',
      version: 1,
    });
    return openRequest(key, inviteContext, await seal(key.key, data, plaintext));
  },
  notes: async (plaintext: Bytes) => {
    const key = await notesKey();
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-notes',
      id: 'account-manager',
      version: 1,
    });
    return openNotes(key, notesContext, await seal(key.key, data, plaintext));
  },
  handover: async (plaintext: Bytes) => {
    const pairs = await knownKeyPairs();
    const key = await handoverKeyFor(pairs.manager, pairs.member.publicKey);
    const data = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-handover',
      id: 'account-member',
      version: 2,
    });
    return openHandover(key, handoverContext, await seal(key.key, data, plaintext));
  },
};

const publicKey = encodeBase64Url(knownPublicKeys.member);
const contact = { account: 'account-member', publicKey };
const valid = {
  invite: {
    format: 1,
    vault: 'vault-1',
    household: 'ひみつ家',
    manager: { ...contact, name: 'ひみつ', term: 1 },
  },
  request: { format: 1, ...contact, name: 'ひみつ' },
  notes: { format: 1, managers: [{ ...contact, term: 1 }], members: [contact] },
  handover: { format: 1, manager: contact, term: 2, keyVersion: 1, members: [contact] },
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

/** 中身の 1 か所を替える。value が undefined なら、項目をなくす */
function replaced(content: unknown, path: (string | number)[], value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  const copy = (
    Array.isArray(content) ? [...(content as unknown[])] : { ...(content as object) }
  ) as Record<string | number, unknown>;
  copy[head] = replaced(copy[head], rest, value);
  return copy;
}

describe('開けても、形のおかしい中身', () => {
  it.each(KINDS)('%s: 正しい中身は開ける', async (kind) => {
    await expect(openers[kind](utf8(JSON.stringify(valid[kind])))).resolves.toBeDefined();
  });

  const badText = [undefined, null, 1, true, [], {}, '', '\ud800'];
  const badCount = [undefined, null, 0, -1, 1.5, 2 ** 32, 2 ** 53, '1', true, [1], {}];
  const badKey = [
    ...badText,
    publicKey.slice(1),
    `${publicKey}A`,
    `${publicKey}=`,
    'A'.repeat(100_000),
  ];
  const badList = [null, 1, 'ひみつ', {}, { length: 1 }, [null], [[]], ['ひみつ']];
  const cases: [Kind, (string | number)[], unknown[]][] = [
    ['invite', ['vault'], [...badText, 'vault-2']],
    ['invite', ['household'], badText],
    ['invite', ['manager'], [undefined, null, [], 'ひみつ', 1]],
    ['invite', ['manager', 'account'], badText],
    ['invite', ['manager', 'name'], badText],
    ['invite', ['manager', 'publicKey'], badKey],
    ['invite', ['manager', 'term'], badCount],
    ['request', ['account'], badText],
    ['request', ['name'], badText],
    ['request', ['publicKey'], badKey],
    ['notes', ['managers'], [...badList, undefined, []]],
    ['notes', ['managers', 0, 'term'], badCount],
    ['notes', ['managers', 0, 'lastKeyVersion'], [null, 0, 1, '1']],
    ['notes', ['managers', 0, 'publicKey'], badKey],
    ['notes', ['members'], [...badList, [contact, contact]]],
    ['notes', ['members', 0, 'account'], badText],
    ['handover', ['manager'], [undefined, null, [], 'ひみつ']],
    ['handover', ['term'], [...badCount, 3]],
    ['handover', ['keyVersion'], [...badCount, 2]],
    ['handover', ['members'], [...badList, undefined, [], [contact, contact]]],
    ['handover', ['members', 0, 'publicKey'], badKey],
  ];

  it.each(cases)('%s の %j がおかしければ断る', async (kind, path, values) => {
    for (const value of values) {
      await refused(kind, JSON.stringify(replaced(valid[kind], path, value)));
    }
  });

  it.each(KINDS)('%s: 大きすぎる数、壊れた JSON、壊れた UTF-8 を断る', async (kind) => {
    const json = JSON.stringify(valid[kind]);
    for (const text of [
      json.slice(0, -1),
      `${json}ひみつ`,
      `[${json}]`,
      '"ひみつ"',
      '1e999',
      '['.repeat(100_000),
      `${'['.repeat(100_000)}${']'.repeat(100_000)}`,
      // format が 1 でない
      json.replace('"format":1', '"format":"1"'),
      json.replace('"format":1', '"format":1e999'),
      // 同じ項目が 2 度あるときは後の値を読むので、後ろに置いた形は通らない
      `${json.slice(0, -1)},"format":2}`,
    ]) {
      await refused(kind, text);
    }
    await refused(kind, Uint8Array.of(0x7b, 0xff, 0x7d));
  });

  it.each(KINDS)('%s: 文字列の中の壊れた UTF-8 を、置き換えて読まない', async (kind) => {
    const bytes = utf8(JSON.stringify(valid[kind]));
    const at = bytes.length - utf8(JSON.stringify(valid[kind]).split('account-')[1] ?? '').length;
    bytes[at] = 0xff;
    await refused(kind, bytes);
  });

  it('1e999 を番号として受け取らない', async () => {
    const json = JSON.stringify(valid.notes).replace('"term":1', '"term":1e999');
    await refused('notes', json);
  });

  it.each(KINDS)('%s: `__proto__` に置いた値は読まず、原型も汚れない', async (kind) => {
    await refused(kind, `{"__proto__":${JSON.stringify(valid[kind])}}`);
    const json = JSON.stringify(valid[kind]);
    const polluted = `${json.slice(0, -1)},"__proto__":{"polluted":"yes","members":"x"}}`;
    const opened = await openers[kind](utf8(polluted));
    expect((opened as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('知らない項目の深い入れ子は、開くか、CryptoError で断る', async () => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const json = JSON.stringify(valid.request);
    const result = await openers
      .request(utf8(`${json.slice(0, -1)},"extra":${deep}}`))
      .catch((e: unknown) => e);
    if (result instanceof Error) expect(result).toBeInstanceOf(CryptoError);
    else expect(result).toEqual({ ...member, name: 'ひみつ' });
  });
});
