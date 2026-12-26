import {
  type Bytes,
  decryptRecord,
  encryptRecord,
  type RecordContext,
  type RecordKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import { type NewerProduct, parseProduct, type Product } from '@torisetsu/domain/library';
import type { OpenedVault } from '../../vault/index.ts';
import type { ProductState } from './ports.ts';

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
  state: Extract<ProductState, { readonly record: Bytes }>,
): Promise<OpenedProduct | null> {
  let json: string;
  try {
    const context = contextOf(vault, state.id, state.version, state.keyVersion);
    const plaintext = await decryptRecord(vault.key, context, state.record);
    json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } catch {
    return null;
  }
  const parsed = parseProduct(json);
  if (parsed.status === 'editable') return parsed;
  if (parsed.status === 'invalid' || !parsed.product) return null;
  return { status: 'newer', product: parsed.product };
}

export function sealRecord(
  vault: RecordVault,
  id: string,
  version: number,
  product: Product,
): Promise<Bytes> {
  const context = contextOf(vault, id, version, vault.keyVersion);
  return encryptRecord(vault.key, context, new TextEncoder().encode(JSON.stringify(product)));
}

function contextOf(
  vault: RecordVault,
  id: string,
  version: number,
  keyVersion: number,
): RecordContext {
  return { vault: vault.id, keyVersion, type: 'product', id, version };
}
