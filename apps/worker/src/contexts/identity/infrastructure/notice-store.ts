import { countingPeriods, NOTICE_SENDS_PER_ADDRESS } from '@torisetsu/domain/identity';
import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { type EmailLimits, IMPORTANT_NOTICES, type NoticeStore } from '../application/ports.ts';
import { countSend } from './email-sends.ts';
import { notices, resets } from './schema.ts';

/** 知らせの数。コードの数とは別に数える。宛先ごとの数は、後ろに種類とアドレスの HMAC を付ける */
const SCOPE = 'notice';

/** 待機リストから足した人への知らせは、持ち主がどれも運営者になる。宛先が違うので、1 通ずつ分けて数える */
const recipient = sql`CASE WHEN kind = 'waitlist-approved' THEN id END`;

const isImportant = inArray(notices.kind, [...IMPORTANT_NOTICES]);

export function noticeStore(d1: D1Database, limits: EmailLimits): NoticeStore {
  const db = drizzle(d1);
  return {
    async listUnsent(createdBefore, now, limit) {
      const { ordinary, perImportantKind } = NOTICE_SENDS_PER_ADDRESS;
      // place は同じアカウントの同じ枠の中、turn は同じアカウントの中の順番。暗号文は毎回変わるので、宛先では分けない
      const waiting = sql`SELECT id, account_id, created_at, ${isImportant} AS important, ${recipient} AS recipient, row_number() OVER (PARTITION BY account_id, ${recipient}, CASE WHEN ${isImportant} THEN kind END ORDER BY created_at, id) AS place FROM notices WHERE ${and(lte(notices.createdAt, createdBefore), gt(notices.expiresAt, now))}`;
      const ranked = sql`(SELECT id, important, row_number() OVER (PARTITION BY account_id, recipient ORDER BY important DESC, place, created_at, id) AS turn FROM (${waiting}) WHERE place <= CASE WHEN important THEN ${perImportantKind} ELSE ${ordinary} END) AS ranked`;
      const unsent = await db
        .select({ notice: notices })
        .from(notices)
        .innerJoin(ranked, sql`ranked.id = ${notices.id}`)
        .orderBy(
          sql`ranked.turn`,
          sql`ranked.important DESC`,
          asc(notices.createdAt),
          asc(notices.id),
        )
        .limit(limit);
      return unsent.map(({ notice: { emailCiphertext, emailKeyVersion, ...notice } }) =>
        emailCiphertext === null || emailKeyVersion === null
          ? notice
          : { ...notice, email: { ciphertext: emailCiphertext, keyVersion: emailKeyVersion } },
      );
    },

    reserveSend({ kind }, { emailHmac, resending }, now) {
      const { day, month } = countingPeriods(now);
      const important = IMPORTANT_NOTICES.includes(kind);
      const perDay = resending ? 1 : important ? 3 / 4 : 1 / 2;
      const all = [
        { scope: SCOPE, period: day, limit: share(limits.noticesPerDay, perDay) },
        {
          scope: SCOPE,
          period: month,
          limit: share(limits.noticesPerMonth, important ? 1 : 3 / 4),
        },
      ];
      const own = important
        ? {
            scope: `${SCOPE}:${kind}:${emailHmac}`,
            period: day,
            limit: NOTICE_SENDS_PER_ADDRESS.perImportantKind,
          }
        : {
            scope: `${SCOPE}:ordinary:${emailHmac}`,
            period: day,
            limit: NOTICE_SENDS_PER_ADDRESS.ordinary,
          };
      return countSend(db, [...all, own], [...all, own]);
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

/** 枠のうち、使ってよい数。残りは、大事な知らせと、1 日 1 回の送り直しに取っておく */
const share = (limit: number, ratio: number) => Math.max(1, Math.floor(limit * ratio));
