import {
  type AgentToken,
  deriveAgentTokenLookup,
  importVaultKey,
  type RecordKey,
  recordKeyFromVaultKey,
  unwrapSecret,
  wrappingKeyFromAgentToken,
} from '@torisetsu/crypto';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AgentSession, McpDependencies } from './ports.ts';

export async function findSession(
  { sessions, now }: McpDependencies,
  token: AgentToken,
): Promise<AgentSession | undefined> {
  return sessions.find(toBase64Url(await deriveAgentTokenLookup(token)), now());
}

/** 記録を開く鍵。取り出せない形で、要求の間だけ持つ。モジュールの変数に置かない */
export async function openRecordKey(
  { accountId, vaultId, keyVersion, keyWrap }: AgentSession,
  token: AgentToken,
): Promise<RecordKey> {
  const vaultKey = await unwrapSecret(
    await wrappingKeyFromAgentToken(token),
    { account: accountId, target: vaultId, version: keyVersion },
    fromBase64Url(keyWrap),
  );
  try {
    return await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  } finally {
    vaultKey.fill(0);
  }
}
