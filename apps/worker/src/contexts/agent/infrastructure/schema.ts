import type { AgentIdleDays } from '@torisetsu/domain/agent';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const agentTokens = sqliteTable('agent_tokens', {
  id: text().primaryKey(),
  accountId: text('account_id').notNull(),
  lookup: text().notNull(),
  name: text().notNull(),
  vaultId: text('vault_id').notNull(),
  keyVersion: integer('key_version').notNull(),
  canAdd: integer('can_add', { mode: 'boolean' }).notNull(),
  canDelete: integer('can_delete', { mode: 'boolean' }).notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  stoppedAt: integer('stopped_at'),
  lastUsedDay: text('last_used_day'),
  calls: integer().notNull().default(0),
  writes: integer().notNull().default(0),
  deletes: integer().notNull().default(0),
  pausedAt: integer('paused_at'),
  idleDays: integer('idle_days').$type<AgentIdleDays>(),
  resumedAt: integer('resumed_at'),
  triedDay: text('tried_day'),
});
