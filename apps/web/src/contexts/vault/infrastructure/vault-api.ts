import { type Url, urlOf, VAULT_ROUTES } from '@torisetsu/contract/routes';
import { vaultKeyWrapsResponseSchema } from '@torisetsu/contract/vault';
import type { VaultKeyWrap } from '../application/vault-keys.ts';

/**
 * 形の違う応答は、読めた分だけを返さずに例外にする
 * @param get 自分の API を読む。失敗は、呼び出し側の決めた例外になる
 */
export async function listVaultKeyWraps(
  get: (path: Url<'GET'>) => Promise<unknown>,
  decode: (text: string) => VaultKeyWrap['wrap'],
): Promise<VaultKeyWrap[]> {
  const { vaults } = vaultKeyWrapsResponseSchema.parse(await get(urlOf(VAULT_ROUTES.keyWraps)));
  return vaults.map(({ keyWrap, ...vault }) => ({ ...vault, wrap: decode(keyWrap) }));
}
