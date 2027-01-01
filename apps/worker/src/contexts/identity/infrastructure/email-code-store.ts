import {
  CODE_FAILURE_ALARM,
  countingPeriods,
  EMAIL_CODE,
  EMAIL_SENDS_PER_ADDRESS,
} from '@torisetsu/domain/identity';
import { and, eq, gt, lt, not, or, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { CodeAttempt, EmailCodeStore, EmailLimits } from '../application/ports.ts';
import { countSend } from './email-sends.ts';
import { emailCodes, emailSends } from './schema.ts';

/** アプリ全体の、コードの数 */
const ALL = 'all';
/** 許可していないアドレスの申し込みの数。上限には使わない */
const DENIED = 'denied';
/** コードの間違いが続いたことを、その日に運営者に知らせた印 */
const ALARMED = 'code-failures';

export function emailCodeStore(d1: D1Database, limits: EmailLimits): EmailCodeStore {
  const db = drizzle(d1);
  return {
    async reserveSend(emailHmac, allowed, now) {
      const { tenMinutes, day, month } = countingPeriods(now);
      const total = allowed ? ALL : DENIED;
      const counted = await countSend(
        db,
        [
          { scope: emailHmac, period: tenMinutes },
          { scope: emailHmac, period: day },
          { scope: total, period: day },
          { scope: total, period: month },
        ],
        [
          { scope: emailHmac, period: tenMinutes, limit: EMAIL_SENDS_PER_ADDRESS.perTenMinutes },
          { scope: emailHmac, period: day, limit: EMAIL_SENDS_PER_ADDRESS.perDay },
          { scope: ALL, period: day, limit: limits.perDay },
          { scope: ALL, period: month, limit: limits.perMonth },
        ],
      );
      return allowed && counted;
    },

    async replaceRequest(request, previousCookieHash) {
      await db.batch([
        db.delete(emailCodes).where(eq(emailCodes.cookieHash, previousCookieHash)),
        db.insert(emailCodes).values(request),
      ]);
    },

    async consumeCode(attempt) {
      const [, alarmed, [checked]] = await db.batch([
        countFailure(attempt),
        markAlarm(attempt),
        // 回数を確かめるのと、数えるか使い捨てにするのを、1 つの文で行う
        db
          .update(emailCodes)
          .set({
            failures: sql`${emailCodes.failures} + (NOT ${matches(attempt)})`,
            used: sql`${matches(attempt)}`,
          })
          .where(and(usable(attempt), or(not(matches(attempt)), failuresLeft(attempt.now))))
          .returning({ emailHmac: emailCodes.emailHmac, used: emailCodes.used }),
      ]);
      return {
        emailHmac: checked?.used ? checked.emailHmac : undefined,
        alarming: alarmed.length > 0,
      };
    },

    async checkCode(attempt) {
      const [, alarmed, , [found]] = await db.batch([
        countFailure(attempt),
        markAlarm(attempt),
        db
          .update(emailCodes)
          .set({ failures: sql`${emailCodes.failures} + 1` })
          .where(and(usable(attempt), not(matches(attempt)))),
        db
          .select({ emailHmac: emailCodes.emailHmac })
          .from(emailCodes)
          .where(codeAccepted(attempt)),
      ]);
      return { emailHmac: found?.emailHmac, alarming: alarmed.length > 0 };
    },
  };

  /** 間違いを、アドレスの 1 日の数に足す。コードの数が増える前に行う */
  function countFailure(attempt: CodeAttempt) {
    const { day } = countingPeriods(attempt.now);
    return db
      .insert(emailSends)
      .select(
        sql`SELECT ${emailCodes.emailHmac}, ${day.name}, 0, 1, ${day.endsAt} FROM ${emailCodes} WHERE ${and(usable(attempt), not(matches(attempt)))}`,
      )
      .onConflictDoUpdate({
        target: [emailSends.scope, emailSends.period],
        set: { failures: sql`${emailSends.failures} + 1` },
      });
  }

  /**
   * いま数えた間違いで、決めた数に達していたら印を置く。置けるのは 1 日に 1 度だけで、置いた要求だけが
   * 知らせる。`countFailure` の次に、コードの数が増える前に行う。許可の有無では、文も読む行も変えない。
   * 全部の行を足すのは、間違いを数えたときだけで、印を置いた後は足さない
   */
  function markAlarm(attempt: CodeAttempt) {
    const { day } = countingPeriods(attempt.now);
    const ofDay = eq(emailSends.period, day.name);
    const marked = sql`EXISTS (SELECT 1 FROM ${emailSends} WHERE ${and(eq(emailSends.scope, ALARMED), ofDay)})`;
    const ofAddress = sql`(SELECT ${emailSends.failures} FROM ${emailSends} WHERE ${and(eq(emailSends.scope, emailCodes.emailHmac), ofDay)})`;
    const ofAll = sql`(SELECT sum(${emailSends.failures}) FROM ${emailSends} WHERE ${ofDay})`;
    const reached = sql`CASE WHEN ${marked} THEN 0 WHEN ${ofAddress} >= ${CODE_FAILURE_ALARM.perAddress} THEN 1 ELSE ${ofAll} >= ${CODE_FAILURE_ALARM.total} END`;
    return db
      .insert(emailSends)
      .select(
        sql`SELECT ${ALARMED}, ${day.name}, 0, 0, ${day.endsAt} FROM ${emailCodes} WHERE ${and(usable(attempt), not(matches(attempt)), reached)}`,
      )
      .onConflictDoNothing()
      .returning({ scope: emailSends.scope });
  }
}

const matches = ({ codeHmac }: CodeAttempt) =>
  sql<number>`(${emailCodes.sent} = 1 AND ${emailCodes.codeHmac} = ${codeHmac})`;

const usable = ({ requestId, cookieHash, now }: CodeAttempt) =>
  and(
    eq(emailCodes.cookieHash, cookieHash),
    eq(emailCodes.requestId, requestId),
    eq(emailCodes.used, false),
    lt(emailCodes.failures, EMAIL_CODE.maxFailures),
    gt(emailCodes.expiresAt, now),
  );

/** そのアドレスの、1 日に間違えられる回数が残っている */
const failuresLeft = (now: number) =>
  sql`NOT EXISTS (SELECT 1 FROM ${emailSends} WHERE ${and(
    eq(emailSends.scope, emailCodes.emailHmac),
    eq(emailSends.period, countingPeriods(now).day.name),
    sql`${emailSends.failures} >= ${EMAIL_CODE.maxFailuresPerDay}`,
  )})`;

/** コードが合っていて、まだ使える。数えも使い捨てにもしないので、書く文の条件に入れる */
export function codeAccepted(attempt: CodeAttempt): SQL {
  return and(usable(attempt), matches(attempt), failuresLeft(attempt.now)) as SQL;
}
