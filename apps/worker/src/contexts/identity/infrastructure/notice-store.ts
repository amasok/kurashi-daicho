import { countingPeriods } from '@torisetsu/domain/identity';
import { and, asc, eq, gt, isNull, lte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailLimits, NoticeStore } from '../application/ports.ts';
import { countSend } from './email-sends.ts';
import { notices, resets } from './schema.ts';

/** 知らせの数。コードの数とは別に数える */
const SCOPE = 'notice';

export function noticeStore(d1: D1Database, limits: EmailLimits): NoticeStore {
  const db = drizzle(d1);
  return {
    async listUnsent(createdBefore, now, limit) {
      const unsent = await db
        .select()
        .from(notices)
        .where(and(lte(notices.createdAt, createdBefore), gt(notices.expiresAt, now)))
        .orderBy(asc(notices.createdAt))
        .limit(limit);
      return unsent.map(({ emailCiphertext, emailKeyVersion, ...notice }) =>
        emailCiphertext === null || emailKeyVersion === null
          ? notice
          : { ...notice, email: { ciphertext: emailCiphertext, keyVersion: emailKeyVersion } },
      );
    },

    reserveSend(now) {
      const { day, month } = countingPeriods(now);
      const [perDay, perMonth] = [
        { scope: SCOPE, period: day, limit: limits.noticesPerDay },
        { scope: SCOPE, period: month, limit: limits.noticesPerMonth },
      ];
      return countSend(db, [perDay, perMonth], [perDay, perMonth]);
    },

    async markSent({ id, accountId, kind, createdAt }, now) {
      const remove = db.delete(notices).where(eq(notices.id, id));
      if (kind !== 'reset-requested') {
        await remove;
        return;
      }
      await db.batch([
        remove,
        db
          .update(resets)
          .set({ notifiedAt: now })
          .where(
            and(
              eq(resets.accountId, accountId),
              // この知らせと一緒に書いた申し込みだけ
              eq(resets.requestedAt, createdAt),
              isNull(resets.notifiedAt),
              isNull(resets.cancelledAt),
            ),
          ),
      ]);
    },

    async remove(id) {
      await db.delete(notices).where(eq(notices.id, id));
    },
  };
}
