import { drizzle } from 'drizzle-orm/d1';
import { deleteEndedTokens } from '../contexts/agent/infrastructure/token-store.ts';
import { leaveAllHouseholds } from '../contexts/household/infrastructure/departures.ts';
import { deleteDetachedAccounts } from '../contexts/identity/infrastructure/cleanup.ts';
import { deleteUsage } from '../contexts/library/infrastructure/cleanup.ts';
import {
  deletePersonalVaults,
  removeAgentWraps,
} from '../contexts/vault/infrastructure/vault-store.ts';
import { DEPARTURE_ACCESS } from './dependencies/household.ts';

/**
 * 切り離して 30 日たったアカウントを、保管庫と記録ごと消す。どれかだけが残ったり、
 * 記録の使用量がずれたりしないように、それぞれのコンテキストの文をここで 1 つの batch にする (docs/architecture.md)。
 */
export async function deleteOldAccounts(d1: D1Database, now: number): Promise<void> {
  const { accountIds, remove } = deleteDetachedAccounts(d1, now);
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
