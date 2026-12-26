import { drizzle } from 'drizzle-orm/d1';
import { deleteDetachedAccounts } from '../contexts/identity/infrastructure/cleanup.ts';
import { deletePersonalVaults } from '../contexts/vault/infrastructure/vault-store.ts';

/**
 * 切り離して 30 日たったアカウントを、保管庫ごと消す。identity と vault のどちらかだけが
 * 残らないように、2 つのコンテキストの文をここで 1 つの batch にする (docs/architecture.md)。
 */
export async function deleteOldAccounts(d1: D1Database, now: number): Promise<void> {
  const { accountIds, remove } = deleteDetachedAccounts(d1, now);
  await drizzle(d1).batch([deletePersonalVaults(d1, accountIds), remove]);
}
