import {
  type CountingPeriod,
  countingPeriods,
  EMAIL_CODE,
  EMAIL_SENDS_PER_ADDRESS,
} from '@torisetsu/domain/identity';
import { and, eq, gt, lt, not, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailCodeStore, EmailLimits } from '../application/ports.ts';
import { emailCodes, emailSends } from './schema.ts';

/** アプリ全体の数 */
const ALL = 'all';
/** 許可していないアドレスの申し込みの数。上限には使わない */
const DENIED = 'denied';

export function emailCodeStore(d1: D1Database, limits: EmailLimits): EmailCodeStore {
  const db = drizzle(d1);
  return {
    async reserveSend(emailHmac, allowed, now) {
      const { tenMinutes, day, month } = countingPeriods(now);
      const total = allowed ? ALL : DENIED;
      const row = (scope: string, period: CountingPeriod) =>
        sql`SELECT ${scope} AS scope, ${period.name} AS period, 1 AS sent, 0 AS failures, ${period.endsAt} AS expires_at`;
      const full = (scope: string, period: CountingPeriod, limit: number) =>
        and(
          eq(emailSends.scope, scope),
          eq(emailSends.period, period.name),
          sql`${emailSends.sent} >= ${limit}`,
        );
      const rows = [
        row(emailHmac, tenMinutes),
        row(emailHmac, day),
        row(total, day),
        row(total, month),
      ];
      const anyFull = or(
        full(emailHmac, tenMinutes, EMAIL_SENDS_PER_ADDRESS.perTenMinutes),
        full(emailHmac, day, EMAIL_SENDS_PER_ADDRESS.perDay),
        full(ALL, day, limits.perDay),
        full(ALL, month, limits.perMonth),
      );
      // 4 つの数を、どれも上限に達していないときだけ、まとめて増やす
      const reserved = await db
        .insert(emailSends)
        .select(
          sql`SELECT * FROM (${sql.join(rows, sql` UNION ALL `)}) WHERE NOT EXISTS (SELECT 1 FROM ${emailSends} WHERE ${anyFull})`,
        )
        .onConflictDoUpdate({
          target: [emailSends.scope, emailSends.period],
          set: { sent: sql`${emailSends.sent} + 1` },
        })
        .returning({ scope: emailSends.scope });
      return allowed && reserved.length === rows.length;
    },

    async replaceRequest(request, previousCookieHash) {
      await db.batch([
        db.delete(emailCodes).where(eq(emailCodes.cookieHash, previousCookieHash)),
        db.insert(emailCodes).values(request),
      ]);
    },

    async consumeCode({ requestId, cookieHash, codeHmac, now }) {
      const { day } = countingPeriods(now);
      const matches = sql<number>`(${emailCodes.sent} = 1 AND ${emailCodes.codeHmac} = ${codeHmac})`;
      const usable = and(
        eq(emailCodes.cookieHash, cookieHash),
        eq(emailCodes.requestId, requestId),
        eq(emailCodes.used, false),
        lt(emailCodes.failures, EMAIL_CODE.maxFailures),
        gt(emailCodes.expiresAt, now),
      );
      const addressHasFailuresLeft = sql`NOT EXISTS (SELECT 1 FROM ${emailSends} WHERE ${and(
        eq(emailSends.scope, emailCodes.emailHmac),
        eq(emailSends.period, day.name),
        sql`${emailSends.failures} >= ${EMAIL_CODE.maxFailuresPerDay}`,
      )})`;
      const [, [checked]] = await db.batch([
        // 間違いを、アドレスの 1 日の数に足す。下の文で数が増える前に行う
        db
          .insert(emailSends)
          .select(
            sql`SELECT ${emailCodes.emailHmac}, ${day.name}, 0, 1, ${day.endsAt} FROM ${emailCodes} WHERE ${and(usable, not(matches))}`,
          )
          .onConflictDoUpdate({
            target: [emailSends.scope, emailSends.period],
            set: { failures: sql`${emailSends.failures} + 1` },
          }),
        // 回数を確かめるのと、数えるか使い捨てにするのを、1 つの文で行う
        db
          .update(emailCodes)
          .set({
            failures: sql`${emailCodes.failures} + (NOT ${matches})`,
            used: sql`${matches}`,
          })
          .where(and(usable, or(not(matches), addressHasFailuresLeft)))
          .returning({ emailHmac: emailCodes.emailHmac, used: emailCodes.used }),
      ]);
      return checked?.used ? checked.emailHmac : undefined;
    },
  };
}
