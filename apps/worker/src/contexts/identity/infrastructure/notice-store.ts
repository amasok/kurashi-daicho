import { countingPeriods } from '@torisetsu/domain/identity';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailLimits, NoticeStore } from '../application/ports.ts';
import { countSend } from './email-sends.ts';
import { notices } from './schema.ts';

/** 知らせの数。コードの数とは別に数える */
const SCOPE = 'notice';

export function noticeStore(d1: D1Database, limits: EmailLimits): NoticeStore {
  const db = drizzle(d1);
  return {
    listUnsent: (createdBefore, now, limit) =>
      db
        .select()
        .from(notices)
        .where(and(lte(notices.createdAt, createdBefore), gt(notices.expiresAt, now)))
        .orderBy(asc(notices.createdAt))
        .limit(limit),

    reserveSend(now) {
      const { day, month } = countingPeriods(now);
      const [perDay, perMonth] = [
        { scope: SCOPE, period: day, limit: limits.noticesPerDay },
        { scope: SCOPE, period: month, limit: limits.noticesPerMonth },
      ];
      return countSend(db, [perDay, perMonth], [perDay, perMonth]);
    },

    async remove(id) {
      await db.delete(notices).where(eq(notices.id, id));
    },
  };
}
