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
  /** 新しく書くものに使う、いまの鍵の版 */
  readonly keyVersion: number;
  readonly key: RecordKey;
  /** 鍵の版ごとの鍵。いまの鍵も入る。前の版の記録は、その版の鍵で開く */
  readonly keys: ReadonlyMap<number, RecordKey>;
}

/** 形を確かめ終わった中身。新しい画面が書いたものは、見るだけにする */
export type OpenedProduct =
  | { readonly status: 'editable'; readonly product: Product }
  | { readonly status: 'newer'; readonly product: NewerProduct };

export async function recordVault(vault: OpenedVault): Promise<RecordVault> {
  const { id, keyVersion, previous = [] } = vault;
  const key = await recordKeyFromVaultKey(vault.key);
  const before = await Promise.all(
    previous.map(async (held) => [held.keyVersion, await recordKeyFromVaultKey(held.key)] as const),
  );
  return { id, keyVersion, key, keys: new Map([...before, [keyVersion, key]]) };
}

/** 開けない・形が合わない・新しすぎて読めない、はどれも null にする */
export async function openRecord(
  vault: RecordVault,
  id: string,
  sealed: SealedRecord,
): Promise<OpenedProduct | null> {
  const key = vault.keys.get(sealed.keyVersion);
  if (!key) return null;
  let json: string;
  try {
    const context = contextOf(vault, id, sealed.version, sealed.keyVersion);
    const plaintext = await decryptRecord(key, context, sealed.record);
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
