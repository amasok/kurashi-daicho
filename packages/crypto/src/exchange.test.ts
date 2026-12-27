import { describe, expect, it } from 'vitest';
import { exchangeWrappingKeyFromAccountKey, wrappingKeyFromAccountKey } from './derive.ts';
import { generateDeviceKeyPair } from './device-proof.ts';
import {
  createExchangeKeyPair,
  handoverKeyFor,
  handoverKeyFrom,
  memberKeyFor,
  memberKeyFrom,
  openExchangeKeyPair,
  toExchangePublicKey,
} from './exchange.ts';
import { knownKeyPairs, knownPublicKeys } from './household-known-values.ts';
import { type AccountKey, type VaultKey } from './secrets.ts';
import { flip, sequence, toHex } from './test-support.ts';
import { unwrapSecret, type WrapContext, wrapSecret } from './wrap.ts';

const accountKey = sequence(32) as AccountKey;
const vaultKey = sequence(32, 0x40) as VaultKey;
const context: WrapContext = { account: 'account-member', target: 'vault-1', version: 3 };

const create = async (account = 'account-1') =>
  createExchangeKeyPair(await exchangeWrappingKeyFromAccountKey(accountKey), account);

describe('本人の鍵の組', () => {
  it('包みから戻した鍵の組が、作ったときと同じはたらきをする', async () => {
    const { keyPair, wrapped } = await create();
    expect(wrapped).toHaveLength(61);
    const key = await exchangeWrappingKeyFromAccountKey(accountKey);
    const opened = await openExchangeKeyPair(key, 'account-1', keyPair.publicKey, wrapped);
    expect(toHex(opened.publicKey)).toBe(toHex(keyPair.publicKey));

    const { member } = await knownKeyPairs();
    const sealed = await wrapSecret(
      await memberKeyFor(keyPair, member.publicKey),
      context,
      vaultKey,
    );
    const reopened = await wrapSecret(
      await memberKeyFor(opened, member.publicKey),
      context,
      vaultKey,
    );
    const received = await memberKeyFrom(keyPair.publicKey, member);
    expect(toHex(await unwrapSecret(received, context, sealed))).toBe(toHex(vaultKey));
    expect(toHex(await unwrapSecret(received, context, reopened))).toBe(toHex(vaultKey));
  });

  it('秘密鍵は取り出せず、鍵の受け渡しだけに使える', async () => {
    const { keyPair } = await create();
    for (const { privateKey } of [keyPair, (await knownKeyPairs()).manager]) {
      expect(privateKey.extractable).toBe(false);
      expect([...privateKey.usages]).toEqual(['deriveBits']);
      expect(privateKey.algorithm.name).toBe('ECDH');
      await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();
      await expect(crypto.subtle.exportKey('jwk', privateKey)).rejects.toThrow();
    }
  });

  it('毎回違う鍵の組になる', async () => {
    const pairs = await Promise.all(Array.from({ length: 10 }, () => create()));
    expect(new Set(pairs.map(({ keyPair }) => toHex(keyPair.publicKey))).size).toBe(10);
  });

  it('公開鍵・アカウント・包み・AK のどれを替えても、戻さない', async () => {
    const [{ keyPair, wrapped }, other] = await Promise.all([create(), create()]);
    const key = await exchangeWrappingKeyFromAccountKey(accountKey);
    const otherKey = await exchangeWrappingKeyFromAccountKey(sequence(32, 1) as AccountKey);
    const { publicKey } = keyPair;
    for (const attempt of [
      () => openExchangeKeyPair(key, 'account-1', other.keyPair.publicKey, wrapped),
      () => openExchangeKeyPair(key, 'account-2', publicKey, wrapped),
      () => openExchangeKeyPair(key, 'account-1', publicKey, other.wrapped),
      () => openExchangeKeyPair(otherKey, 'account-1', publicKey, wrapped),
      ...[1, 13, 60].map(
        (index) => () => openExchangeKeyPair(key, 'account-1', publicKey, flip(wrapped, index)),
      ),
    ]) {
      await expect(attempt()).rejects.toThrow('decryption-failed');
    }
  });

  it('保管庫の鍵の包みを、秘密鍵の包みとして開かない', async () => {
    const vaultWrapped = await wrapSecret(
      await wrappingKeyFromAccountKey(accountKey),
      { account: 'account-1', target: 'vault-1', version: 1 },
      vaultKey,
    );
    const key = await exchangeWrappingKeyFromAccountKey(accountKey);
    await expect(
      openExchangeKeyPair(key, 'account-1', knownPublicKeys.member, vaultWrapped),
    ).rejects.toThrow('decryption-failed');
  });
});

describe('公開鍵', () => {
  it.each([
    ['短い', sequence(64, 4)],
    ['長い', sequence(66, 4)],
    ['圧縮した点', Uint8Array.of(2, ...sequence(32))],
    ['先頭が違う', Uint8Array.of(6, ...sequence(64))],
  ])('%s形を断る', (_, bytes) => {
    expect(() => toExchangePublicKey(bytes)).toThrow('invalid-input');
  });

  it('曲線の上にない点からは、鍵を導かない', async () => {
    const { manager } = await knownKeyPairs();
    for (const point of [
      flip(knownPublicKeys.member, 64),
      Uint8Array.of(4, ...new Uint8Array(64)),
    ]) {
      const publicKey = toExchangePublicKey(point);
      await expect(memberKeyFor(manager, publicKey)).rejects.toThrow('invalid-input');
      await expect(memberKeyFrom(publicKey, manager)).rejects.toThrow('invalid-input');
      await expect(handoverKeyFor(manager, publicKey)).rejects.toThrow('invalid-input');
    }
  });

  it('端末の署名の公開鍵とは、型で分ける', async () => {
    const { publicKey } = await generateDeviceKeyPair();
    const { manager } = await knownKeyPairs();
    // @ts-expect-error 確かめていないバイト列は渡せない
    const misuse = () => memberKeyFor(manager, publicKey);
    expect(misuse).toBeTypeOf('function');
  });
});

describe('2 人だけの鍵', () => {
  it('オーナーが包んだ VK を、相手だけが開ける', async () => {
    const { manager, member } = await knownKeyPairs();
    const { keyPair: outsider } = await create();
    const wrapped = await wrapSecret(
      await memberKeyFor(manager, member.publicKey),
      context,
      vaultKey,
    );
    const key = await memberKeyFrom(manager.publicKey, member);
    expect(toHex(await unwrapSecret(key, context, wrapped))).toBe(toHex(vaultKey));
    await expect(
      unwrapSecret(await memberKeyFrom(manager.publicKey, outsider), context, wrapped),
    ).rejects.toThrow('decryption-failed');
  });

  it('ほかの人が作った包みを、オーナーからのものとして開かない', async () => {
    const { manager, member } = await knownKeyPairs();
    const { keyPair: outsider } = await create();
    const forged = await wrapSecret(
      await memberKeyFor(outsider, member.publicKey),
      context,
      vaultKey,
    );
    await expect(
      unwrapSecret(await memberKeyFrom(manager.publicKey, member), context, forged),
    ).rejects.toThrow('decryption-failed');
  });

  it('送る人と受け取る人を入れ替えた包みを断る', async () => {
    const { manager, member } = await knownKeyPairs();
    const reversed = await wrapSecret(
      await memberKeyFor(member, manager.publicKey),
      context,
      vaultKey,
    );
    await expect(
      unwrapSecret(await memberKeyFrom(manager.publicKey, member), context, reversed),
    ).rejects.toThrow('decryption-failed');
  });

  it.each([
    ['アカウント', { ...context, account: 'account-other' }],
    ['保管庫', { ...context, target: 'vault-2' }],
    ['鍵の版', { ...context, version: 2 }],
  ])('%s の違う包みを断る', async (_, other) => {
    const { manager, member } = await knownKeyPairs();
    const wrapped = await wrapSecret(
      await memberKeyFor(manager, member.publicKey),
      context,
      vaultKey,
    );
    await expect(
      unwrapSecret(await memberKeyFrom(manager.publicKey, member), other, wrapped),
    ).rejects.toThrow('decryption-failed');
  });

  it('VK を包む鍵と、伝言の鍵は別のもの', async () => {
    const { manager, member } = await knownKeyPairs();
    const wrapped = await wrapSecret(
      await memberKeyFor(manager, member.publicKey),
      context,
      vaultKey,
    );
    const { key } = await handoverKeyFrom(manager.publicKey, member);
    await expect(unwrapSecret({ kind: 'member', key }, context, wrapped)).rejects.toThrow(
      'decryption-failed',
    );
  });
});
