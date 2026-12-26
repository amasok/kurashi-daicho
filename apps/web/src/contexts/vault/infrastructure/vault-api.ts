import { vaultKeyWrapsResponseSchema } from '@torisetsu/contract/vault';
import type { VaultKeyWrap } from '../application/vault-keys.ts';

/** @param get 自分の API を読む。失敗は、呼び出し側の決めた例外になる */
export async function listVaultKeyWraps(
  get: (path: string) => Promise<unknown>,
  decode: (text: string) => VaultKeyWrap['wrap'],
): Promise<VaultKeyWrap[]> {
  const { vaults } = vaultKeyWrapsResponseSchema.parse(await get('/api/vault/key-wraps'));
  return vaults.map(({ id, keyVersion, keyWrap }) => ({ id, keyVersion, wrap: decode(keyWrap) }));
}
