import { countingPeriods } from '@torisetsu/domain/identity';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Waitlist } from '../application/ports.ts';
import { anyFull, increase } from './email-sends.ts';
import { waitlist } from './schema.ts';

/** 受け付けた数を置く、`email_sends` の名前。アドレスの HMAC とは重ならない */
const SCOPE = 'anonymous:waitlist';

export interface WaitlistLimits {
  readonly perDay: number;
  /** 残しておく申し込みの、合計の数 */
  readonly total: number;
}

export function waitlistStore(d1: D1Database, { perDay, total }: WaitlistLimits): Waitlist {
  const db = drizzle(d1);
  return {
    async join({ id, emailHmac, ciphertext, keyVersion, requestedAt, expiresAt }) {
      const counter = { scope: SCOPE, period: countingPeriods(requestedAt).day, limit: perDay };
      const [joined] = await db.batch([
        db
          .insert(waitlist)
          .select(
            sql`SELECT ${id}, ${emailHmac}, ${ciphertext}, ${keyVersion}, ${requestedAt}, ${expiresAt} WHERE (SELECT count(*) FROM ${waitlist}) < ${total} AND NOT ${anyFull([counter])}`,
          )
          .returning({ id: waitlist.id }),
        increase(
          db,
          [counter],
          sql`EXISTS (SELECT 1 FROM ${waitlist} WHERE ${eq(waitlist.id, id)})`,
        ),
      ]);
      return joined.length === 1;
    },
  };
}
