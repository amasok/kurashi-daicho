import { addDays, type CalendarDate, dateInJapan } from '@torisetsu/domain/library';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { PushQueue } from '../application/ports.ts';
import { type ReminderAccess, unmuted } from './conditions.ts';
import { DAYS_KEPT } from './reminder-store.ts';
import { pushSubscriptions } from './schema.ts';

/** 続けてこの回数失敗した宛先は消す。端末は、次に開いたときに登録し直す */
const MAX_FAILURES = 14;

/**
 * その宛先に、いま送る日があるか。`subscribed` は宛先の行、`stored` は知らせる日の行の名前。
 * 日付の並びを行に展開すると、読む行が増える。日ごとに、文字列の中を探す
 */
export const hasUnsentDay = (today: CalendarDate): SQL =>
  sql`(${sql.join(
    Array.from({ length: DAYS_KEPT + 1 }, (_, index) => {
      const day = addDays(today, index - DAYS_KEPT);
      return sql`(subscribed.last_sent_on < ${day} AND instr(stored.days, ${day}) > 0)`;
    }),
    sql` OR `,
  )})`;

export function pushQueue(
  d1: D1Database,
  access: Pick<ReminderAccess, 'liveDevices' | 'openableVaults'>,
): PushQueue {
  const db = drizzle(d1);
  return {
    async due(now, limit) {
      const today = dateInJapan(now);
      const vaultId = sql`stored.vault_id`;
      const rows = await db.all<{
        deviceId: string;
        endpoint: string;
        keyVersion: number;
        failures: number;
      }>(
        sql`SELECT subscribed.device_id AS deviceId, subscribed.endpoint AS endpoint, subscribed.endpoint_key_version AS keyVersion, subscribed.failures AS failures FROM push_subscriptions AS subscribed CROSS JOIN (${access.liveDevices}) AS live ON live.device_id = subscribed.device_id WHERE subscribed.last_sent_on < ${today} AND EXISTS (SELECT 1 FROM reminder_days AS stored WHERE ${vaultId} IN (${access.openableVaults(sql`live.account_id`)}) AND ${unmuted('subscribed', vaultId)} AND ${hasUnsentDay(today)}) ORDER BY subscribed.last_tried_at NULLS FIRST, subscribed.created_at, subscribed.device_id LIMIT ${limit}`,
      );
      return rows.map(({ deviceId, endpoint, keyVersion, failures }) => ({
        deviceId,
        endpoint: { ciphertext: endpoint, keyVersion },
        failures,
      }));
    },

    async record(results, now) {
      const statements = results.map(({ push, outcome }): BatchItem<'sqlite'> => {
        const { deviceId, endpoint, failures } = push;
        if (outcome === 'sent') {
          return db
            .update(pushSubscriptions)
            .set({ lastSentOn: dateInJapan(now), lastTriedAt: now, failures: 0 })
            .where(eq(pushSubscriptions.deviceId, deviceId));
        }
        // 送っている間に登録し直した宛先は、消しも数えもしない
        const same = and(
          eq(pushSubscriptions.deviceId, deviceId),
          eq(pushSubscriptions.endpoint, endpoint.ciphertext),
        );
        return outcome === 'gone' || failures + 1 >= MAX_FAILURES
          ? db.delete(pushSubscriptions).where(same)
          : db
              .update(pushSubscriptions)
              .set({ lastTriedAt: now, failures: failures + 1 })
              .where(same);
      });
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
    },
  };
}
