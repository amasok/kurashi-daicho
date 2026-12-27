import {
  type AccountKey,
  type Bytes,
  generateVaultKey,
  importVaultKey,
  unwrapSecret,
  type VaultKey,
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
 * 自分だけの保管庫の、取り出せる VK を貸す。エージェントに渡す鍵で包むときだけに使う。
 * 終わったら消すので、`use` の外に持ち出さない
 */
export async function withPersonalVaultKey<T>(
  accountId: string,
  accountKey: AccountKey,
  wraps: readonly VaultKeyWrap[],
  use: (vault: { id: string; keyVersion: number; key: VaultKey }) => Promise<T>,
): Promise<T> {
  // いまは 1 人に 1 つ。共有の保管庫を足すときは、種類を見て選ぶ
  const [wrap, ...others] = wraps;
  if (!wrap || others.length > 0) throw new Error('personal vault is ambiguous');
  const { id, keyVersion } = wrap;
  const context = { account: accountId, target: id, version: keyVersion };
  const key = await unwrapSecret(await wrappingKeyFromAccountKey(accountKey), context, wrap.wrap);
  try {
    return await use({ id, keyVersion, key });
  } finally {
    key.fill(0);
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
