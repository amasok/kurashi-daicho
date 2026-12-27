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

/** UTC の日付。上限を数えるのに使う */
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
