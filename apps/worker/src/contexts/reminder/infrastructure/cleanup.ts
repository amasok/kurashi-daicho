import { addDays, dateInJapan } from '@torisetsu/domain/library';
import { FINISHED_SIGNAL_DAYS } from '@torisetsu/domain/reminder';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { dayOf, type ReminderAccess, unmuted } from './conditions.ts';
import {
  pushSignatures,
  reminderCounts,
  reminderDays,
  reminderSignals,
  signalCounts,
} from './schema.ts';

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

/** 1 回で消す合図の数。書くときに、いつか消す分も数えてある (docs/cost.md) */
const MAX_SIGNALS = 300;

/**
 * 記録のない合図と、済んで 30 日たった 1 回だけのものの合図と、前の日の数と、使えない署名を消す。
 * 1 つ前のコードは、記録を消しても合図を残す
 */
export async function deleteUnwantedSignals(
  d1: D1Database,
  access: Pick<ReminderAccess, 'liveVersionOf'>,
  now: number,
): Promise<void> {
  const db = drizzle(d1);
  const finished = addDays(dateInJapan(now), -FINISHED_SIGNAL_DAYS);
  await db.batch([
    db
      .delete(reminderSignals)
      .where(
        sql`(vault_id, record_id) IN (SELECT signal.vault_id, signal.record_id FROM reminder_signals AS signal WHERE (json_extract(signal.schedule, '$.repeat') = 'once' AND json_extract(signal.schedule, '$.date') < ${finished}) OR ${access.liveVersionOf(sql`signal.vault_id`, sql`signal.record_id`)} IS NULL LIMIT ${MAX_SIGNALS})`,
      ),
    db.delete(signalCounts).where(sql`day < ${dayOf(now)}`),
    db.delete(pushSignatures).where(sql`usable_until <= ${now}`),
  ]);
}
