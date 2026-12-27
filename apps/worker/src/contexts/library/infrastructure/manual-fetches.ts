import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { OutsideFetches } from '../application/ports.ts';
import { type AccessConditions, dayOf, firstUnmet, ONE_ROW } from './conditions.ts';
import { manualFetches } from './schema.ts';

/** @param perDay アプリ全体で、1 日 (UTC) に外へ取りに行く回数。説明書と、公式サイトのページと画像で分け合う */
export function manualFetchCounter(
  d1: D1Database,
  access: Pick<AccessConditions, 'sessionOpen' | 'sessionWritable'>,
  perDay: number,
): OutsideFetches {
  const db = drizzle(d1);
  return {
    async count(session, now) {
      const day = dayOf(now);
      const outcome = firstUnmet<'unauthenticated' | 'read-only' | 'daily-limit'>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        [
          'daily-limit',
          sql`coalesce((SELECT fetches FROM manual_fetches WHERE day = ${day}), 0) < ${perDay}`,
        ],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(manualFetches)
          .select(sql`SELECT ${day}, 1 WHERE ${outcome} IS NULL`)
          .onConflictDoUpdate({
            target: manualFetches.day,
            set: { fetches: sql`${manualFetches.fetches} + 1` },
          }),
      ]);
      return decided?.outcome ?? 'counted';
    },
  };
}
