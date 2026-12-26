import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type { KeyChange } from '../application/ports.ts';
import { accounts, devices, notices, sessions } from './schema.ts';

/**
 * 鍵の変更を許すかどうかを、知らせを書く文の条件で確かめる。
 *
 * `record` を `batch` のはじめに置き、続く文の条件に `recorded` を入れる。1 つの batch は
 * 途中にほかの書き込みを挟まないので、知らせが書けたときだけ、変更も書ける。
 * @param when その変更に特有の条件
 */
export function keyChange(
  db: DrizzleD1Database,
  { session, authKeyHash, notice, now }: KeyChange,
  when?: SQL,
) {
  const allowed = and(
    eq(sessions.tokenHash, session.tokenHash),
    eq(sessions.state, 'open'),
    gt(sessions.expiresAt, now),
    eq(accounts.id, session.accountId),
    isNull(accounts.disabledAt),
    eq(accounts.authKeyHash, authKeyHash),
    isNull(devices.removedAt),
    when,
  );
  return {
    record: db
      .insert(notices)
      .select(
        sql`SELECT ${notice.id}, ${accounts.id}, ${notice.kind}, ${notice.createdAt}, ${notice.expiresAt} FROM ${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId} LEFT JOIN ${devices} ON ${devices.id} = ${sessions.deviceId} WHERE ${allowed}`,
      )
      .returning({ id: notices.id }),
    recorded: sql`EXISTS (SELECT 1 FROM notices AS recorded WHERE recorded.id = ${notice.id})`,
  };
}
