import type { CalendarDate } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { desc, lte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { usdRates } from './schema.ts';

/** それぞれの日か、それより前で、いちばん新しいもの。主キーの順に読むので、1 つの日につき 1 行で済む */
export function rateReader(d1: D1Database) {
  const db = drizzle(d1);
  const before = (on: CalendarDate) =>
    db.select().from(usdRates).where(lte(usdRates.on, on)).orderBy(desc(usdRates.on)).limit(1);
  return {
    async on(dates: readonly CalendarDate[]): Promise<readonly (UsdRate | undefined)[]> {
      const [first, ...others] = dates.map(before);
      if (!first) return [];
      const found = await db.batch([first, ...others]);
      return found.map(([rate]) => rate);
    },
  };
}
