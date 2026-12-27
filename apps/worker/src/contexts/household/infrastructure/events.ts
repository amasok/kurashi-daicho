import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { householdEvents } from './schema.ts';

/** 記録を外へ移した知らせを足す文。library の文と 1 つの batch で流す。app/ が渡す */
export function addMovedOutEvent(
  d1: D1Database,
  event: {
    readonly vaultId: string;
    /** 移した人 */
    readonly accountId: string;
    readonly id: string;
    readonly keyVersion: number;
    readonly content: string;
    readonly createdAt: number;
  },
  when: SQL,
): BatchItem<'sqlite'> {
  return drizzle(d1)
    .insert(householdEvents)
    .select(
      sql`SELECT ${event.vaultId}, ${event.createdAt}, ${event.id}, 'moved-out', ${event.accountId}, ${event.keyVersion}, ${event.content} WHERE ${when}`,
    );
}
