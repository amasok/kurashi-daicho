import type { CountingPeriod } from '@torisetsu/domain/identity';
import { and, eq, or, type SQL, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { emailSends } from './schema.ts';

interface Counter {
  readonly scope: string;
  readonly period: CountingPeriod;
  /** 1 回で増やす数。なければ 1 */
  readonly amount?: number;
}

type Cap = Counter & { readonly limit: number };

/**
 * caps のどれも上限に達していないときだけ、counters をまとめて増やす。1 つの文で行う。
 * 達していたら読むだけで、1 行も書かない。
 * @param when ほかの条件
 */
export async function countSend(
  db: DrizzleD1Database,
  counters: readonly Counter[],
  caps: readonly Cap[],
  when: SQL = sql`1`,
): Promise<boolean> {
  const counted = await increase(db, counters, sql`NOT ${anyFull(caps)} AND ${when}`);
  return counted.length === counters.length;
}

/** 上限のどれかに達しているかの条件 */
export function anyFull(caps: readonly Cap[]): SQL {
  const reached = caps.map(({ scope, period, limit, amount = 1 }) =>
    and(
      eq(emailSends.scope, scope),
      eq(emailSends.period, period.name),
      sql`${emailSends.sent} > ${limit - amount}`,
    ),
  );
  return sql`EXISTS (SELECT 1 FROM ${emailSends} WHERE ${or(...reached)})`;
}

/** counters をまとめて増やす文。条件が成り立たなければ、1 行も書かない */
export function increase(db: DrizzleD1Database, counters: readonly Counter[], when: SQL) {
  const rows = counters.map(
    ({ scope, period, amount = 1 }) =>
      sql`SELECT ${scope} AS scope, ${period.name} AS period, ${amount} AS sent, 0 AS failures, ${period.endsAt} AS expires_at`,
  );
  return db
    .insert(emailSends)
    .select(sql`SELECT * FROM (${sql.join(rows, sql` UNION ALL `)}) WHERE ${when}`)
    .onConflictDoUpdate({
      target: [emailSends.scope, emailSends.period],
      set: { sent: sql`${emailSends.sent} + excluded.sent` },
    })
    .returning({ scope: emailSends.scope });
}
