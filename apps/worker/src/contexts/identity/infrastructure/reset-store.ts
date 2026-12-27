import { RESET } from '@torisetsu/domain/identity';
import { and, eq, gt, isNotNull, isNull, lte, not, or, type SQL, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { Notice, ResetStore } from '../application/ports.ts';
import { recordNotice } from './key-change.ts';
import { accounts, notices, resets, sessions } from './schema.ts';

/** 申し込まれていて、取り消されても期限切れにもなっていない */
export function resetPending(now: number): SQL {
  return and(
    isNull(resets.cancelledAt),
    or(
      and(isNull(resets.notifiedAt), gt(resets.requestedAt, now - RESET.noticeWithin)),
      // 否定しても使えるように、NULL との比較を残さない
      and(isNotNull(resets.notifiedAt), gt(resets.notifiedAt, now - RESET.lifetime)),
    ),
  ) as SQL;
}

/** 作り直しが申し込まれていない。開いた要求で取り消すので、当てはまらないのは、間に申し込まれたときだけ */
export function noResetPending(accountId: string, now: number): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${resets} WHERE ${and(eq(resets.accountId, accountId), resetPending(now))})`;
}

/** 確定できる日数に入っている。知らせがまだなら選ばれない */
export function resetConfirmable(now: number): SQL {
  return and(
    isNull(resets.cancelledAt),
    lte(resets.notifiedAt, now - RESET.wait),
    gt(resets.notifiedAt, now - RESET.lifetime),
  ) as SQL;
}

export function resetStore(d1: D1Database): ResetStore {
  const db = drizzle(d1);
  return {
    async request(session, notice) {
      const { accountId, createdAt: now } = notice;
      const blocked = and(isNotNull(resets.cancelledAt), gt(resets.blockedUntil, now)) as SQL;
      const { record, recorded } = recordNotice(
        db,
        notice,
        sql`${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId} LEFT JOIN ${resets} ON ${resets.accountId} = ${accounts.id}`,
        and(
          verifiedByEmail(session, now),
          isNull(accounts.disabledAt),
          isNull(accounts.detachedAt),
          or(isNull(resets.accountId), not(or(blocked, resetPending(now)) as SQL)),
        ),
      );
      const [noticed] = await db.batch([
        record,
        db.delete(resets).where(and(eq(resets.accountId, accountId), recorded)),
        db
          .insert(resets)
          .select(sql`SELECT ${accountId}, ${now}, NULL, NULL, NULL WHERE ${recorded}`),
      ]);
      return noticed.length === 1;
    },

    async cancel(notice) {
      const { record, rest } = cancelReset(db, notice);
      const [noticed] = await db.batch([record, ...rest]);
      return noticed.length === 1;
    },
  };
}

/** メールのコードで入った、鍵待ちのセッションが続いている */
export function verifiedByEmail(session: { tokenHash: string; accountId: string }, now: number) {
  return and(
    eq(sessions.tokenHash, session.tokenHash),
    eq(sessions.state, 'key-pending'),
    eq(sessions.accountId, session.accountId),
    isNull(sessions.passkeyId),
    gt(sessions.expiresAt, now),
  ) as SQL;
}

/**
 * 申し込まれていれば取り消す文。`record` が行を返したら、取り消した。
 * @param when 取り消すための、ほかの条件
 */
export function cancelReset(db: DrizzleD1Database, notice: Notice, when?: SQL) {
  const { accountId, createdAt: now } = notice;
  const { record, recorded } = recordNotice(
    db,
    notice,
    sql`${accounts} JOIN ${resets} ON ${resets.accountId} = ${accounts.id}`,
    and(eq(accounts.id, accountId), isNull(accounts.detachedAt), resetPending(now), when),
  );
  return {
    record,
    rest: [
      db
        .update(resets)
        .set({ cancelledAt: now, blockedUntil: now + RESET.blockAfterCancel })
        .where(and(eq(resets.accountId, accountId), recorded)),
      // まだ送れていない申し込みの知らせは、もう要らない
      db
        .delete(notices)
        .where(
          and(eq(notices.accountId, accountId), eq(notices.kind, 'reset-requested'), recorded),
        ),
    ],
  } as const;
}
