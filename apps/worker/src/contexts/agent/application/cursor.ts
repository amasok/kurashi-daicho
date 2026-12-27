import { decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AgentSession } from './ports.ts';

// 続きの場所は暗号化して渡す。中身を見せず、ほかの引数やほかのトークン、ほかの保管庫で使わせないため

/**
 * @param after ここまで見た、変更の番号
 * @param query 道具の名前と、`cursor` を除くすべての引数
 */
export async function sealCursor(
  session: AgentSession,
  key: RecordKey,
  after: number,
  query: readonly unknown[],
): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify([after, await hashOf(query)]));
  return toBase64Url(await encryptRecord(key, contextOf(session), plaintext));
}

/** 壊れているもの、ほかのトークンのもの、引数が違うものは undefined */
export async function openCursor(
  session: AgentSession,
  key: RecordKey,
  cursor: string,
  query: readonly unknown[],
): Promise<number | undefined> {
  let opened: unknown;
  try {
    const plaintext = await decryptRecord(key, contextOf(session), fromBase64Url(cursor));
    opened = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    return undefined;
  }
  // 共有の保管庫では、一緒に使う人も同じ鍵を持つので、sealCursor が作った形とは限らない
  if (!Array.isArray(opened)) return undefined;
  const [after, hash] = opened as unknown[];
  if (!Number.isSafeInteger(after) || hash !== (await hashOf(query))) return undefined;
  return after as number;
}

const contextOf = ({ id, vaultId, keyVersion }: AgentSession) => ({
  vault: vaultId,
  keyVersion,
  type: 'agent-cursor',
  id,
  version: 1,
});

/** 渡さなかった引数は null と同じになる */
async function hashOf(query: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(query));
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
