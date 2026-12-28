import { AGAIN_AFTER } from '@torisetsu/domain/reminder';
import { type SQL, sql } from 'drizzle-orm';
import type { OpenSession } from '../../identity/index.ts';

/** identity・vault・household・library の表を読む条件。それぞれのコンテキストが組み立て、app/ が渡す */
export interface ReminderAccess {
  /** 開いたセッションが、まだ使える */
  readonly sessionOpen: (session: OpenSession, now: number) => SQL;
  /** それに加えて、書いてよいアカウント */
  readonly sessionWritable: (session: OpenSession, now: number) => SQL;
  /** 無効にも、切り離しにもなっていない */
  readonly accountAttached: (accountId: SQL) => SQL;
  /** 外していない端末と、使えるアカウントの組を選ぶ問い合わせ。列は `device_id` と `account_id` */
  readonly liveDevices: SQL;
  readonly vaultOpenable: (accountId: string | SQL, vaultId: string | SQL) => SQL;
  readonly vaultWritable: (accountId: string | SQL, vaultId: string | SQL) => SQL;
  /** その人が開ける保管庫の ID を選ぶ問い合わせ */
  readonly openableVaults: (accountId: string | SQL) => SQL;
  /** その共有の保管庫にいる人の ID を選ぶ問い合わせ */
  readonly membersOf: (vaultId: SQL) => SQL;
  /** 保管庫の中で、最後に付けた変更の番号 */
  readonly latestChange: (vaultId: string | SQL) => SQL;
  /** 記録の、いまの版。ないか、消してあれば NULL */
  readonly liveVersionOf: (vaultId: SQL, productId: SQL) => SQL<number | null>;
}

/** 表を読まずに、式の値だけを選ぶとき */
export const ONE_ROW = sql`(SELECT 1)`;

/** 上から順に見て、はじめに成り立たなかったものの名前。すべて成り立てば NULL */
export const firstUnmet = <Name extends string>(checks: readonly (readonly [Name, SQL])[]) =>
  sql<Name | null>`CASE ${sql.join(
    // 名前はコードの中の決まった文字だけ。D1 が 1 つの文に渡せる値は 100 個までなので、値にしない
    checks.map(
      ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
    ),
    sql` `,
  )} END`;

/** その宛先が、その保管庫を切っていない。ID は決まった長さなので、部分だけが合うことはない */
export const unmuted = (subscription: 'subscribed' | 'push_subscriptions', vaultId: SQL): SQL =>
  sql`instr(${sql.raw(subscription)}.muted, ${vaultId}) = 0`;

/** 相手に入っている。`signal` は、合図の行の名前 */
export const addressedTo = (accountId: string | SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM json_each(signal.schedule, '$.to') AS addressed WHERE addressed.value IN ('all', ${accountId}))`;

/** エージェントの読む文に入れる、合図の行。app/ が library に渡す */
export const signalRows = {
  recordsIn: (vaultId: string): SQL =>
    sql`SELECT held.record_id FROM reminder_signals AS held WHERE held.vault_id = ${vaultId}`,
  doneThroughOf: (vaultId: SQL, recordId: SQL): SQL<number | null> =>
    sql`(SELECT held.done_through FROM reminder_signals AS held WHERE held.vault_id = ${vaultId} AND held.record_id = ${recordId})`,
};

/** いま知らせている回があり、まだ済んでいない。最後の 1 度から 1 時間の間だけ */
export const isRinging = (now: number): SQL =>
  sql`(signal.round_at > coalesce(signal.done_through, -1) AND signal.round_at + (signal.sent - 1) * ${sql.raw(String(AGAIN_AFTER))} >= ${now - AGAIN_AFTER})`;

/** UTC の日付。上限を数えるのに使う */
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
