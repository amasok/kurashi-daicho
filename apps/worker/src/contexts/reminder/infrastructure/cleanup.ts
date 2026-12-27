import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { dayOf, type ReminderAccess, unmuted } from './conditions.ts';
import { reminderCounts, reminderDays } from './schema.ts';

/** 1 回で消す保管庫の数。docs/cost.md の、通知の行の数に収める。残りは次の日に続ける */
const MAX_VAULTS = 15;

/** 通知を受ける人がいなくなった保管庫の知らせる日と、前の日の回数を消す */
export async function deleteUnwantedReminders(
  d1: D1Database,
  access: Pick<ReminderAccess, 'liveDevices' | 'openableVaults'>,
  now: number,
): Promise<void> {
  const db = drizzle(d1);
  const vaultId = sql`received.vault_id`;
  await db.batch([
    db
      .delete(reminderDays)
      .where(
        sql`vault_id IN (SELECT stored.vault_id FROM reminder_days AS stored WHERE stored.vault_id NOT IN (SELECT ${vaultId} FROM push_subscriptions AS subscribed CROSS JOIN (${access.liveDevices}) AS live ON live.device_id = subscribed.device_id CROSS JOIN reminder_days AS received WHERE ${vaultId} IN (${access.openableVaults(sql`live.account_id`)}) AND ${unmuted('subscribed', vaultId)}) LIMIT ${MAX_VAULTS})`,
      ),
    db.delete(reminderCounts).where(sql`day < ${dayOf(now)}`),
  ]);
}
