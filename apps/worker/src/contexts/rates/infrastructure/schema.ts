import type { CalendarDate } from '@torisetsu/domain/library';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約は migrations/ が決める。

export const usdRates = sqliteTable('usd_rates', {
  on: text('day').$type<CalendarDate>().primaryKey(),
  sen: integer().notNull(),
});
