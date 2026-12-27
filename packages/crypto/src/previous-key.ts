import type { Bytes } from './bytes.ts';
import { CryptoError } from './error.ts';
import { recordAdditionalData, type RecordKey } from './record.ts';
import { open, seal } from './seal.ts';
import { KEY_LENGTH, type VaultKey } from './secrets.ts';

/** どの版の鍵を、どの版の鍵で暗号化したか。開くときに 1 つでも違えば失敗する */
export interface PreviousKeyContext {
  /** 家族の保管庫の ID */
  readonly vault: string;
  /** 暗号化した側の、新しい鍵の版 */
  readonly keyVersion: number;
  /** 中に入れた鍵の版。D1 を戻した後は飛ぶので、1 つ前とは限らない */
  readonly previousVersion: number;
}

/**
 * 1 つ前の版の VK を、新しい VK から導いた記録の鍵で暗号化する。形は包みと同じ 61 バイト。
 * @param recordKey 新しい VK の記録の鍵
 */
export async function sealPreviousKey(
  recordKey: RecordKey,
  context: PreviousKeyContext,
  previousKey: VaultKey,
): Promise<Bytes> {
  if (previousKey.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return seal(recordKey.key, additionalData(context), previousKey);
}

/** 使い終わったら 0 で埋める */
export async function openPreviousKey(
  recordKey: RecordKey,
  context: PreviousKeyContext,
  sealed: Bytes,
): Promise<VaultKey> {
  return (await open(recordKey.key, additionalData(context), sealed, KEY_LENGTH)) as VaultKey;
}

function additionalData({ vault, keyVersion, previousVersion }: PreviousKeyContext): Bytes {
  if (previousVersion >= keyVersion) throw new CryptoError('invalid-input');
  return recordAdditionalData({
    vault,
    keyVersion,
    type: 'previous-key',
    id: vault,
    version: previousVersion,
  });
}
