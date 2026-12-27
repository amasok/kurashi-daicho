// 保管庫の鍵を選ぶところ。値は架空のもの
import {
  type AccountKey,
  generateVaultKey,
  type VaultKey,
  wrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { expect, it } from 'vitest';
import { type VaultKeyWrap, withPersonalVaultKey } from '../src/contexts/vault/index.ts';

it('共有の保管庫の包みが混じっていても、自分だけの保管庫の鍵を貸す', async () => {
  const accountKey = crypto.getRandomValues(new Uint8Array(32)) as AccountKey;
  const wrap = async (kind: VaultKeyWrap['kind'], key: VaultKey): Promise<VaultKeyWrap> => {
    const id = crypto.randomUUID();
    const context = { account: 'hanako', target: id, version: 1 };
    const wrapped = await wrapSecret(await wrappingKeyFromAccountKey(accountKey), context, key);
    return { id, kind, keyVersion: 1, wrap: wrapped };
  };
  const [personal, household] = [generateVaultKey(), generateVaultKey()];
  const wraps = [await wrap('household', household), await wrap('personal', personal)];
  const lent = (given: readonly VaultKeyWrap[]) =>
    withPersonalVaultKey('hanako', accountKey, given, ({ id, key }) =>
      Promise.resolve({ id, key: key.slice() }),
    );
  expect(await lent(wraps)).toEqual({ id: wraps[1]?.id, key: personal });
  await expect(lent(wraps.slice(0, 1))).rejects.toThrow();
});
