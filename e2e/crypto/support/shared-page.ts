// ブラウザの中で動かす。結果だけを返し、比べるのはテストの側で行う
import {
  createExchangeKeyPair,
  directInviteKeyFor,
  directInviteKeyFrom,
  exchangeWrappingKeyFromAccountKey,
  type ExchangeKeyPair,
  generateAccountKey,
  generateVaultKey,
  importVaultKey,
  openDirectInvite,
  openExchangeKeyPair,
  openRoster,
  recordKeyFromVaultKey,
  rosterSealKeyFrom,
  sealDirectInvite,
  sealRoster,
  sharedWrappingKeyFromAccountKey,
  toExchangePublicKey,
  unwrapSecret,
  wrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { openSharedKnownValues } from '../../../packages/crypto/src/shared-known-values.ts';
import { flip, toHex } from '../../../packages/crypto/src/test-support.ts';

const failureOf = (attempt: Promise<unknown>): Promise<string> =>
  attempt.then(
    () => '断らなかった',
    (error: unknown) => (error instanceof Error ? error.message : ''),
  );

/** 作った鍵の組ではなく、包みから戻したものを使う */
async function createReopened(account: string): Promise<ExchangeKeyPair> {
  const key = await exchangeWrappingKeyFromAccountKey(generateAccountKey());
  const { keyPair, wrapped } = await createExchangeKeyPair(key, account);
  return openExchangeKeyPair(key, account, keyPair.publicKey, wrapped);
}

const inviteContext = {
  vault: 'vault-1',
  keyVersion: 1,
  invite: 'invite-1',
  manager: 'account-manager',
  recipient: 'account-member',
};
const invite = {
  household: 'みどり荘',
  manager: { name: 'あおい', term: 1 },
  role: 'view',
  expiresAt: 2000,
} as const;
const rosterContext = { vault: 'vault-1', keyVersion: 1, term: 1, version: 1 };

export const sharedPage = {
  openSharedKnownValues,

  /** 戻した秘密鍵で、名前の招待と名簿を受け渡す */
  async deliver() {
    const [manager, member] = await Promise.all(
      (['account-manager', 'account-member'] as const).map(createReopened),
    );
    if (!manager || !member) throw new Error('鍵の組がない');
    const directInvite = await sealDirectInvite(
      await directInviteKeyFor(manager, member.publicKey),
      inviteContext,
      invite,
    );
    const recordKey = await recordKeyFromVaultKey(await importVaultKey(generateVaultKey()));
    const { roster, seals } = await sealRoster(
      recordKey,
      { account: 'account-manager', keyPair: manager },
      rosterContext,
      [
        { account: 'account-manager', publicKey: manager.publicKey },
        { account: 'account-member', publicKey: member.publicKey },
      ],
    );
    const [first] = seals;
    if (!first) throw new Error('印がない');
    const receiving = await directInviteKeyFrom(manager.publicKey, member);
    const { members } = await openRoster(
      recordKey,
      await rosterSealKeyFrom(manager.publicKey, member),
      { ...rosterContext, recipient: 'account-member' },
      { roster, seal: first.seal },
    );
    return {
      invite: await openDirectInvite(receiving, inviteContext, directInvite, 1999),
      expired: await failureOf(openDirectInvite(receiving, inviteContext, directInvite, 2000)),
      isRosterSame:
        members.map(({ publicKey }) => toHex(publicKey)).join() ===
        [manager, member].map(({ publicKey }) => toHex(publicKey)).join(),
    };
  },

  async refuse() {
    const accountKey = generateAccountKey();
    const context = { account: 'account-member', target: 'vault-1', version: 1 };
    const shared = await sharedWrappingKeyFromAccountKey(accountKey);
    const own = await wrappingKeyFromAccountKey(accountKey);
    const [manager, member] = await Promise.all(
      (['account-manager', 'account-member'] as const).map(createReopened),
    );
    if (!manager || !member) throw new Error('鍵の組がない');
    const offCurve = toExchangePublicKey(flip(member.publicKey, 64));
    return {
      sharedAsOwn: await failureOf(
        unwrapSecret(own, context, await wrapSecret(shared, context, generateVaultKey())),
      ),
      ownAsShared: await failureOf(
        unwrapSecret(shared, context, await wrapSecret(own, context, generateVaultKey())),
      ),
      inviteOffCurve: await failureOf(directInviteKeyFor(manager, offCurve)),
      rosterOffCurve: await failureOf(rosterSealKeyFrom(offCurve, manager)),
    };
  },
};
