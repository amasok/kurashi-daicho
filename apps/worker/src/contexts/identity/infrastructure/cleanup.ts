import { DETACHED_LIFETIME } from '@torisetsu/domain/identity';
import { lte, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import {
  accounts,
  allowedPeople,
  challenges,
  emailCodes,
  emailSends,
  notices,
  sessions,
  waitlist,
} from './schema.ts';

// 1 つの表から 1 回で消す数。溜まりすぎても、D1 の無料の枠 (1 日 10 万行の書き込み) を
// 片付けだけで使い切らない
const MAX_ROWS = 10_000;

/** 期限の切れた行を消す。残っていても使えないので、遅れても困らない */
export async function deleteExpiredRows(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  const deleteExpired = (
    table:
      | typeof sessions
      | typeof emailCodes
      | typeof challenges
      | typeof emailSends
      | typeof notices
      | typeof waitlist,
    key: SQL,
    when: SQL = sql`1`,
  ) =>
    db
      .delete(table)
      .where(
        sql`(${key}) IN (SELECT ${key} FROM ${table} WHERE expires_at <= ${now} AND ${when} LIMIT ${MAX_ROWS})`,
      );
  await db.batch([
    deleteExpired(sessions, sql`token_hash`),
    deleteExpired(emailCodes, sql`cookie_hash`),
    deleteExpired(challenges, sql`value`),
    deleteExpired(emailSends, sql`scope, period`),
    // 待機リストから足した人への知らせは、あきらめた後も、送れなかったことを運営者に見せるために残す
    deleteExpired(
      notices,
      sql`id`,
      sql`NOT (kind = 'waitlist-approved' AND id IN (SELECT allowed.id FROM ${allowedPeople} AS allowed))`,
    ),
    deleteExpired(waitlist, sql`id`),
  ]);
}

/** 切り離したアカウントを 1 回で消す数。製品など、1 つで数千行が一緒に消えるので、少なめにする */
export const MAX_ACCOUNTS = 10;

/**
 * 切り離して、残す日数を過ぎたアカウントを消す文。鍵・端末・セッションなどの行も一緒に消える。
 *
 * ほかのコンテキストの中身も同じ batch で消せるように、消すアカウントの ID を選ぶ問い合わせも返す。
 * 付け戻しと重なっても、先に書いたほうだけが通る。`remove` は最後に置く。
 * @param only このアカウントだけにする。日数は、同じように確かめる
 */
export function deleteDetachedAccounts(
  d1: D1Database,
  now: number,
  only?: string,
): { accountIds: SQL; remove: BatchItem<'sqlite'> } {
  const chosen = only === undefined ? sql`` : sql`AND expired.id = ${only}`;
  const accountIds = sql`SELECT expired.id FROM accounts AS expired WHERE expired.detached_at <= ${now - DETACHED_LIFETIME} ${chosen} ORDER BY expired.detached_at, expired.id LIMIT ${MAX_ACCOUNTS}`;
  return {
    accountIds,
    remove: drizzle(d1)
      .delete(accounts)
      .where(sql`${accounts.id} IN (${accountIds})`),
  };
}

/** 1 つずつ試すときに見る数。消せないものが先に並んでいても、その後ろまで届くようにする */
const MAX_CANDIDATES = 10;

/** 残す日数を過ぎたアカウントの ID。消せないものが多くても、いつかはほかの人の番が来るように、順番は決めない */
export async function detachedAccountIds(d1: D1Database, now: number): Promise<string[]> {
  const found = await drizzle(d1)
    .select({ id: accounts.id })
    .from(accounts)
    .where(lte(accounts.detachedAt, now - DETACHED_LIFETIME))
    .orderBy(sql`random()`)
    .limit(MAX_CANDIDATES);
  return found.map(({ id }) => id);
}
