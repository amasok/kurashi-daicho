import { countingPeriods, NOTICE_SENDS_PER_ADDRESS } from '@torisetsu/domain/identity';
import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  type EmailLimits,
  IMPORTANT_NOTICES,
  LATER_NOTICES,
  type NoticeKind,
  type NoticeStore,
} from '../application/ports.ts';
import { countSend } from './email-sends.ts';
import { notices, resets } from './schema.ts';

/** 知らせの数。コードの数とは別に数える。宛先ごとの数は、後ろに種類とアドレスの HMAC を付ける */
const SCOPE = 'notice';

/** 待機リストから足した人への知らせは、持ち主がどれも運営者になる。宛先が違うので、1 通ずつ分けて数える */
const recipient = sql`CASE WHEN kind = 'waitlist-approved' THEN id END`;

const isImportant = inArray(notices.kind, [...IMPORTANT_NOTICES]);
const isLater = inArray(notices.kind, [...LATER_NOTICES]);
type Tier = 'important' | 'ordinary' | 'later';
/** 全体の枠のうち、その知らせが使ってよいところまでの割合。残りは、大事なものと、1 日 1 回の送り直しに取っておく */
const SHARES: Record<Tier, { readonly now: number; readonly resent: number; month: number }> = {
  important: { now: 3 / 4, resent: 1, month: 1 },
  ordinary: { now: 1 / 2, resent: 1, month: 3 / 4 },
  later: { now: 1 / 4, resent: 1 / 4, month: 1 / 2 },
};
const tierOf = (kind: NoticeKind): Tier => {
  if (IMPORTANT_NOTICES.includes(kind)) return 'important';
  return LATER_NOTICES.includes(kind) ? 'later' : 'ordinary';
};
/** 宛先ごとの数え方。大事な知らせなどは種類ごとに、ほかはまとめて数える */
const ownCountOf = (kind: NoticeKind): { readonly name: string; readonly limit: number } => {
  const { ordinary, perImportantKind, later, codeFailures } = NOTICE_SENDS_PER_ADDRESS;
  if (kind === 'code-failures') return { name: kind, limit: codeFailures };
  const tier = tierOf(kind);
  if (tier === 'ordinary') return { name: tier, limit: ordinary };
  return { name: kind, limit: tier === 'important' ? perImportantKind : later };
};

export function noticeStore(d1: D1Database, limits: EmailLimits): NoticeStore {
  const db = drizzle(d1);
  return {
    async listUnsent(createdBefore, now, limit) {
      const { ordinary, perImportantKind, later } = NOTICE_SENDS_PER_ADDRESS;
      // place は同じアカウントの同じ枠の中、turn は同じアカウントの中の順番。暗号文は毎回変わるので、宛先では分けない
      const waiting = sql`SELECT id, account_id, created_at, ${isImportant} AS important, ${isLater} AS later, ${recipient} AS recipient, row_number() OVER (PARTITION BY account_id, ${recipient}, CASE WHEN ${isImportant} OR ${isLater} THEN kind END ORDER BY created_at, id) AS place FROM notices WHERE ${and(lte(notices.createdAt, createdBefore), gt(notices.expiresAt, now))}`;
      const ranked = sql`(SELECT id, important, later, row_number() OVER (PARTITION BY account_id, recipient ORDER BY later, important DESC, place, created_at, id) AS turn FROM (${waiting}) WHERE place <= CASE WHEN important THEN ${perImportantKind} WHEN later THEN ${later} ELSE ${ordinary} END) AS ranked`;
      const unsent = await db
        .select({ notice: notices })
        .from(notices)
        .innerJoin(ranked, sql`ranked.id = ${notices.id}`)
        .orderBy(
          sql`ranked.later`,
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
      const { now: atOnce, resent, month: perMonth } = SHARES[tierOf(kind)];
      const all = [
        {
          scope: SCOPE,
          period: day,
          limit: share(limits.noticesPerDay, resending ? resent : atOnce),
        },
        {
          scope: SCOPE,
          period: month,
          limit: share(limits.noticesPerMonth, perMonth),
        },
      ];
      const { name, limit } = ownCountOf(kind);
      const own = { scope: `${SCOPE}:${name}:${emailHmac}`, period: day, limit };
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
