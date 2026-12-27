import { describe, expect, it } from 'vitest';
import { deriveInviteLookup, inviteKeyFromSecret } from './derive.ts';
import { knownPublicKeys } from './household-known-values.ts';
import {
  formatInviteSecret,
  type HouseholdInvite,
  type HouseholdRequest,
  type InviteContext,
  openInvite,
  openRequest,
  parseInviteSecret,
  sealInvite,
  sealRequest,
} from './invite.ts';
import { recordAdditionalData } from './record.ts';
import { seal } from './seal.ts';
import { generateInviteSecret, type InviteSecret } from './secrets.ts';
import { flip, sequence, toHex } from './test-support.ts';

const context: InviteContext = { vault: 'vault-1', keyVersion: 1, invite: 'invite-1' };
const invite: HouseholdInvite & { role: 'view' } = {
  household: 'みどり家',
  manager: {
    account: 'account-manager',
    name: 'あおい',
    publicKey: knownPublicKeys.manager,
    term: 1,
  },
  role: 'view',
};
const request: HouseholdRequest = {
  account: 'account-member',
  name: 'そら',
  publicKey: knownPublicKeys.member,
};
const inviteKey = () => inviteKeyFromSecret(sequence(32) as InviteSecret);
const otherContexts: [string, InviteContext][] = [
  ['保管庫', { ...context, vault: 'vault-2' }],
  ['鍵の版', { ...context, keyVersion: 2 }],
  ['招待', { ...context, invite: 'invite-2' }],
];

describe('招待の秘密', () => {
  it('リンクに入れる文字列にして、元に戻す', () => {
    const secret = generateInviteSecret();
    const text = formatInviteSecret(secret);
    expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parseInviteSecret(text)).toEqual(secret);
  });

  it('毎回違う', () => {
    const texts = Array.from({ length: 20 }, () => formatInviteSecret(generateInviteSecret()));
    expect(new Set(texts).size).toBe(20);
  });

  it('形の違う文字列は読まない。同じバイト列になる、別の書き方も断る', () => {
    const text = formatInviteSecret(sequence(32) as InviteSecret);
    for (const wrong of ['', text.slice(1), `${text}A`, `${text}=`, `#${text}`, ` ${text}`]) {
      expect(parseInviteSecret(wrong)).toBeUndefined();
    }
    expect(parseInviteSecret(`${text.slice(0, -1)}9`)).toBeUndefined();
    expect(parseInviteSecret(`+${text.slice(1)}`)).toBeUndefined();
  });

  it.each([0, 16, 31, 33])('%i バイトは文字列にしない', (length) => {
    expect(() => formatInviteSecret(sequence(length) as InviteSecret)).toThrow('invalid-input');
  });

  it('探すための値は、中身を開く鍵と別のもの', async () => {
    const secret = sequence(32) as InviteSecret;
    const lookup = await deriveInviteLookup(secret);
    expect(toHex(lookup)).not.toBe(toHex(secret));
    const sealed = await sealInvite(await inviteKey(), context, invite);
    const key = await crypto.subtle.importKey('raw', lookup, 'AES-GCM', false, ['decrypt']);
    await expect(openInvite({ kind: 'invite', key }, context, sealed)).rejects.toThrow(
      'decryption-failed',
    );
  });
});

describe('招待と申し込み', () => {
  it('同じ秘密を持つ人だけが、互いの公開鍵を受け取る', async () => {
    const key = await inviteKey();
    expect(await openInvite(key, context, await sealInvite(key, context, invite))).toEqual(invite);
    expect(await openRequest(key, context, await sealRequest(key, context, request))).toEqual(
      request,
    );
    const other = await inviteKeyFromSecret(sequence(32, 1) as InviteSecret);
    await expect(
      openInvite(other, context, await sealInvite(key, context, invite)),
    ).rejects.toThrow('decryption-failed');
    await expect(
      openRequest(other, context, await sealRequest(key, context, request)),
    ).rejects.toThrow('decryption-failed');
  });

  it.each(otherContexts)('%s の違うものを断る', async (_, other) => {
    const key = await inviteKey();
    await expect(openInvite(key, other, await sealInvite(key, context, invite))).rejects.toThrow(
      'decryption-failed',
    );
    await expect(openRequest(key, other, await sealRequest(key, context, request))).rejects.toThrow(
      'decryption-failed',
    );
  });

  it('招待を申し込みとして、申し込みを招待として開かない', async () => {
    const key = await inviteKey();
    await expect(openRequest(key, context, await sealInvite(key, context, invite))).rejects.toThrow(
      'decryption-failed',
    );
    await expect(
      openInvite(key, context, await sealRequest(key, context, request)),
    ).rejects.toThrow('decryption-failed');
  });

  it('どの 1 バイトを変えても断る', async () => {
    const key = await inviteKey();
    const sealed = await sealRequest(key, context, request);
    for (let index = 1; index < sealed.length; index++) {
      await expect(openRequest(key, context, flip(sealed, index))).rejects.toThrow(
        'decryption-failed',
      );
    }
  });

  it('決まりに合わない中身は、作らない', async () => {
    const key = await inviteKey();
    const { manager } = invite;
    for (const wrong of [
      { ...invite, household: '' },
      { ...invite, manager: { ...manager, account: '' } },
      { ...invite, manager: { ...manager, name: '\ud800' } },
      { ...invite, manager: { ...manager, term: 0 } },
      { ...invite, manager: { ...manager, publicKey: sequence(64) as typeof manager.publicKey } },
    ]) {
      await expect(sealInvite(key, context, wrong)).rejects.toThrow('invalid-input');
    }
  });

  // 招待の秘密を知っている相手が、形のおかしいものを作った場合
  it('開けても、形の違う中身を断る。例外に中身を入れない', async () => {
    const key = await inviteKey();
    const additionalData = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 1,
      type: 'household-request',
      id: 'invite-1',
      version: 1,
    });
    const publicKey = 'A'.repeat(87);
    for (const [content, code] of [
      ['ひみつ', 'invalid-input'],
      ['null', 'invalid-input'],
      ['[]', 'invalid-input'],
      ['{"name":"ひみつ"}', 'unsupported-format'],
      ['{"format":2,"name":"ひみつ"}', 'unsupported-format'],
      [`{"format":1,"account":"a","publicKey":"${publicKey}","name":"ひみつ"}`, 'invalid-input'],
      ['{"format":1,"account":"a","publicKey":"BA","name":"ひみつ"}', 'invalid-input'],
      ['{"format":1,"account":"a","name":"ひみつ"}', 'invalid-input'],
    ] as const) {
      const sealed = await seal(key.key, additionalData, new TextEncoder().encode(content));
      const error: unknown = await openRequest(key, context, sealed).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'CryptoError', message: code });
      expect((error as Error).cause).toBeUndefined();
    }
  });
});
