import {
  type AccountKey,
  type Bytes,
  CryptoError,
  type RecoveryKey,
  unwrapSecret,
  wrappingKeyFromRecoveryKey,
} from '@torisetsu/crypto';

/** 復旧キーで AK を開く。合わなければ null。使い終わったら、呼び出し側が AK を消す */
export async function openAccountKey(
  recoveryKey: RecoveryKey,
  accountId: string,
  { version, wrap }: { version: number; wrap: Bytes },
): Promise<AccountKey | null> {
  try {
    return await unwrapSecret(
      await wrappingKeyFromRecoveryKey(recoveryKey),
      { account: accountId, target: accountId, version },
      wrap,
    );
  } catch (error) {
    if (error instanceof CryptoError && error.code === 'decryption-failed') return null;
    throw error;
  }
}
