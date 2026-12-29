import { asc, desc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { RateStore } from '../application/daily-rate.ts';
import { usdRates } from './schema.ts';

export function rateStore(d1: D1Database): RateStore {
  const db = drizzle(d1);
  return {
    latest: () => db.select().from(usdRates).orderBy(desc(usdRates.on)).limit(1).get(),
    async add(rate) {
      await db.insert(usdRates).values(rate).onConflictDoNothing();
    },
    list: () => db.select().from(usdRates).orderBy(asc(usdRates.on)).all(),
  };
}
