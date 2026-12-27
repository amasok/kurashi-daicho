import {
  type AccountKey,
  type Bytes,
  CryptoError,
  type PrfOutput,
  type RecoveryKey,
  unwrapSecret,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
  type WrapContext,
  type WrappingKey,
} from '@torisetsu/crypto';
import type { PasskeyKeyWrap } from './ports.ts';

/** AK を替える操作は、まだない。共有の保管庫の鍵の入れ替えとは別のもの (docs/stage-5.md の「AK を替える操作」) */
const ACCOUNT_KEY_VERSION = 1;

/** 復旧キーで AK を開く。合わなければ null。使い終わったら、呼び出し側が AK を消す */
export async function openAccountKey(
  recoveryKey: RecoveryKey,
  accountId: string,
  { version, wrap }: { version: number; wrap: Bytes },
): Promise<AccountKey | null> {
  const context = { account: accountId, target: accountId, version };
  return unwrapOrNull(await wrappingKeyFromRecoveryKey(recoveryKey), context, wrap);
}

/** パスキーの PRF の出力で AK を開く。合わなければ null。使い終わったら、呼び出し側が AK を消す */
export async function openAccountKeyWithPrf(
  prf: PrfOutput,
  accountId: string,
  { id, keyWrap }: PasskeyKeyWrap,
): Promise<AccountKey | null> {
  const context = passkeyWrapContext(accountId, id);
  return unwrapOrNull(await wrappingKeyFromPrf(prf), context, keyWrap);
}

/** 包みの対象は認証器の ID、版は AK の版 (docs/stage-2.md の「鍵」) */
export function passkeyWrapContext(accountId: string, passkeyId: string): WrapContext {
  return { account: accountId, target: passkeyId, version: ACCOUNT_KEY_VERSION };
}

async function unwrapOrNull(
  wrappingKey: WrappingKey<'passkey' | 'recovery'>,
  context: WrapContext,
  wrap: Bytes,
): Promise<AccountKey | null> {
  try {
    return await unwrapSecret(wrappingKey, context, wrap);
  } catch (error) {
    if (error instanceof CryptoError && error.code === 'decryption-failed') return null;
    throw error;
  }
}
