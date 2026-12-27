import { drizzle } from 'drizzle-orm/d1';
import { deleteEndedTokens } from '../contexts/agent/infrastructure/token-store.ts';
import { leaveAllHouseholds } from '../contexts/household/infrastructure/departures.ts';
import {
  deleteDetachedAccounts,
  detachedAccountIds,
  MAX_ACCOUNTS,
} from '../contexts/identity/infrastructure/cleanup.ts';
import { deleteUsage } from '../contexts/library/infrastructure/cleanup.ts';
import {
  deletePersonalVaults,
  removeAgentWraps,
} from '../contexts/vault/infrastructure/vault-store.ts';
import { DEPARTURE_ACCESS } from './dependencies/household.ts';

/**
 * 切り離して 30 日たったアカウントを、保管庫と記録ごと消す。どれかだけが残ったり、
 * 記録の使用量がずれたりしないように、それぞれのコンテキストの文をここで 1 つの batch にする (docs/architecture.md)。
 *
 * まとめて消せなければ、1 つずつ消す。使用量がずれているなどで消せないものがあっても、ほかの人の分は進める。
 * @param reportFailure 1 つずつの失敗
 */
export async function deleteOldAccounts(
  d1: D1Database,
  now: number,
  reportFailure: () => void,
): Promise<void> {
  try {
    await deleteAccounts(d1, now);
    return;
  } catch {
    // どれが消せないのかは、1 つずつ試さないと分からない
  }
  let deleted = 0;
  for (const accountId of await detachedAccountIds(d1, now)) {
    if (deleted === MAX_ACCOUNTS) return;
    try {
      await deleteAccounts(d1, now, accountId);
      deleted += 1;
    } catch {
      reportFailure();
    }
  }
}

async function deleteAccounts(d1: D1Database, now: number, only?: string): Promise<void> {
  const { accountIds, remove } = deleteDetachedAccounts(d1, now, only);
  await drizzle(d1).batch([
    // 共有の保管庫に入れたものを、残る人の分に数え直してから、使用量を消す
    ...leaveAllHouseholds(d1, DEPARTURE_ACCESS, accountIds, now),
    ...deleteUsage(d1, accountIds),
    deletePersonalVaults(d1, accountIds),
    remove,
  ]);
}

/** 止めたトークンと期限の切れたトークンを、鍵の包みと一緒に消す */
export async function deleteOldTokens(d1: D1Database, now: number): Promise<void> {
  const { ended, remove } = deleteEndedTokens(d1, now);
  await drizzle(d1).batch([removeAgentWraps(d1, ended), remove]);
}
