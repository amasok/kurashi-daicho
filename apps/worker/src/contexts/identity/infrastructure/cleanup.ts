import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { challenges, emailCodes, emailSends, notices, sessions } from './schema.ts';

// 1 つの表から 1 回で消す数。溜まりすぎても、D1 の無料の枠 (1 日 10 万行の書き込み) を
// 片付けだけで使い切らない
const MAX_ROWS = 10_000;

/** 期限の切れた行を消す。残っていても使えないので、遅れても困らない */
export async function deleteExpiredRows(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  const deleteExpired = (
    table:
      typeof sessions | typeof emailCodes | typeof challenges | typeof emailSends | typeof notices,
    key: SQL,
  ) =>
    db
      .delete(table)
      .where(
        sql`(${key}) IN (SELECT ${key} FROM ${table} WHERE expires_at <= ${now} LIMIT ${MAX_ROWS})`,
      );
  await db.batch([
    deleteExpired(sessions, sql`token_hash`),
    deleteExpired(emailCodes, sql`cookie_hash`),
    deleteExpired(challenges, sql`value`),
    deleteExpired(emailSends, sql`scope, period`),
    deleteExpired(notices, sql`id`),
  ]);
}
