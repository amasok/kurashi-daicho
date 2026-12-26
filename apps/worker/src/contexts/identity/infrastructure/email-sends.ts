import type { CountingPeriod } from '@torisetsu/domain/identity';
import { and, eq, or, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { emailSends } from './schema.ts';

interface Counter {
  readonly scope: string;
  readonly period: CountingPeriod;
}

/**
 * caps のどれも上限に達していないときだけ、counters をまとめて増やす。1 つの文で行う。
 * 達していたら読むだけで、1 行も書かない。
 */
export async function countSend(
  db: DrizzleD1Database,
  counters: readonly Counter[],
  caps: readonly (Counter & { readonly limit: number })[],
): Promise<boolean> {
  const rows = counters.map(
    ({ scope, period }) =>
      sql`SELECT ${scope} AS scope, ${period.name} AS period, 1 AS sent, 0 AS failures, ${period.endsAt} AS expires_at`,
  );
  const anyFull = or(
    ...caps.map(({ scope, period, limit }) =>
      and(
        eq(emailSends.scope, scope),
        eq(emailSends.period, period.name),
        sql`${emailSends.sent} >= ${limit}`,
      ),
    ),
  );
  const counted = await db
    .insert(emailSends)
    .select(
      sql`SELECT * FROM (${sql.join(rows, sql` UNION ALL `)}) WHERE NOT EXISTS (SELECT 1 FROM ${emailSends} WHERE ${anyFull})`,
    )
    .onConflictDoUpdate({
      target: [emailSends.scope, emailSends.period],
      set: { sent: sql`${emailSends.sent} + 1` },
    })
    .returning({ scope: emailSends.scope });
  return counted.length === counters.length;
}
