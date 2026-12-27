import { describe, expect, it } from 'vitest';
import { encodeContact } from './content.ts';
import { exchangeWrappingKeyFromAccountKey } from './derive.ts';
import {
  createExchangeKeyPair,
  type ExchangeKeyPair,
  handoverKeyFor,
  handoverKeyFrom,
} from './exchange.ts';
import { type HandoverContext, openHandover, sealHandover } from './handover.ts';
import { recordAdditionalData } from './record.ts';
import { seal } from './seal.ts';
import type { AccountKey } from './secrets.ts';
import { flip, sequence } from './test-support.ts';

const create = async (account: string): Promise<ExchangeKeyPair> => {
  const key = await exchangeWrappingKeyFromAccountKey(sequence(32) as AccountKey);
  return (await createExchangeKeyPair(key, account)).keyPair;
};
/** old がいまのオーナー、next が次のオーナー、other はほかのメンバー */
async function family() {
  const [old, next, other] = await Promise.all(['old', 'next', 'other'].map(create));
  if (!old || !next || !other) throw new Error('鍵の組がない');
  const manager = { account: 'next', publicKey: next.publicKey };
  const members = [
    { account: 'old', publicKey: old.publicKey },
    manager,
    { account: 'other', publicKey: other.publicKey },
  ];
  return { old, next, other, manager, members };
}
const contextFor = (recipient: string): HandoverContext => ({
  vault: 'vault-1',
  recipient,
  term: 2,
  keyVersion: 5,
});

describe('引き継ぎの伝言', () => {
  it('全員が次のオーナーを知り、次のオーナーだけがメンバーの公開鍵を受け取る', async () => {
    const { old, next, other, manager, members } = await family();
    for (const [account, pair] of Object.entries({ old, next, other })) {
      const context = contextFor(account);
      const key = await handoverKeyFor(old, pair.publicKey);
      const sealed = await sealHandover(key, context, manager, members);
      const opened = await openHandover(
        await handoverKeyFrom(old.publicKey, pair),
        context,
        sealed,
      );
      expect(opened).toEqual(account === 'next' ? { manager, members } : { manager });
    }
  });

  it('確かめたときの名前も伝える。大きすぎるときは、名前だけを落とす', async () => {
    const { old, next, manager, members } = await family();
    const context = contextFor('next');
    const key = await handoverKeyFor(old, next.publicKey);
    const openKey = await handoverKeyFrom(old.publicKey, next);
    const told = async (name: string) => {
      const named = members.map((member) => ({ ...member, name }));
      const sealed = await sealHandover(key, context, manager, named);
      expect(sealed.length).toBeLessThanOrEqual(2048 + 29);
      return (await openHandover(openKey, context, sealed)).members;
    };
    expect(await told('そら')).toEqual(members.map((member) => ({ ...member, name: 'そら' })));
    expect(await told('そ'.repeat(300))).toEqual(members);
  });

  it.each<[string, Partial<HandoverContext>]>([
    ['保管庫', { vault: 'vault-2' }],
    ['受け取る人', { recipient: 'next' }],
    ['代', { term: 3 }],
    ['鍵の版', { keyVersion: 6 }],
  ])('%s を替えると断る', async (_, change) => {
    const { old, other, manager, members } = await family();
    const context = contextFor('other');
    const sealed = await sealHandover(
      await handoverKeyFor(old, other.publicKey),
      context,
      manager,
      members,
    );
    const key = await handoverKeyFrom(old.publicKey, other);
    await expect(openHandover(key, { ...context, ...change }, sealed)).rejects.toThrow(
      'decryption-failed',
    );
    await expect(openHandover(key, context, flip(sealed, 50))).rejects.toThrow('decryption-failed');
  });

  it('いまのオーナーでない人が作った伝言と、向きを替えた伝言を断る', async () => {
    const { old, next, other, manager, members } = await family();
    const context = contextFor('other');
    const key = await handoverKeyFrom(old.publicKey, other);
    for (const forger of [
      await handoverKeyFor(next, other.publicKey),
      await handoverKeyFor(other, old.publicKey),
    ]) {
      const forged = await sealHandover(forger, context, manager, members);
      await expect(openHandover(key, context, forged)).rejects.toThrow('decryption-failed');
    }
  });

  it('次のオーナーがメンバーにいない・公開鍵が違う・同じ人が 2 度あるなら、作らない', async () => {
    const { old, other, manager, members } = await family();
    const key = await handoverKeyFor(old, other.publicKey);
    const [first] = members;
    if (!first) throw new Error('メンバーがいない');
    for (const wrong of [
      members.filter(({ account }) => account !== 'next'),
      members.map((member) => ({ ...member, publicKey: other.publicKey })),
      [...members, first],
    ]) {
      await expect(sealHandover(key, contextFor('other'), manager, wrong)).rejects.toThrow(
        'invalid-input',
      );
    }
  });

  it('招待中の人が混じっていれば、作らない', async () => {
    const { old, next, manager, members } = await family();
    const key = await handoverKeyFor(old, next.publicKey);
    const mixed = members.map((member) =>
      member.account === 'other' ? { ...member, isInvited: true as const } : member,
    );
    await expect(sealHandover(key, contextFor('next'), manager, mixed)).rejects.toThrow(
      'invalid-input',
    );
  });

  it('はじめの代への伝言は作らない', async () => {
    const { old, other, manager, members } = await family();
    const key = await handoverKeyFor(old, other.publicKey);
    await expect(
      sealHandover(key, { ...contextFor('other'), term: 1 }, manager, members),
    ).rejects.toThrow('invalid-input');
  });

  it('開けても、中身の代と鍵の版が食い違えば断る', async () => {
    const { old, other, manager } = await family();
    const context = contextFor('other');
    const key = await handoverKeyFor(old, other.publicKey);
    const additionalData = recordAdditionalData({
      vault: 'vault-1',
      keyVersion: 5,
      type: 'household-handover',
      id: 'other',
      version: 2,
    });
    for (const content of [
      { term: 3, keyVersion: 5 },
      { term: 2, keyVersion: 6 },
    ]) {
      const json = new TextEncoder().encode(
        JSON.stringify({ format: 1, manager: encodeContact(manager), ...content }),
      );
      const sealed = await seal(key.key, additionalData, json);
      await expect(openHandover(key, context, sealed)).rejects.toThrow('invalid-input');
    }
  });
});
