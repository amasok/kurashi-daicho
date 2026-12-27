import {
  decryptRecord,
  encryptRecord,
  type RecordContext,
  type RecordKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import { type NewerProduct, parseProduct, type Product } from '@torisetsu/domain/library';
import type { OpenedVault } from '../../vault/index.ts';
import type { SealedRecord } from './ports.ts';

/** 保管庫の、記録を開く鍵 */
export interface RecordVault {
  readonly id: string;
  readonly keyVersion: number;
  readonly key: RecordKey;
}

/** 形を確かめ終わった中身。新しい画面が書いたものは、見るだけにする */
export type OpenedProduct =
  | { readonly status: 'editable'; readonly product: Product }
  | { readonly status: 'newer'; readonly product: NewerProduct };

export async function recordVault({ id, keyVersion, key }: OpenedVault): Promise<RecordVault> {
  return { id, keyVersion, key: await recordKeyFromVaultKey(key) };
}

/** 開けない・形が合わない・新しすぎて読めない、はどれも null にする */
export async function openRecord(
  vault: RecordVault,
  id: string,
  sealed: SealedRecord,
): Promise<OpenedProduct | null> {
  let json: string;
  try {
    const context = contextOf(vault, id, sealed.version, sealed.keyVersion);
    const plaintext = await decryptRecord(vault.key, context, sealed.record);
    json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } catch {
    return null;
  }
  const parsed = parseProduct(json);
  if (parsed.status === 'editable') return parsed;
  if (parsed.status === 'invalid' || !parsed.product) return null;
  return { status: 'newer', product: parsed.product };
}

/** @param version これから書く版 */
export async function sealRecord(
  vault: RecordVault,
  id: string,
  version: number,
  product: Product | NewerProduct,
): Promise<SealedRecord> {
  const context = contextOf(vault, id, version, vault.keyVersion);
  const plaintext = new TextEncoder().encode(JSON.stringify(product));
  const record = await encryptRecord(vault.key, context, plaintext);
  return { version, keyVersion: vault.keyVersion, record };
}

function contextOf(
  vault: RecordVault,
  id: string,
  version: number,
  keyVersion: number,
): RecordContext {
  return { vault: vault.id, keyVersion, type: 'product', id, version };
}
