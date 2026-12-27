// ブラウザの中で動かす。結果だけを返し、比べるのはテストの側で行う
import {
  type AccountKey,
  createExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  type ExchangeKeyPair,
  generateAccountKey,
  generateVaultKey,
  memberKeyFor,
  memberKeyFrom,
  openExchangeKeyPair,
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
  wrapSecret,
} from '@torisetsu/crypto';
import {
  knownKeyPairs,
  knownPublicKeys,
  openKnownValues,
} from '../../../packages/crypto/src/household-known-values.ts';
import { flip, toHex } from '../../../packages/crypto/src/test-support.ts';

const context = { account: 'account-member', target: 'vault-1', version: 1 };

async function deliver(manager: ExchangeKeyPair, member: ExchangeKeyPair, vaultKey: VaultKey) {
  const wrapped = await wrapSecret(
    await memberKeyFor(manager, member.publicKey),
    context,
    vaultKey,
  );
  const key = await memberKeyFrom(manager.publicKey, member);
  return toHex(await unwrapSecret(key, context, wrapped));
}

/** 鍵の組を作り、包みから戻し、それで VK を受け渡す */
async function createAndReopen(accountKey: AccountKey): Promise<boolean> {
  const key = await exchangeWrappingKeyFromAccountKey(accountKey);
  const { keyPair, wrapped } = await createExchangeKeyPair(key, 'account-1');
  const opened = await openExchangeKeyPair(key, 'account-1', keyPair.publicKey, wrapped);
  const { member } = await knownKeyPairs();
  const vaultKey = generateVaultKey();
  const received = [
    await deliver(keyPair, member, vaultKey),
    await deliver(opened, member, vaultKey),
    await deliver(member, opened, vaultKey),
  ];
  return received.every((one) => one === toHex(vaultKey));
}

/** 閉じて開き直した後の代わりに、IndexedDB に置いて、読み直したものを使う */
async function keepInDatabase(keyPair: ExchangeKeyPair): Promise<ExchangeKeyPair> {
  const opening = indexedDB.open('crypto-test', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore('keys');
  const database = await settled(opening);
  await settled(database.transaction('keys', 'readwrite').objectStore('keys').put(keyPair, 'own'));
  const kept: unknown = await settled(database.transaction('keys').objectStore('keys').get('own'));
  database.close();
  return kept as ExchangeKeyPair;
}

function settled<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new Error('IndexedDB'));
    };
  });
}

const failureOf = (attempt: Promise<unknown>): Promise<string> =>
  attempt.then(
    () => '断らなかった',
    (error: unknown) => (error instanceof Error ? error.message : ''),
  );

export const cryptoPage = {
  openKnownValues,

  /** @returns うまくいった回数 */
  async createMany(count: number): Promise<number> {
    const accountKey = generateAccountKey();
    let succeeded = 0;
    for (let index = 0; index < count; index++) {
      if (await createAndReopen(accountKey)) succeeded++;
    }
    return succeeded;
  },

  async keepKeyPair() {
    const { manager, member } = await knownKeyPairs();
    const kept = await keepInDatabase(member);
    const vaultKey = generateVaultKey();
    return {
      isReceived: (await deliver(manager, kept, vaultKey)) === toHex(vaultKey),
      extractable: kept.privateKey.extractable,
      exported: await crypto.subtle.exportKey('pkcs8', kept.privateKey).then(
        () => true,
        () => false,
      ),
    };
  },

  async refuse() {
    const { manager, member } = await knownKeyPairs();
    const accountKey = generateAccountKey();
    const key = await exchangeWrappingKeyFromAccountKey(accountKey);
    const { wrapped } = await createExchangeKeyPair(key, 'account-1');
    const reversed = await wrapSecret(
      await memberKeyFor(member, manager.publicKey),
      context,
      generateVaultKey(),
    );
    const offCurve = toExchangePublicKey(flip(knownPublicKeys.member, 64));
    return {
      swappedPublicKey: await failureOf(
        openExchangeKeyPair(key, 'account-1', knownPublicKeys.member, wrapped),
      ),
      reversed: await failureOf(
        unwrapSecret(await memberKeyFrom(manager.publicKey, member), context, reversed),
      ),
      offCurve: await failureOf(memberKeyFor(manager, offCurve)),
    };
  },
};
