import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type { KeyChange, KeyProof, LimitedOutcome, Notice } from '../application/ports.ts';
import { OPEN_SESSION_TABLES, openSession, writable } from './account-conditions.ts';
import type { DailyCount } from './own-writes.ts';
import { accounts, notices } from './schema.ts';

/**
 * 変更を許すかどうかを、知らせを書く文の条件で確かめる。
 *
 * `record` を `batch` のはじめに置き、続く文の条件に `recorded` を入れる。1 つの batch は
 * 途中にほかの書き込みを挟まないので、知らせが書けたときだけ、変更も書ける。
 * @param from `accounts` を含む、読む表
 */
export function recordNotice(
  db: DrizzleD1Database,
  notice: Omit<Notice, 'accountId'>,
  from: SQL,
  allowed: SQL | undefined,
) {
  return {
    record: db
      .insert(notices)
      .select(
        sql`SELECT ${notice.id}, ${accounts.id}, ${notice.kind}, ${notice.createdAt}, ${notice.expiresAt}, NULL, NULL FROM ${from} WHERE ${allowed}`,
      )
      .returning({ id: notices.id }),
    recorded: sql`EXISTS (SELECT 1 FROM notices AS recorded WHERE recorded.id = ${notice.id})`,
  };
}

/**
 * 鍵の変更を許すかどうか。その場の authKey と、開いたセッションが要る。
 * @param when その変更に特有の条件
 */
export function keyChange(db: DrizzleD1Database, change: KeyChange, when?: SQL) {
  return recordNotice(db, change.notice, OPEN_SESSION_TABLES, and(proven(change), when));
}

/** `OPEN_SESSION_TABLES` の行が、証しを示した人のもので、変えてよいか */
export const proven = ({ session, authKeyHash, now }: KeyProof) =>
  and(openSession(session, now), writable(), eq(accounts.authKeyHash, authKeyHash));

/**
 * 1 日の回数に上限のある、鍵の変更。`statements` を `batch` のはじめに置き、続く文の条件に
 * `recorded` を入れる。書けないときは、数える行も含めて、1 行も書かない。
 * @param when その変更に特有の条件。成り立たなければ `refused`
 * @param due 変えるものがあるか。なければ `unchanged`
 */
export function limitedKeyChange(
  db: DrizzleD1Database,
  change: KeyChange,
  { when, due = sql`1`, daily }: { when?: SQL; due?: SQL; daily: DailyCount },
) {
  const { record, recorded } = keyChange(db, change, and(when, due, sql`NOT ${daily.full}`));
  const decide = db
    .select({
      allowed:
        sql<number>`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${and(proven(change), when)})`.as(
          'allowed',
        ),
      // 名前がないと、列の名前が式の「1」になり、drizzle が順番を取り違える
      due: sql<number>`${due}`.as('due'),
    })
    .from(sql`(SELECT 1)`);
  return {
    statements: [decide, record, daily.count(recorded)] as const,
    recorded,
    outcomeOf: (
      [decided]: readonly { allowed: number; due: number }[],
      noticed: readonly unknown[],
    ): LimitedOutcome => {
      if (noticed.length === 1) return 'changed';
      if (decided?.allowed !== 1) return 'refused';
      return decided.due === 1 ? 'daily-limit' : 'unchanged';
    },
  };
}
