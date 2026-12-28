import { addDays, dateInJapan } from '@torisetsu/domain/library';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { Refusal, ReminderStore } from '../application/ports.ts';
import { dayOf, firstUnmet, ONE_ROW, type ReminderAccess, unmuted } from './conditions.ts';
import { pushSubscriptions, reminderCounts, reminderDays } from './schema.ts';

export interface ReminderLimits {
  /** 知らせる日を、アプリ全体で 1 日 (UTC) に書ける回数 */
  readonly daysPerDay: number;
  /** 宛先を、アプリ全体で 1 日に書ける回数 */
  readonly subscriptionsPerDay: number;
}

/** 1 つの保管庫の知らせる日を、1 日に書ける回数 */
const MAX_WRITES_PER_VAULT = 20;
/** 1 人が通知を受けられる端末の数 */
const MAX_DEVICES = 10;
/** 送れなかった日を、何日前まで残すか */
export const DAYS_KEPT = 3;

export function reminderStore(
  d1: D1Database,
  access: ReminderAccess,
  limits: ReminderLimits,
): ReminderStore {
  const db = drizzle(d1);

  /** 許すかどうかを確かめ、許すときだけ回数を増やす。続く文の条件に `counted` を入れる */
  const countWrite = (
    kind: 'days_writes' | 'subscription_writes',
    perDay: number,
    now: number,
    checks: readonly (readonly [Refusal, SQL])[],
  ) => {
    const [day, operationId] = [dayOf(now), crypto.randomUUID()];
    const outcome = firstUnmet<Refusal>([
      ...checks,
      [
        'daily-limit',
        sql`coalesce((SELECT counted.${sql.raw(kind)} FROM reminder_counts AS counted WHERE counted.day = ${day}), 0) < ${perDay}`,
      ],
    ]);
    const [days, subscriptions] = kind === 'days_writes' ? [1, 0] : [0, 1];
    return {
      decide: db.select({ outcome }).from(ONE_ROW),
      count: db
        .insert(reminderCounts)
        .select(
          sql`SELECT ${day}, ${days}, ${subscriptions}, ${operationId} WHERE ${outcome} IS NULL`,
        )
        .onConflictDoUpdate({
          target: reminderCounts.day,
          set: {
            daysWrites: sql`${reminderCounts.daysWrites} + excluded.days_writes`,
            subscriptionWrites: sql`${reminderCounts.subscriptionWrites} + excluded.subscription_writes`,
            operationId: sql`excluded.operation_id`,
          },
        }),
      counted: sql`EXISTS (SELECT 1 FROM reminder_counts AS counted WHERE counted.day = ${day} AND counted.operation_id = ${operationId})`,
    };
  };

  /**
   * その保管庫の通知を受ける端末があるか。開ける人は、書こうとしている本人と、共有の保管庫にいる人だけ。
   * 人から先にたどり、宛先のすべてを読まない
   */
  const wanted = (accountId: string, vaultId: SQL) =>
    sql<number>`EXISTS (SELECT 1 FROM (${access.liveDevices}) AS live CROSS JOIN push_subscriptions AS subscribed ON subscribed.device_id = live.device_id WHERE live.account_id IN (SELECT ${accountId} UNION ALL ${access.membersOf(vaultId)}) AND ${unmuted('subscribed', vaultId)})`;

  return {
    async findMuted(session, now) {
      const [found] = await db
        .select({ muted: pushSubscriptions.muted })
        .from(pushSubscriptions)
        .where(
          sql`${pushSubscriptions.deviceId} = ${session.deviceId} AND ${access.sessionOpen(session, now)}`,
        );
      return found && (JSON.parse(found.muted) as string[]);
    },

    async listVaults(session, now) {
      const { accountId } = session;
      const id = sql`opened.vault_id`;
      const rows = await db.all<{
        id: string;
        wanted: number;
        generation: number | null;
        change: number | null;
      }>(
        sql`SELECT ${id} AS id, ${wanted(accountId, id)} AS wanted, stored.generation AS generation, stored.change AS change FROM (${access.openableVaults(accountId)}) AS opened LEFT JOIN reminder_days AS stored ON stored.vault_id = ${id} WHERE ${access.sessionWritable(session, now)} AND ${access.vaultWritable(accountId, id)}`,
      );
      return rows.map(({ id, wanted, generation, change }) => ({
        id,
        wanted: wanted === 1,
        current: generation === null || change === null ? null : { generation, change },
      }));
    },

    async putSubscription(session, { endpoint, mutedVaultIds, signals }, now) {
      const { accountId, deviceId } = session;
      const { decide, count, counted } = countWrite(
        'subscription_writes',
        limits.subscriptionsPerDay,
        now,
        [
          ['unauthenticated', access.sessionOpen(session, now)],
          [
            'read-only',
            sql`${access.sessionWritable(session, now)} AND ${access.accountAttached(sql`${accountId}`)}`,
          ],
        ],
      );
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .insert(pushSubscriptions)
          .select(
            // 前の分がまとめて届かないように、入れた日に送ったことにする
            sql`SELECT ${deviceId}, ${endpoint.ciphertext}, ${endpoint.keyVersion}, ${JSON.stringify(mutedVaultIds)}, ${dateInJapan(now)}, NULL, 0, ${now}, ${signals ? 1 : 0}, NULL WHERE ${counted}`,
          )
          .onConflictDoUpdate({
            target: pushSubscriptions.deviceId,
            // 送った日と試した日時は残す。登録し直しても、同じ日にもう一度は届かない
            set: {
              endpoint: sql`excluded.endpoint`,
              endpointKeyVersion: sql`excluded.endpoint_key_version`,
              muted: sql`excluded.muted`,
              failures: 0,
              createdAt: sql`excluded.created_at`,
              signals: sql`excluded.signals`,
            },
          }),
        db
          .delete(pushSubscriptions)
          .where(
            sql`${pushSubscriptions.deviceId} IN (SELECT older.device_id FROM devices AS own JOIN push_subscriptions AS older ON older.device_id = own.id WHERE own.account_id = ${accountId} AND own.id <> ${deviceId} ORDER BY older.created_at DESC, older.device_id LIMIT -1 OFFSET ${MAX_DEVICES - 1}) AND ${counted}`,
          ),
      ]);
      return outcomeOf(decided);
    },

    async removeSubscription(session, now) {
      await removeSubscriptions(
        d1,
        sql`SELECT ${session.deviceId}`,
        access.sessionOpen(session, now),
      );
    },

    async putDays(session, { vaultId, generation, change, days }, now) {
      const { accountId } = session;
      const [vault, day, today] = [sql`${vaultId}`, dayOf(now), dateInJapan(now)];
      const { decide, count, counted } = countWrite('days_writes', limits.daysPerDay, now, [
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, vaultId)],
        ['view-only', access.vaultWritable(accountId, vaultId)],
        [
          'version-conflict',
          // まだない番号を付けられると、ほかの人の端末が書けなくなる
          sql`${change} <= ${access.latestChange(vaultId)} AND NOT EXISTS (SELECT 1 FROM reminder_days AS stored WHERE stored.vault_id = ${vaultId} AND stored.generation = ${generation} AND stored.change > ${change})`,
        ],
        ['not-wanted', wanted(accountId, vault)],
        [
          'daily-limit',
          sql`coalesce((SELECT stored.writes FROM reminder_days AS stored WHERE stored.vault_id = ${vaultId} AND stored.written_on = ${day}), 0) < ${MAX_WRITES_PER_VAULT}`,
        ],
      ]);
      // 前の並びから残す日。新しい並びより前の日だけなので、先頭に足せば近い順のまま
      const kept = Array.from({ length: DAYS_KEPT }, (_, index) =>
        addDays(today, index - DAYS_KEPT),
      )
        .filter((past) => !days.includes(past) && past < (days[0] ?? today))
        .map((past) => {
          const text = JSON.stringify(past);
          return sql`CASE WHEN instr(${reminderDays.days}, ${text}) > 0 THEN ${`${text},`} ELSE '' END`;
        });
      const merged = kept.length
        ? sql`'[' || replace(${sql.join(kept, sql` || `)} || substr(excluded.days, 2), ',]', ']')`
        : sql`excluded.days`;
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .insert(reminderDays)
          .select(
            sql`SELECT ${vaultId}, ${generation}, ${change}, ${JSON.stringify(days)}, ${day}, 1 WHERE ${counted}`,
          )
          .onConflictDoUpdate({
            target: reminderDays.vaultId,
            set: {
              generation: sql`excluded.generation`,
              change: sql`excluded.change`,
              days: merged,
              writes: sql`CASE WHEN ${reminderDays.writtenOn} = excluded.written_on THEN ${reminderDays.writes} + 1 ELSE 1 END`,
              writtenOn: sql`excluded.written_on`,
            },
          }),
      ]);
      return outcomeOf(decided);
    },
  };
}

/** 書けたら `outcome` は NULL */
function outcomeOf(decided: { readonly outcome: Refusal | null } | undefined): Refusal | 'done' {
  if (!decided) throw new Error('reminder write was not decided');
  return decided.outcome ?? 'done';
}

/**
 * 端末の宛先を消す文。ログアウトや、端末を外すときに、identity の文と 1 つの batch で流す
 * @param deviceIds 端末の ID を選ぶ問い合わせ
 */
export function removeSubscriptions(
  d1: D1Database,
  deviceIds: SQL,
  when: SQL,
): BatchItem<'sqlite'> & PromiseLike<unknown> {
  return drizzle(d1)
    .delete(pushSubscriptions)
    .where(sql`${pushSubscriptions.deviceId} IN (${deviceIds}) AND ${when}`);
}

/** ほかのコンテキストの文に入れる、`removeSubscriptions` で消すものがあるかの条件 */
export const subscribed = (deviceIds: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${pushSubscriptions} WHERE ${pushSubscriptions.deviceId} IN (${deviceIds}))`;
