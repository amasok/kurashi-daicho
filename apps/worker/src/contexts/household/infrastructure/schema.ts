import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const households = sqliteTable('households', {
  vaultId: text('vault_id').primaryKey(),
  managerId: text('manager_id'),
  term: integer().notNull(),
  name: text().notNull(),
  nameKeyVersion: integer('name_key_version').notNull(),
  nameVersion: integer('name_version').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const householdMembers = sqliteTable(
  'household_members',
  {
    vaultId: text('vault_id').notNull(),
    accountId: text('account_id').notNull(),
    name: text().notNull(),
    nameKeyVersion: integer('name_key_version').notNull(),
    nameVersion: integer('name_version').notNull(),
    notes: text().notNull(),
    notesVersion: integer('notes_version').notNull(),
    notesTerm: integer('notes_term').notNull(),
    joinedAt: integer('joined_at').notNull(),
    endedAt: integer('ended_at'),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.accountId] })],
);

export const householdInvites = sqliteTable(
  'household_invites',
  {
    vaultId: text('vault_id').notNull(),
    id: text().notNull(),
    keyVersion: integer('key_version').notNull(),
    lookup: text().notNull(),
    content: text().notNull(),
    secret: text().notNull(),
    expiresAt: integer('expires_at').notNull(),
    requestedBy: text('requested_by'),
    requestedAt: integer('requested_at'),
    request: text(),
    notes: text(),
    notesVersion: integer('notes_version'),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.id] })],
);

export const householdEvents = sqliteTable(
  'household_events',
  {
    vaultId: text('vault_id').notNull(),
    createdAt: integer('created_at').notNull(),
    id: text().notNull(),
    kind: text({ enum: ['joined'] }).notNull(),
    accountId: text('account_id').notNull(),
    keyVersion: integer('key_version').notNull(),
    content: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.createdAt, table.id] })],
);

export const householdCounts = sqliteTable('household_counts', {
  day: text().primaryKey(),
  weight: integer().notNull(),
  operationId: text('operation_id').notNull(),
});
