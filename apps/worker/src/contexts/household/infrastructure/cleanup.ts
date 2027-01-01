import { HOUSEHOLD_EVENT_LIFETIME } from '@torisetsu/domain/household';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { dayOf } from './conditions.ts';
import { NO_HANDOVER } from './handovers.ts';
import {
  householdCounts,
  householdDirectInvites,
  householdEvents,
  householdInvites,
  households,
} from './schema.ts';
import { NO_TAKEOVER, settled } from './takeovers.ts';

/** 1 回で消す知らせの数。片付けだけで D1 の無料の枠を使い切らない。残りは次の日に続ける */
const MAX_EVENTS = 10_000;

/** 切れた招待と譲る頼みと、終わった引き継ぎの申し出と、30 日たった知らせと、前の日の重さを消す */
export async function deleteExpiredHouseholdRows(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  await db.batch([
    // 1 日に招ける数で限りがある
    db.delete(householdInvites).where(sql`expires_at <= ${now}`),
    db.delete(householdDirectInvites).where(sql`expires_at <= ${now}`),
    db
      .update(households)
      .set(NO_HANDOVER)
      .where(sql`handover_expires_at <= ${now}`),
    db.update(households).set(NO_TAKEOVER).where(settled(now)),
    db
      .delete(householdEvents)
      .where(
        sql`(vault_id, created_at, id) IN (SELECT vault_id, created_at, id FROM household_events WHERE created_at <= ${now - HOUSEHOLD_EVENT_LIFETIME} LIMIT ${MAX_EVENTS})`,
      ),
    db.delete(householdCounts).where(sql`day < ${dayOf(now)}`),
  ]);
}
