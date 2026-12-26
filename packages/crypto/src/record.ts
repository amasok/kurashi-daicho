import { type Bytes, encodeFields, uint32, utf8, versionNumber } from './bytes.ts';
import { deriveRecordAesKey } from './derive.ts';
import { CryptoError } from './error.ts';
import { FORMAT_VERSION, open, seal } from './seal.ts';
import type { PlainBytes } from './secrets.ts';

/** 記録を暗号化する鍵。ほかの用途の鍵と取り違えないように、種類を一緒に持つ */
export interface RecordKey {
  readonly kind: 'record';
  readonly key: CryptoKey;
}

/** 記録がどれのものか。開くときに 1 つでも違えば失敗する */
export interface RecordContext {
  /** 保管庫の ID */
  readonly vault: string;
  /** 保管庫の鍵の版。1 から始める */
  readonly keyVersion: number;
  /** 記録の種類。種類ごとの名前は docs/stage-3.md の「暗号」 */
  readonly type: string;
  /** 記録の ID */
  readonly id: string;
  /** 記録の版。1 から始める */
  readonly version: number;
}

/** 端末に置いた VK (importVaultKey) から、記録を暗号化する鍵を導く */
export async function recordKeyFromVaultKey(vaultKey: CryptoKey): Promise<RecordKey> {
  return { kind: 'record', key: await deriveRecordAesKey(vaultKey) };
}

/** 形式の版 (1 バイト) + IV (12) + 暗号文 + 認証タグ (16) を返す */
export async function encryptRecord(
  recordKey: RecordKey,
  context: RecordContext,
  plaintext: PlainBytes,
): Promise<Bytes> {
  if (plaintext.length === 0) throw new CryptoError('invalid-input');
  return seal(recordKey.key, recordAdditionalData(context), plaintext);
}

export async function decryptRecord(
  recordKey: RecordKey,
  context: RecordContext,
  encrypted: Bytes,
): Promise<Bytes> {
  return open(recordKey.key, recordAdditionalData(context), encrypted);
}

export function recordAdditionalData(context: RecordContext): Bytes {
  return encodeFields(
    utf8('torisetsu/record'),
    uint32(FORMAT_VERSION),
    utf8(context.vault),
    versionNumber(context.keyVersion),
    utf8(context.type),
    utf8(context.id),
    versionNumber(context.version),
  );
}
