import { AGAIN_AFTER } from '@torisetsu/domain/reminder';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { DueSignal, SignalKey, SignalQueue } from '../application/ports.ts';
import {
  addressedTo,
  dayOf,
  isRinging,
  ONE_ROW,
  type ReminderAccess,
  unmuted,
} from './conditions.ts';
import { pushSubscriptions, reminderSignals, signalCounts } from './schema.ts';

/** 1 回に見る、いま知らせている合図の数。1 時間の 4 回分 */
const MAX_RINGING = 200;

/** リマインダーの合図を進め、送る宛先を選ぶ (docs/stage-8.md の「選んで送る」) */
export function signalQueue(
  d1: D1Database,
  access: Pick<ReminderAccess, 'liveDevices' | 'vaultOpenable' | 'liveVersionOf'>,
): SignalQueue {
  const db = drizzle(d1);

  /** まだ送れていない印のある宛先。古い印は使わない */
  const isWaiting = (now: number) =>
    sql`subscribed.signals = 1 AND subscribed.signaled_at > ${now - AGAIN_AFTER}`;

  /**
   * 名前を渡した合図の、相手の端末を選ぶ問い合わせ。その保管庫をもう開けない人、相手でない人、
   * 保管庫を切った端末は、ここで外れる。宛先のほうから見て、合図の表のすべては読まない
   * @param columns `subscribed` の列
   * @param named `v` と `r` のある、合図の JSON の並び
   * @param step どの合図を使うか
   */
  const receiving = (columns: SQL, named: string, when: SQL, step: SQL) =>
    sql`WITH ringing AS MATERIALIZED (SELECT signal.vault_id, signal.schedule FROM json_each(${named}) AS named CROSS JOIN reminder_signals AS signal ON signal.vault_id = named.value ->> 'v' AND signal.record_id = named.value ->> 'r' WHERE ${step} AND ${access.liveVersionOf(sql`signal.vault_id`, sql`signal.record_id`)} IS NOT NULL) SELECT ${columns} FROM push_subscriptions AS subscribed CROSS JOIN (${access.liveDevices}) AS live ON live.device_id = subscribed.device_id WHERE ${when} AND EXISTS (SELECT 1 FROM ringing AS signal WHERE ${addressedTo(sql`live.account_id`)} AND ${unmuted('subscribed', sql`signal.vault_id`)} AND ${access.vaultOpenable(sql`live.account_id`, sql`signal.vault_id`)})`;

  return {
    async due(now, limit) {
      // 時刻の来たものを先に並べる。表は 1 度だけ見る
      const [rows, [state]] = await db.batch([
        db
          .select({
            vaultId: sql<string>`signal.vault_id`,
            recordId: sql<string>`signal.record_id`,
            schedule: sql<string>`signal.schedule`,
            doneThrough: sql<number | null>`signal.done_through`,
            roundAt: sql<number | null>`signal.round_at`,
            sent: sql<number>`signal.sent`,
            nextAt: sql<number | null>`signal.next_at`,
          })
          .from(sql`reminder_signals AS signal`)
          .where(sql`signal.next_at <= ${now} OR ${isRinging(now)}`)
          .orderBy(
            sql`signal.next_at <= ${now} IS TRUE DESC, signal.next_at, signal.vault_id, signal.record_id`,
          )
          .limit(limit + MAX_RINGING),
        db
          .select({
            isWaiting: sql<number>`EXISTS (SELECT 1 FROM push_subscriptions AS subscribed WHERE ${isWaiting(now)})`,
            used: sql<number>`coalesce((SELECT counted.sends FROM signal_counts AS counted WHERE counted.day = ${dayOf(now)}), 0)`,
          })
          .from(ONE_ROW),
      ]);
      if (!state) throw new Error('signals were not read');
      const isDue = ({ nextAt }: DueSignal) => nextAt !== null && nextAt <= now;
      return {
        signals: rows.filter(isDue).slice(0, limit),
        ringing: rows.map(({ vaultId, recordId }): SignalKey => ({ vaultId, recordId })),
        isWaiting: state.isWaiting === 1,
        used: state.used,
      };
    },

    async advance(steps, ringing, now, limit) {
      const named = JSON.stringify(
        steps.map(({ vaultId, recordId, schedule, from, roundAt, sent, nextAt, sends }) => ({
          ...{ v: vaultId, r: recordId, schedule, from },
          ...{ round: roundAt, sent, next: nextAt, sends },
        })),
      );
      const field = (name: string) => sql.raw(`(step.value ->> '${name}')`);
      const waiting = (columns: SQL) =>
        sql`${receiving(
          columns,
          JSON.stringify(ringing.map(({ vaultId, recordId }) => ({ v: vaultId, r: recordId }))),
          isWaiting(now),
          isRinging(now),
        )} ORDER BY subscribed.last_tried_at NULLS FIRST, subscribed.signaled_at, subscribed.created_at, subscribed.device_id LIMIT ${limit}`;
      const [, , , pushes] = await db.batch([
        // 進める前に、これから進めるものの相手に印を付ける。後にすると、重なって動いた Cron が
        // 進めたものにも当たり、2 通届く
        db
          .update(pushSubscriptions)
          .set({ signaledAt: now })
          .where(
            sql`${pushSubscriptions.deviceId} IN (${receiving(
              sql`subscribed.device_id`,
              named,
              sql`subscribed.signals = 1`,
              sql`named.value ->> 'sends' = 1 AND signal.schedule = named.value ->> 'schedule' AND signal.next_at = named.value ->> 'from' AND coalesce(signal.done_through, -1) < named.value ->> 'round'`,
            )})`,
          ),
        // 読んだ後に「やった」が入ったか、決まりが変わったものは、ここで外れる
        db
          .update(reminderSignals)
          .set({
            roundAt: field('round'),
            sent: field('sent'),
            nextAt: field('next'),
          })
          .from(sql`json_each(${named}) AS step`)
          .where(
            sql`${reminderSignals.vaultId} = ${field('v')} AND ${reminderSignals.recordId} = ${field('r')} AND ${reminderSignals.schedule} = ${field('schedule')} AND ${reminderSignals.nextAt} = ${field('from')}`,
          ),
        // 送る前に数える。途中で落ちても、上限を超えて送り続けない。送れる台数より多く印を付けたら、
        // その数にする。1 つにつき 2 行に収めるため (docs/cost.md)
        db
          .insert(signalCounts)
          .select(
            sql`SELECT ${dayOf(now)}, 0, 0, used.sends, '' FROM (SELECT ${steps.length} + max((SELECT count(*) FROM (${waiting(sql`1`)})), (SELECT count(*) FROM push_subscriptions AS marked WHERE marked.signaled_at = ${now})) AS sends) AS used WHERE used.sends > 0`,
          )
          .onConflictDoUpdate({
            target: signalCounts.day,
            set: { sends: sql`${signalCounts.sends} + excluded.sends` },
          }),
        db
          .select({
            deviceId: sql<string>`chosen.device_id`,
            endpoint: sql<string>`chosen.endpoint`,
            keyVersion: sql<number>`chosen.endpoint_key_version`,
          })
          .from(
            sql`(${waiting(sql`subscribed.device_id, subscribed.endpoint, subscribed.endpoint_key_version`)}) AS chosen`,
          ),
      ]);
      return pushes.map(({ deviceId, endpoint, keyVersion }) => ({
        deviceId,
        endpoint: { ciphertext: endpoint, keyVersion },
        failures: 0,
      }));
    },

    // 続けて失敗した数は増やさない。15 分ごとに数えると、数時間止まっただけで、宛先が消えるため
    async record(results, now) {
      const statements = results.map(({ push, outcome }): BatchItem<'sqlite'> => {
        const same = and(
          eq(pushSubscriptions.deviceId, push.deviceId),
          eq(pushSubscriptions.endpoint, push.endpoint.ciphertext),
        );
        if (outcome === 'gone') return db.delete(pushSubscriptions).where(same);
        return (
          db
            .update(pushSubscriptions)
            // 届いたときは、試した日時を変えない。変えると、期限の通知の順番が後ろになる
            .set(outcome === 'sent' ? { signaledAt: null } : { lastTriedAt: now })
            .where(same)
        );
      });
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
    },
  };
}
