import { decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import {
  type Kind,
  type NewerProduct,
  oneLine,
  parseProduct,
  type Product,
} from '@torisetsu/domain/library';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AgentSession, SealedProduct } from './ports.ts';

// 製品とトークンの名前の暗号文を、開くか作る。平文のバイト列は、使い終わったら 0 で埋める

export type AnyProduct = Product | NewerProduct;

/** 名前を開けないトークンの、代わりの名前 */
const UNKNOWN_AGENT = 'AI のエージェント';

/** 種類が「人」の記録。許可を作るまでは、どの道具にも、ないものとして扱う (docs/stage-6.md) */
export const HIDDEN = 'hidden';

/**
 * 暗号文を開く。どの道具も、ここを通る
 * @returns 開けない・形が合わない・新しすぎて読めない、はどれも undefined
 */
export async function openProduct(
  { vaultId, keyVersion }: AgentSession,
  key: RecordKey,
  sealed: SealedProduct,
): Promise<AnyProduct | typeof HIDDEN | undefined> {
  if (sealed.keyVersion !== keyVersion) return undefined;
  const { id, version } = sealed;
  let json: string;
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const plaintext = await decryptRecord(key, context, fromBase64Url(sealed.record));
    try {
      json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return undefined;
  }
  const parsed = parseProduct(json);
  const product = parsed.status === 'invalid' ? undefined : parsed.product;
  if (product) return product.kind === PERSON ? HIDDEN : product;
  // 読めないものの数にも、「人」を入れない
  return isPerson(json) ? HIDDEN : undefined;
}

const PERSON: Kind = 'person';

/** 形が合わない記録でも、種類だけは見る */
function isPerson(json: string): boolean {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && 'kind' in value && value.kind === PERSON;
  } catch {
    return false;
  }
}

/** @param version 書いた後の版 */
export async function sealProduct(
  { vaultId, keyVersion }: AgentSession,
  key: RecordKey,
  { id, version }: Pick<SealedProduct, 'id' | 'version'>,
  product: Product,
): Promise<{ readonly record: string; readonly bytes: number }> {
  const plaintext = new TextEncoder().encode(JSON.stringify(product));
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const record = await encryptRecord(key, context, plaintext);
    return { record: toBase64Url(record), bytes: record.length };
  } finally {
    plaintext.fill(0);
  }
}

/** トークンに付けた名前 */
export async function openAgentName(
  { id, vaultId, keyVersion, name }: AgentSession,
  key: RecordKey,
): Promise<string> {
  try {
    const context = { vault: vaultId, keyVersion, type: 'agent-token', id, version: 1 };
    const plaintext = await decryptRecord(key, context, fromBase64Url(name));
    const opened = oneLine(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)).trim();
    plaintext.fill(0);
    return opened !== '' && opened.length <= MAX_AGENT_NAME_LENGTH ? opened : UNKNOWN_AGENT;
  } catch {
    return UNKNOWN_AGENT;
  }
}
