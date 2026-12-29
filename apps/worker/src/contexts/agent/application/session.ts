import {
  type AgentToken,
  deriveAgentTokenLookup,
  importVaultKey,
  openPreviousKey,
  type RecordKey,
  recordKeyFromVaultKey,
  unwrapSecret,
  type VaultKey,
  wrappingKeyFromAgentToken,
} from '@torisetsu/crypto';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type {
  AgentLogin,
  AgentSession,
  AgentVaultKey,
  McpDependencies,
  PausedLogin,
} from './ports.ts';

export async function findSession(
  { sessions, now }: McpDependencies,
  token: AgentToken,
): Promise<AgentLogin | PausedLogin | undefined> {
  return sessions.find(toBase64Url(await deriveAgentTokenLookup(token)), now());
}

/** 1 つの保管庫の記録を開く鍵。取り出せない形で、要求の間だけ持つ。モジュールの変数に置かない */
export interface VaultKeys {
  /** いまの版。書くときは、いつもこれを使う */
  readonly current: RecordKey;
  /** その版の鍵。たどれなければ undefined */
  readonly at: (keyVersion: number) => Promise<RecordKey | undefined>;
}

/** 前の版の鍵を、いくつ前までたどるか。CPU の枠から決める (docs/stage-5.md の「エージェント」) */
const MAX_PREVIOUS_KEYS = 5;

export async function openVaultKeys(session: AgentSession, token: AgentToken): Promise<VaultKeys> {
  const current = await openRecordKey(session, session.accountId, token);
  const opened = new Map([[session.keyVersion, Promise.resolve<RecordKey | undefined>(current)]]);
  // 前の版の記録があるときだけ、新しいほうから順に開く。同じ鍵を 2 度は開かない
  const at = (keyVersion: number): Promise<RecordKey | undefined> => {
    const known = opened.get(keyVersion);
    if (known) return known;
    const next = opening(session, keyVersion, at);
    opened.set(keyVersion, next);
    return next;
  };
  return { current, at };
}

async function opening(
  { vaultId: vault, keyVersion: currentVersion, previousKeys }: AgentSession,
  wanted: number,
  at: VaultKeys['at'],
): Promise<RecordKey | undefined> {
  const chain = previousKeys
    .filter(({ keyVersion }) => keyVersion <= currentVersion)
    .slice(-MAX_PREVIOUS_KEYS);
  const link = chain.find(({ previousVersion }) => previousVersion === wanted);
  if (!link || link.keyVersion <= wanted) return undefined;
  const newer = await at(link.keyVersion);
  if (!newer) return undefined;
  const context = { vault, keyVersion: link.keyVersion, previousVersion: wanted };
  try {
    return await toRecordKey(await openPreviousKey(newer, context, fromBase64Url(link.key)));
  } catch {
    // 開けない鍵で書いた記録だけを、読めないものとする
    return undefined;
  }
}

export async function openRecordKey(
  { vaultId, keyVersion, keyWrap }: AgentVaultKey,
  accountId: string,
  token: AgentToken,
): Promise<RecordKey> {
  return toRecordKey(
    await unwrapSecret(
      await wrappingKeyFromAgentToken(token),
      { account: accountId, target: vaultId, version: keyVersion },
      fromBase64Url(keyWrap),
    ),
  );
}

async function toRecordKey(vaultKey: VaultKey): Promise<RecordKey> {
  try {
    return await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  } finally {
    vaultKey.fill(0);
  }
}
