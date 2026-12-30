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
  let json: string;
  try {
    const plaintext = await decrypt(vault, id, sealed);
    if (!plaintext) return null;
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

/**
 * 中身を変えずに、いまの鍵で暗号化し直す。別の保管庫へ移すなら、版 1 にする。この画面が知らない項目も失わない
 * @returns 開けなければ null
 */
export async function resealRecord(
  from: RecordVault,
  id: string,
  sealed: SealedRecord,
  to: RecordVault,
  newId: string,
  version = 1,
): Promise<SealedRecord | null> {
  const plaintext = await decrypt(from, id, sealed).catch(() => null);
  if (!plaintext) return null;
  const context = contextOf(to, newId, version, to.keyVersion);
  return {
    version,
    keyVersion: to.keyVersion,
    record: await encryptRecord(to.key, context, plaintext),
  };
}

/** @returns その版の鍵がなければ null。開けなければ投げる */
async function decrypt(vault: RecordVault, id: string, sealed: SealedRecord) {
  const key = vault.keys.get(sealed.keyVersion);
  if (!key) return null;
  return decryptRecord(key, contextOf(vault, id, sealed.version, sealed.keyVersion), sealed.record);
}

function contextOf(
  vault: RecordVault,
  id: string,
  version: number,
  keyVersion: number,
): RecordContext {
  return { vault: vault.id, keyVersion, type: 'product', id, version };
}
