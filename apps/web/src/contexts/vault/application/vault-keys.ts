import {
  type AccountKey,
  type Bytes,
  generateVaultKey,
  importVaultKey,
  unwrapSecret,
  wrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';

/** サーバーに置く、VK の包み */
export interface VaultKeyWrap {
  readonly id: string;
  readonly keyVersion: number;
  readonly wrap: Bytes;
}

/** 開いた保管庫。鍵は取り出せないので、そのまま IndexedDB に置ける */
export interface OpenedVault {
  readonly id: string;
  readonly keyVersion: number;
  readonly key: CryptoKey;
}

const FIRST_KEY_VERSION = 1;

/** 登録のときに、自分だけの保管庫の鍵を作る */
export async function createPersonalVault(
  accountId: string,
  accountKey: AccountKey,
): Promise<{ wrapped: VaultKeyWrap; opened: OpenedVault }> {
  const vault = { id: crypto.randomUUID(), keyVersion: FIRST_KEY_VERSION };
  const vaultKey = generateVaultKey();
  try {
    const wrap = await wrapSecret(
      await wrappingKeyFromAccountKey(accountKey),
      { account: accountId, target: vault.id, version: vault.keyVersion },
      vaultKey,
    );
    return {
      wrapped: { ...vault, wrap },
      opened: { ...vault, key: await importVaultKey(vaultKey) },
    };
  } finally {
    vaultKey.fill(0);
  }
}

/**
 * 自分が開ける保管庫を、すべて開く。1 つでも開けなければ失敗にする。保管庫は登録のときに必ず作るので、
 * 包みが 1 つもない応答も失敗にする。空のまま進むと、端末にある鍵を、空のものに置き換えてしまう
 */
export async function openVaults(
  accountId: string,
  accountKey: AccountKey,
  wraps: readonly VaultKeyWrap[],
): Promise<OpenedVault[]> {
  if (wraps.length === 0) throw new Error('no vault key wraps');
  const wrappingKey = await wrappingKeyFromAccountKey(accountKey);
  return Promise.all(
    wraps.map(async ({ id, keyVersion, wrap }) => {
      const context = { account: accountId, target: id, version: keyVersion };
      const vaultKey = await unwrapSecret(wrappingKey, context, wrap);
      try {
        return { id, keyVersion, key: await importVaultKey(vaultKey) };
      } finally {
        vaultKey.fill(0);
      }
    }),
  );
}
